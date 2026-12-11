import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, checkpointDatabase, resolveStudentBatch, evaluateStudentLabLock, syncPerformanceAndCounters } from './db.js';
import { authenticateToken, requireFaculty, requireStudent, SessionData } from './api.js';
import { pushNotificationToUser, pushRealtimeEvent, getUnreadCountForUser } from './realtime.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const UPLOAD_DIR = path.resolve(__dirname, 'uploads', 'absence_docs');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const ALLOWED_EXTENSIONS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.txt']);
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

const CONTENT_TYPE_BY_EXT: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8',
};

function sanitizeDocumentName(rawName: string): string {
  const base = path.basename(String(rawName || 'document')).replace(/[^a-zA-Z0-9._-]/g, '_');
  return base.slice(0, 120) || 'document';
}

function saveSupportingDocument(doc?: { fileName?: string; base64Data?: string } | null): {
  url: string | null;
  name: string | null;
  error?: string;
} {
  if (!doc || !doc.base64Data) {
    return { url: null, name: null };
  }

  const safeDisplayName = sanitizeDocumentName(doc.fileName || 'supporting_document.pdf');
  const ext = path.extname(safeDisplayName).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return {
      url: null,
      name: null,
      error: 'Unsupported file type. Allowed formats: PDF, PNG, JPG, JPEG, WEBP, TXT.',
    };
  }

  const rawBase64 = String(doc.base64Data).includes(',')
    ? String(doc.base64Data).split(',')[1]
    : String(doc.base64Data);

  const buffer = Buffer.from(rawBase64, 'base64');
  if (!buffer.length || buffer.length > MAX_UPLOAD_BYTES) {
    return {
      url: null,
      name: null,
      error: 'Supporting document must be smaller than 5 MB.',
    };
  }

  const storedFileName = `${crypto.randomUUID()}${ext}`;
  const resolvedDest = path.resolve(UPLOAD_DIR, storedFileName);
  if (!resolvedDest.startsWith(UPLOAD_DIR + path.sep)) {
    return { url: null, name: null, error: 'Invalid upload destination.' };
  }

  fs.writeFileSync(resolvedDest, buffer);
  return {
    url: `/api/lab-absence/documents/${storedFileName}`,
    name: safeDisplayName,
  };
}

function isValidTime24(t: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(t || '').trim());
}

function isValidDateIso(d: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(d || '').trim());
}

function parseSessionTimestampMs(dateStr: string, timeStr: string, timezoneOffsetMinutes = 0): number | null {
  if (!isValidDateIso(dateStr) || !isValidTime24(timeStr)) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = timeStr.split(':').map(Number);
  const utcCandidate = Date.UTC(y, m - 1, d, hh, mm, 0, 0);
  if (Number.isNaN(utcCandidate)) return null;
  const offset = Number.isFinite(Number(timezoneOffsetMinutes)) ? Number(timezoneOffsetMinutes) : 0;
  // getTimezoneOffset() = UTC - Local, so Local in UTC epoch = Date.UTC(local) + offset * 60000
  return utcCandidate + offset * 60_000;
}

interface MatchedFacultyUser {
  id: string;
  name: string;
  faculty_id: string | null;
  branch: string | null;
}

function resolveAuthorizedFacultyForRequest(reqParams: {
  branch: string;
  department: string;
  semester: number;
  batch: string;
  subject_id?: string | null;
  subject_name: string;
  student_usn?: string | null;
  faculty_id?: string | null;
}): MatchedFacultyUser[] {
  const branchClean = String(reqParams.branch || '').trim();
  const deptClean = String(reqParams.department || branchClean).trim();
  const subjectClean = String(reqParams.subject_name || '').trim();
  const subjectIdClean = reqParams.subject_id ? String(reqParams.subject_id).trim() : null;
  const semNum = Number(reqParams.semester);
  const batchUpper = String(reqParams.batch || 'A').trim().toUpperCase();

  // 1. Check assignments matching branch/dept, semester, batch, and subject
  const candidateAssignments = db
    .prepare(
      `
      SELECT id, faculty_id, batch, allocation_type, subject, title
      FROM assignments
      WHERE (UPPER(TRIM(branch)) = UPPER(?) OR UPPER(TRIM(branch)) = UPPER(?))
        AND semester = ?
        AND (UPPER(TRIM(batch)) = 'ALL' OR UPPER(TRIM(batch)) = ?)
        AND status = 'published'
    `
    )
    .all(branchClean, deptClean, semNum, batchUpper) as Array<{
    id: string;
    faculty_id: string;
    batch: string;
    allocation_type: string;
    subject: string;
    title: string;
  }>;

  const subjectMatched = candidateAssignments.filter((a) => {
    const idMatches = subjectIdClean && a.id === subjectIdClean;
    const subjectMatches = String(a.subject || '').trim().toLowerCase() === subjectClean.toLowerCase();
    const titleMatches = String(a.title || '').trim().toLowerCase() === subjectClean.toLowerCase();
    if (!idMatches && !subjectMatches && !titleMatches) return false;

    if (a.allocation_type === 'specific' && reqParams.student_usn) {
      const alloc = db
        .prepare('SELECT id FROM assignment_allocations WHERE assignment_id = ? AND student_usn = ?')
        .get(a.id, reqParams.student_usn);
      if (!alloc) return false;
    }
    return true;
  });

  if (subjectMatched.length > 0) {
    const facKeys = Array.from(new Set(subjectMatched.map((a) => a.faculty_id).filter(Boolean)));
    const matchedUsers: MatchedFacultyUser[] = [];
    for (const key of facKeys) {
      const u = db
        .prepare(
          `SELECT id, name, faculty_id, branch FROM users WHERE role IN ('faculty', 'admin') AND status = 'active' AND (faculty_id = ? OR id = ?)`
        )
        .get(key, key) as MatchedFacultyUser | undefined;
      if (u && !matchedUsers.some((m) => m.id === u.id)) {
        matchedUsers.push(u);
      }
    }
    if (matchedUsers.length > 0) {
      return matchedUsers;
    }
  }

  // 2. Fallback when no subject assignment matched yet: active faculty within the exact matching department/branch (never unrelated departments!)
  const deptFaculty = db
    .prepare(
      `
      SELECT id, name, faculty_id, branch
      FROM users
      WHERE role IN ('faculty', 'admin')
        AND status = 'active'
        AND (UPPER(TRIM(COALESCE(branch, ''))) = UPPER(?) OR UPPER(TRIM(COALESCE(branch, ''))) = UPPER(?))
    `
    )
    .all(branchClean, deptClean) as unknown as MatchedFacultyUser[];

  if (reqParams.faculty_id) {
    const explicit = db
      .prepare(
        `SELECT id, name, faculty_id, branch FROM users WHERE role IN ('faculty', 'admin') AND status = 'active' AND (faculty_id = ? OR id = ?)`
      )
      .get(reqParams.faculty_id, reqParams.faculty_id) as MatchedFacultyUser | undefined;
    if (explicit && !deptFaculty.some((f) => f.id === explicit.id)) {
      deptFaculty.push(explicit);
    }
  }

  return deptFaculty;
}

function isFacultyAuthorizedForRequest(user: SessionData, reqRow: any): boolean {
  if (user.role === 'admin') return true;
  const authorizedFaculty = resolveAuthorizedFacultyForRequest({
    branch: reqRow.branch,
    department: reqRow.department,
    semester: reqRow.semester,
    batch: reqRow.batch,
    subject_id: reqRow.subject_id,
    subject_name: reqRow.subject_name,
    student_usn: reqRow.student_usn,
    faculty_id: reqRow.faculty_id,
  });
  return authorizedFaculty.some((f) => f.id === user.userId);
}

export const labAbsenceRouter = express.Router();

// ==========================================
// 1. STUDENT LAB ABSENCE ENDPOINTS
// ==========================================

// Get student autofill profile + upcoming subjects from allocated labs
labAbsenceRouter.get('/lab-absence/options', authenticateToken, requireStudent, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const student = db
      .prepare('SELECT id, name, usn, branch, semester, batch FROM users WHERE id = ?')
      .get(user.userId) as any;

    if (!student) {
      return res.status(404).json({ error: 'Student account not found.' });
    }

    const batch = resolveStudentBatch(student.usn, student.batch);
    const allocatedAssignments = db
      .prepare(
        `
        SELECT a.id, a.subject, a.title, a.lab_number, a.assigned_date, a.slot_start_time, a.slot_end_time, a.faculty_name
        FROM assignments a
        JOIN assignment_allocations aa ON aa.assignment_id = a.id
        WHERE aa.student_usn = ? AND a.status = 'published'
        ORDER BY a.assigned_date DESC, a.lab_number ASC
      `
      )
      .all(student.usn) as any[];

    res.json({
      student: {
        id: student.id,
        name: student.name,
        usn: student.usn,
        department: student.branch,
        branch: student.branch,
        semester: student.semester,
        batch,
      },
      subjects: allocatedAssignments,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Submit a new prior lab absence permission request (Students only)
labAbsenceRouter.post('/lab-absence', authenticateToken, requireStudent, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const student = db
      .prepare('SELECT id, name, usn, branch, semester, batch FROM users WHERE id = ? AND role = \'student\' AND status = \'active\'')
      .get(user.userId) as any;

    if (!student) {
      return res.status(403).json({ error: 'Active student profile required.' });
    }

    const {
      department,
      subjectId = null,
      subjectName,
      labSessionDate,
      labStartTime,
      labEndTime,
      reason,
      timezoneOffset = 0,
      supportingDocument = null,
    } = req.body;

    const cleanSubject = String(subjectName || '').trim();
    const cleanDate = String(labSessionDate || '').trim();
    const cleanStart = String(labStartTime || '').trim();
    const cleanEnd = String(labEndTime || '').trim();
    const cleanReason = String(reason || '').trim();
    const cleanDept = String(department || student.branch || '').trim();
    const cleanBranch = String(student.branch || cleanDept).trim();
    const cleanBatch = resolveStudentBatch(student.usn, student.batch);
    const semNum = Number(student.semester);

    if (!cleanSubject || !cleanDate || !cleanStart || !cleanEnd || !cleanReason) {
      return res.status(400).json({
        error: 'Subject Name, Lab Session Date, Lab Start/End Time, and Reason are required.',
      });
    }

    if (!isValidDateIso(cleanDate) || !isValidTime24(cleanStart) || !isValidTime24(cleanEnd)) {
      return res.status(400).json({
        error: 'Lab date must be YYYY-MM-DD and start/end time must be 24-hour HH:mm format.',
      });
    }

    if (cleanEnd <= cleanStart) {
      return res.status(400).json({ error: 'Lab end time must be after lab start time.' });
    }

    const startMs = parseSessionTimestampMs(cleanDate, cleanStart, Number(timezoneOffset || 0));
    if (startMs === null || startMs <= Date.now()) {
      return res.status(400).json({
        error: 'Lab absence permission can only be requested for upcoming future lab sessions.',
      });
    }

    // Prevent duplicate requests for the same lab session
    const duplicate = db
      .prepare(
        `
        SELECT id, status FROM lab_absence_requests
        WHERE student_id = ?
          AND UPPER(TRIM(subject_name)) = UPPER(?)
          AND lab_session_date = ?
          AND lab_start_time = ?
      `
      )
      .get(student.id, cleanSubject, cleanDate, cleanStart) as { id: string; status: string } | undefined;

    if (duplicate) {
      return res.status(409).json({
        error: `A lab absence request (${duplicate.status}) has already been submitted for this lab session.`,
      });
    }

    // Save optional supporting document securely
    const savedDoc = saveSupportingDocument(supportingDocument);
    if (savedDoc.error) {
      return res.status(400).json({ error: savedDoc.error });
    }

    // Resolve matching faculty for this student's department, branch, semester, batch & subject
    const matchedFaculty = resolveAuthorizedFacultyForRequest({
      branch: cleanBranch,
      department: cleanDept,
      semester: semNum,
      batch: cleanBatch,
      subject_id: subjectId,
      subject_name: cleanSubject,
      student_usn: student.usn,
    });

    const primaryFaculty = matchedFaculty[0] || null;
    const requestId = crypto.randomUUID();
    const now = new Date().toISOString();

    db.prepare(
      `
      INSERT INTO lab_absence_requests (
        id, student_id, student_usn, student_name, department, branch, semester, batch,
        subject_id, subject_name, lab_session_date, lab_start_time, lab_end_time,
        reason, supporting_document_url, supporting_document_name,
        status, faculty_id, faculty_name, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?, ?, ?)
    `
    ).run(
      requestId,
      student.id,
      student.usn,
      student.name,
      cleanDept,
      cleanBranch,
      semNum,
      cleanBatch,
      subjectId ? String(subjectId).trim() : null,
      cleanSubject,
      cleanDate,
      cleanStart,
      cleanEnd,
      cleanReason,
      savedDoc.url,
      savedDoc.name,
      primaryFaculty ? primaryFaculty.faculty_id || primaryFaculty.id : null,
      primaryFaculty ? primaryFaculty.name : null,
      now,
      now
    );

    const createdRequest = db.prepare('SELECT * FROM lab_absence_requests WHERE id = ?').get(requestId);

    // Send immediate real-time notification to matching faculty only
    const notifTitle = 'New Lab Absence Permission Request';
    const notifMessage = `New Lab Absence Permission Request – ${student.name} has requested permission to be absent from the ${cleanSubject} lab on ${cleanDate} at ${cleanStart} - ${cleanEnd}.`;

    const insertNotif = db.prepare(
      `
      INSERT INTO notifications (id, recipient_id, recipient_role, request_id, title, message, is_read, created_at)
      VALUES (?, ?, 'Faculty', ?, ?, ?, 0, ?)
    `
    );

    for (const fac of matchedFaculty) {
      const notifId = crypto.randomUUID();
      insertNotif.run(notifId, fac.id, requestId, notifTitle, notifMessage, now);
      const savedNotif = db.prepare('SELECT * FROM notifications WHERE id = ?').get(notifId);
      pushNotificationToUser(fac.id, {
        type: 'notification:new',
        notification: savedNotif,
        request: createdRequest,
        unreadCount: getUnreadCountForUser(fac.id),
      });
    }

    checkpointDatabase();

    res.status(201).json({
      success: true,
      request: createdRequest,
      notifiedFacultyCount: matchedFaculty.length,
      message: 'Lab absence permission request submitted successfully. Status: Pending.',
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Student: View ONLY their own lab absence requests
labAbsenceRouter.get('/lab-absence/my', authenticateToken, requireStudent, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const requests = db
      .prepare('SELECT * FROM lab_absence_requests WHERE student_id = ? ORDER BY created_at DESC')
      .all(user.userId);
    res.json({ requests });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Student: Edit ONLY own Pending request (cannot change status, cannot edit Approved/Rejected)
labAbsenceRouter.put('/lab-absence/:id', authenticateToken, requireStudent, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const { id } = req.params;

    if (req.body.status !== undefined) {
      return res.status(403).json({ error: 'Students cannot change request approval status.' });
    }

    const existing = db.prepare('SELECT * FROM lab_absence_requests WHERE id = ?').get(id) as any;
    if (!existing) {
      return res.status(404).json({ error: 'Lab absence request not found.' });
    }

    if (existing.student_id !== user.userId) {
      return res.status(403).json({ error: 'Access denied: you can only edit your own requests.' });
    }

    if (existing.status !== 'Pending') {
      return res.status(403).json({
        error: `This request has already been ${existing.status.toLowerCase()} and can no longer be edited.`,
      });
    }

    const cleanSubject = String(req.body.subjectName ?? existing.subject_name).trim();
    const cleanDate = String(req.body.labSessionDate ?? existing.lab_session_date).trim();
    const cleanStart = String(req.body.labStartTime ?? existing.lab_start_time).trim();
    const cleanEnd = String(req.body.labEndTime ?? existing.lab_end_time).trim();
    const cleanReason = String(req.body.reason ?? existing.reason).trim();
    const tzOffset = Number(req.body.timezoneOffset ?? 0);

    if (!cleanSubject || !cleanDate || !cleanStart || !cleanEnd || !cleanReason) {
      return res.status(400).json({ error: 'All required fields must remain filled.' });
    }
    if (!isValidDateIso(cleanDate) || !isValidTime24(cleanStart) || !isValidTime24(cleanEnd) || cleanEnd <= cleanStart) {
      return res.status(400).json({ error: 'Invalid lab session date or time range.' });
    }

    const startMs = parseSessionTimestampMs(cleanDate, cleanStart, tzOffset);
    if (startMs === null || startMs <= Date.now()) {
      return res.status(400).json({
        error: 'Lab absence permission can only be requested for upcoming future lab sessions.',
      });
    }

    const duplicate = db
      .prepare(
        `
        SELECT id FROM lab_absence_requests
        WHERE student_id = ?
          AND id != ?
          AND UPPER(TRIM(subject_name)) = UPPER(?)
          AND lab_session_date = ?
          AND lab_start_time = ?
      `
      )
      .get(user.userId, id, cleanSubject, cleanDate, cleanStart);

    if (duplicate) {
      return res.status(409).json({
        error: 'Another request already exists for this lab session.',
      });
    }

    let docUrl = existing.supporting_document_url;
    let docName = existing.supporting_document_name;
    if (req.body.removeDocument) {
      docUrl = null;
      docName = null;
    } else if (req.body.supportingDocument?.base64Data) {
      const savedDoc = saveSupportingDocument(req.body.supportingDocument);
      if (savedDoc.error) {
        return res.status(400).json({ error: savedDoc.error });
      }
      docUrl = savedDoc.url;
      docName = savedDoc.name;
    }

    const now = new Date().toISOString();
    db.prepare(
      `
      UPDATE lab_absence_requests
      SET subject_name = ?,
          lab_session_date = ?,
          lab_start_time = ?,
          lab_end_time = ?,
          reason = ?,
          supporting_document_url = ?,
          supporting_document_name = ?,
          updated_at = ?
      WHERE id = ? AND student_id = ? AND status = 'Pending'
    `
    ).run(cleanSubject, cleanDate, cleanStart, cleanEnd, cleanReason, docUrl, docName, now, id, user.userId);

    const updated = db.prepare('SELECT * FROM lab_absence_requests WHERE id = ?').get(id);
    checkpointDatabase();

    res.json({ success: true, request: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 2. FACULTY REQUEST MANAGEMENT ENDPOINTS
// ==========================================

// Faculty: List authorized lab absence requests with filters
labAbsenceRouter.get('/lab-absence/faculty', authenticateToken, requireFaculty, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const deptFilter = String(req.query.department || 'all').trim();
    const branchFilter = String(req.query.branch || 'all').trim();
    const semesterFilter = String(req.query.semester || 'all').trim();
    const batchFilter = String(req.query.batch || 'all').trim();
    const subjectFilter = String(req.query.subject || 'all').trim();
    const statusFilter = String(req.query.status || 'all').trim();

    const allRows = db
      .prepare('SELECT * FROM lab_absence_requests ORDER BY created_at DESC')
      .all() as any[];

    const authorizedRows = allRows.filter((row) => isFacultyAuthorizedForRequest(user, row));

    const counts = {
      total: authorizedRows.length,
      pending: authorizedRows.filter((r) => r.status === 'Pending').length,
      approved: authorizedRows.filter((r) => r.status === 'Approved').length,
      rejected: authorizedRows.filter((r) => r.status === 'Rejected').length,
    };

    const filterOptions = {
      departments: Array.from(new Set(authorizedRows.map((r) => r.department).filter(Boolean))).sort(),
      branches: Array.from(new Set(authorizedRows.map((r) => r.branch).filter(Boolean))).sort(),
      semesters: Array.from(new Set(authorizedRows.map((r) => Number(r.semester)).filter(Boolean))).sort((a, b) => a - b),
      batches: Array.from(new Set(authorizedRows.map((r) => r.batch).filter(Boolean))).sort(),
      subjects: Array.from(new Set(authorizedRows.map((r) => r.subject_name).filter(Boolean))).sort(),
    };

    const filtered = authorizedRows.filter((r) => {
      if (deptFilter !== 'all' && String(r.department).toLowerCase() !== deptFilter.toLowerCase()) return false;
      if (branchFilter !== 'all' && String(r.branch).toLowerCase() !== branchFilter.toLowerCase()) return false;
      if (semesterFilter !== 'all' && Number(r.semester) !== Number(semesterFilter)) return false;
      if (batchFilter !== 'all' && String(r.batch).toUpperCase() !== batchFilter.toUpperCase()) return false;
      if (subjectFilter !== 'all' && String(r.subject_name).toLowerCase() !== subjectFilter.toLowerCase()) return false;
      if (statusFilter !== 'all' && String(r.status).toLowerCase() !== statusFilter.toLowerCase()) return false;
      return true;
    });

    res.json({ requests: filtered, counts, filterOptions });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Faculty: Approve or Reject a Pending request & notify Student in real time
labAbsenceRouter.post('/lab-absence/:id/decision', authenticateToken, requireFaculty, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const { id } = req.params;
    const decisionRaw = String(req.body.decision || '').trim();
    const comment = String(req.body.comment || '').trim();

    if (decisionRaw !== 'Approved' && decisionRaw !== 'Rejected') {
      return res.status(400).json({ error: 'Decision must be either "Approved" or "Rejected".' });
    }

    const existing = db.prepare('SELECT * FROM lab_absence_requests WHERE id = ?').get(id) as any;
    if (!existing) {
      return res.status(404).json({ error: 'Lab absence request not found.' });
    }

    if (!isFacultyAuthorizedForRequest(user, existing)) {
      return res.status(403).json({
        error: 'Unauthorized: You are not assigned to this student\'s department, branch, semester, batch, or subject.',
      });
    }

    if (existing.status !== 'Pending') {
      return res.status(409).json({
        error: `This request has already been ${existing.status}.`,
      });
    }

    const now = new Date().toISOString();
    const actingFacId = user.facultyId || user.userId;

    db.prepare(
      `
      UPDATE lab_absence_requests
      SET status = ?,
          faculty_id = COALESCE(faculty_id, ?),
          faculty_name = ?,
          faculty_comment = ?,
          decided_by_faculty_id = ?,
          decided_at = ?,
          updated_at = ?
      WHERE id = ?
    `
    ).run(decisionRaw, actingFacId, user.name, comment || null, actingFacId, now, now, id);

    const updatedRequest = db.prepare('SELECT * FROM lab_absence_requests WHERE id = ?').get(id);

    // Notify student immediately via database + WebSocket push
    const stuNotifId = crypto.randomUUID();
    const title = `Lab Absence Permission ${decisionRaw}`;
    const message =
      decisionRaw === 'Approved'
        ? `Your lab absence request for ${existing.subject_name} on ${existing.lab_session_date} (${existing.lab_start_time} - ${existing.lab_end_time}) has been Approved by ${user.name}.${comment ? ` Comment: ${comment}` : ''}`
        : `Your lab absence request for ${existing.subject_name} on ${existing.lab_session_date} (${existing.lab_start_time} - ${existing.lab_end_time}) has been Rejected by ${user.name}.${comment ? ` Comment: ${comment}` : ''}`;

    db.prepare(
      `
      INSERT INTO notifications (id, recipient_id, recipient_role, request_id, title, message, is_read, created_at)
      VALUES (?, ?, 'Student', ?, ?, ?, 0, ?)
    `
    ).run(stuNotifId, existing.student_id, existing.id, title, message, now);

    const savedStudentNotif = db.prepare('SELECT * FROM notifications WHERE id = ?').get(stuNotifId);
    pushNotificationToUser(existing.student_id, {
      type: 'notification:new',
      notification: savedStudentNotif,
      request: updatedRequest,
      unreadCount: getUnreadCountForUser(existing.student_id),
    });

    // Also sync all authorized faculty tabs
    const matchingFaculty = resolveAuthorizedFacultyForRequest({
      branch: existing.branch,
      department: existing.department,
      semester: existing.semester,
      batch: existing.batch,
      subject_id: existing.subject_id,
      subject_name: existing.subject_name,
      student_usn: existing.student_usn,
      faculty_id: existing.faculty_id,
    });
    for (const fac of matchingFaculty) {
      pushNotificationToUser(fac.id, {
        type: 'request:updated',
        request: updatedRequest,
        unreadCount: getUnreadCountForUser(fac.id),
      });
    }

    checkpointDatabase();

    res.json({
      success: true,
      request: updatedRequest,
      message: `Lab absence request ${decisionRaw.toLowerCase()} successfully.`,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Secure authenticated Supporting Document download (Student owner or Authorized Faculty only)
labAbsenceRouter.get('/lab-absence/documents/:filename', authenticateToken, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const filename = path.basename(String(req.params.filename || ''));
    if (!filename || !/^[a-zA-Z0-9._-]+$/.test(filename)) {
      return res.status(400).json({ error: 'Invalid document filename.' });
    }

    const docUrl = `/api/lab-absence/documents/${filename}`;
    const reqRow = db
      .prepare('SELECT * FROM lab_absence_requests WHERE supporting_document_url = ? LIMIT 1')
      .get(docUrl) as any;

    if (!reqRow) {
      return res.status(404).json({ error: 'Supporting document not found.' });
    }

    if (user.role === 'student') {
      if (reqRow.student_id !== user.userId) {
        return res.status(403).json({ error: 'Access denied.' });
      }
    } else if (user.role === 'faculty' || user.role === 'admin') {
      if (!isFacultyAuthorizedForRequest(user, reqRow)) {
        return res.status(403).json({ error: 'Access denied.' });
      }
    } else {
      return res.status(403).json({ error: 'Access denied.' });
    }

    const resolvedPath = path.resolve(UPLOAD_DIR, filename);
    if (!resolvedPath.startsWith(UPLOAD_DIR + path.sep) || !fs.existsSync(resolvedPath)) {
      return res.status(404).json({ error: 'Document file does not exist.' });
    }

    const ext = path.extname(filename).toLowerCase();
    res.setHeader('Content-Type', CONTENT_TYPE_BY_EXT[ext] || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${sanitizeDocumentName(reqRow.supporting_document_name || filename)}"`
    );
    fs.createReadStream(resolvedPath).pipe(res);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Student: Fetch Labs and Quizzes assigned specifically for their absence(s)
labAbsenceRouter.get('/lab-absence/assigned-work', authenticateToken, requireStudent, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const cleanUsn = String(user.usn || '').trim().toUpperCase();
    if (!cleanUsn) {
      return res.json({ items: [] });
    }

    const rows = db
      .prepare(
        `
        SELECT *
        FROM absence_makeup_allocations
        WHERE UPPER(student_usn) = ?
        ORDER BY created_at DESC
      `
      )
      .all(cleanUsn) as any[];

    const items: any[] = [];
    for (const row of rows) {
      let linkedRequest: any = null;
      if (row.absence_request_id) {
        linkedRequest =
          db
            .prepare(
              'SELECT id, subject_name, lab_session_date, lab_start_time, lab_end_time, status, faculty_comment FROM lab_absence_requests WHERE id = ?'
            )
            .get(row.absence_request_id) || null;
      }

      if (row.item_type === 'lab') {
        const assignRow = db
          .prepare(
            `
            SELECT a.*,
              COALESCE(s.status, 'Pending') as submission_status,
              s.marks_obtained,
              s.feedback,
              s.submitted_at,
              COALESCE(s.compilation_count, 0) as student_compilation_count
            FROM assignments a
            LEFT JOIN submissions s ON a.id = s.assignment_id AND UPPER(s.student_usn) = ?
            WHERE a.id = ? AND a.status = 'published'
          `
          )
          .get(cleanUsn, row.item_id) as any;

        if (!assignRow) continue;

        const lockInfo = evaluateStudentLabLock(cleanUsn, assignRow, Date.now(), 0);
        const enrichedAssignment = {
          ...assignRow,
          is_locked: Boolean(assignRow.is_locked),
          is_student_lab_locked: lockInfo.isLocked,
          lock_source: lockInfo.lockSource,
          attendance_status: lockInfo.attendanceStatus,
          lock_reason: lockInfo.reason,
          scheduled_locks: lockInfo.scheduledLocks,
          permitted_languages: JSON.parse(assignRow.permitted_languages || '["Java"]'),
          is_work_time_active: !lockInfo.isLocked,
          work_time_reason: lockInfo.isLocked ? 'teacher_locked' : 'open',
          work_time_message: lockInfo.isLocked
            ? lockInfo.reason || 'Lab access is locked by your faculty for this scheduled session.'
            : 'Lab access is open.'
        };

        items.push({
          id: row.id,
          student_usn: row.student_usn,
          absence_request_id: row.absence_request_id || null,
          attendance_id: row.attendance_id || null,
          item_type: 'lab',
          item_id: row.item_id,
          absence_date: row.absence_date || linkedRequest?.lab_session_date || null,
          subject_name: row.subject_name || assignRow.subject,
          faculty_id: row.faculty_id || assignRow.faculty_id,
          faculty_name: row.faculty_name || assignRow.faculty_name,
          note: row.note || null,
          created_at: row.created_at,
          absence_request: linkedRequest,
          assignment: enrichedAssignment,
          quiz: null
        });
      } else if (row.item_type === 'quiz') {
        const quizRow = db
          .prepare(
            `
            SELECT q.*,
              (SELECT COUNT(*) FROM quiz_questions WHERE quiz_id = q.id) as question_count
            FROM quizzes q
            WHERE q.id = ? AND q.status = 'published'
          `
          )
          .get(row.item_id) as any;

        if (!quizRow) continue;

        const attempt = db
          .prepare(
            'SELECT id, score, submitted_at FROM quiz_attempts WHERE quiz_id = ? AND UPPER(student_usn) = ?'
          )
          .get(quizRow.id, cleanUsn) as { id: string; score: number; submitted_at: string } | undefined;

        const isStarted = Number(quizRow.is_started) === 1;
        const enrichedQuiz = {
          ...quizRow,
          is_started: isStarted,
          attempt_id: attempt?.id || null,
          score: attempt ? attempt.score : null,
          attempted_at: attempt?.submitted_at || null,
          is_work_time_active: isStarted,
          work_time_reason: isStarted ? 'open' : 'waiting_for_faculty_start',
          work_time_message: isStarted
            ? 'Quiz started by faculty. You can attempt now.'
            : 'Waiting for faculty to click Start Quiz before student access opens.'
        };

        items.push({
          id: row.id,
          student_usn: row.student_usn,
          absence_request_id: row.absence_request_id || null,
          attendance_id: row.attendance_id || null,
          item_type: 'quiz',
          item_id: row.item_id,
          absence_date: row.absence_date || linkedRequest?.lab_session_date || null,
          subject_name: row.subject_name || quizRow.title,
          faculty_id: row.faculty_id || quizRow.faculty_id,
          faculty_name: row.faculty_name || quizRow.faculty_name,
          note: row.note || null,
          created_at: row.created_at,
          absence_request: linkedRequest,
          assignment: null,
          quiz: enrichedQuiz
        });
      }
    }

    res.json({ items });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Faculty: Catalog of published Labs and Quizzes available to assign for student absences
labAbsenceRouter.get('/absence-assignments/faculty-catalog', authenticateToken, requireFaculty, (_req, res) => {
  try {
    const labs = db
      .prepare(
        `
        SELECT id, lab_number, title, subject, branch, semester, batch, max_marks, assigned_date, due_date, faculty_name
        FROM assignments
        WHERE status = 'published'
        ORDER BY created_at DESC
      `
      )
      .all();

    const quizzes = db
      .prepare(
        `
        SELECT id, title, branch, semester, batch, total_marks, duration_minutes, assigned_date, is_started, faculty_name,
               (SELECT COUNT(*) FROM quiz_questions WHERE quiz_id = quizzes.id) as question_count
        FROM quizzes
        WHERE status = 'published'
        ORDER BY created_at DESC
      `
      )
      .all()
      .map((q: any) => ({ ...q, is_started: Number(q.is_started) === 1 }));

    res.json({ labs, quizzes });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Faculty: List existing absence makeup allocations (optionally filtered by studentUsn or absenceRequestId)
labAbsenceRouter.get('/absence-assignments/faculty', authenticateToken, requireFaculty, (req, res) => {
  try {
    const studentUsn = String(req.query.studentUsn || '').trim().toUpperCase();
    const absenceRequestId = String(req.query.absenceRequestId || '').trim();

    let sql = 'SELECT * FROM absence_makeup_allocations WHERE 1=1';
    const params: any[] = [];
    if (studentUsn) {
      sql += ' AND UPPER(student_usn) = ?';
      params.push(studentUsn);
    }
    if (absenceRequestId) {
      sql += ' AND absence_request_id = ?';
      params.push(absenceRequestId);
    }
    sql += ' ORDER BY created_at DESC';

    const rows = db.prepare(sql).all(...params) as any[];
    const enriched = rows.map((r) => {
      if (r.item_type === 'lab') {
        const a = db.prepare('SELECT id, lab_number, title, subject, max_marks FROM assignments WHERE id = ?').get(r.item_id) as any;
        return {
          ...r,
          item_title: a ? `Lab ${a.lab_number}: ${a.title}` : 'Lab Program',
          item_meta: a ? `${a.subject} • ${a.max_marks} Marks` : '',
          exists: Boolean(a)
        };
      }
      const q = db.prepare('SELECT id, title, total_marks, duration_minutes, is_started FROM quizzes WHERE id = ?').get(r.item_id) as any;
      return {
        ...r,
        item_title: q ? q.title : 'Quiz',
        item_meta: q ? `${q.total_marks} Marks • ${q.duration_minutes} mins` : '',
        is_started: q ? Number(q.is_started) === 1 : false,
        exists: Boolean(q)
      };
    });

    res.json({ assignments: enriched.filter((e) => e.exists) });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Faculty: Assign a Lab Program or Quiz to absent student(s)
labAbsenceRouter.post('/absence-assignments', authenticateToken, requireFaculty, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const {
      studentUsns = [],
      studentUsn,
      itemType,
      itemId,
      absenceRequestId = null,
      attendanceId = null,
      absenceDate = null,
      subjectName = null,
      note = null,
      startQuizNow = false
    } = req.body as {
      studentUsns?: string[];
      studentUsn?: string;
      itemType?: 'lab' | 'quiz';
      itemId?: string;
      absenceRequestId?: string | null;
      attendanceId?: string | null;
      absenceDate?: string | null;
      subjectName?: string | null;
      note?: string | null;
      startQuizNow?: boolean;
    };

    if (itemType !== 'lab' && itemType !== 'quiz') {
      return res.status(400).json({ error: 'itemType must be either "lab" or "quiz".' });
    }
    const cleanItemId = String(itemId || '').trim();
    if (!cleanItemId) {
      return res.status(400).json({ error: 'Please select a Lab Program or Quiz to assign.' });
    }

    const rawUsns = [...(Array.isArray(studentUsns) ? studentUsns : []), ...(studentUsn ? [studentUsn] : [])];
    const targetUsns = Array.from(new Set(rawUsns.map((u) => String(u || '').trim().toUpperCase()).filter(Boolean)));
    if (targetUsns.length === 0) {
      return res.status(400).json({ error: 'At least one student USN is required.' });
    }

    let itemTitle = '';
    let resolvedSubject = String(subjectName || '').trim();
    const now = new Date().toISOString();

    if (itemType === 'lab') {
      const assign = db.prepare("SELECT id, title, subject, lab_number FROM assignments WHERE id = ? AND status = 'published'").get(cleanItemId) as any;
      if (!assign) {
        return res.status(404).json({ error: 'Selected published Lab Program was not found.' });
      }
      itemTitle = `Lab ${assign.lab_number}: ${assign.title}`;
      if (!resolvedSubject) resolvedSubject = assign.subject;
    } else {
      const quiz = db.prepare("SELECT id, title, is_started FROM quizzes WHERE id = ? AND status = 'published'").get(cleanItemId) as any;
      if (!quiz) {
        return res.status(404).json({ error: 'Selected published Quiz was not found.' });
      }
      itemTitle = quiz.title;
      if (!resolvedSubject) resolvedSubject = quiz.title;

      if (startQuizNow && Number(quiz.is_started) !== 1) {
        db.prepare('UPDATE quizzes SET is_started = 1, started_by = ?, started_at = ? WHERE id = ?').run(
          user.facultyId || user.userId,
          now,
          cleanItemId
        );
      }
    }

    let resolvedRequestDate = absenceDate ? String(absenceDate).trim() : null;
    if (absenceRequestId) {
      const reqRow = db.prepare('SELECT lab_session_date, subject_name FROM lab_absence_requests WHERE id = ?').get(absenceRequestId) as any;
      if (reqRow) {
        if (!resolvedRequestDate) resolvedRequestDate = reqRow.lab_session_date;
        if (!resolvedSubject) resolvedSubject = reqRow.subject_name;
      }
    }

    const upsertMakeup = db.prepare(`
      INSERT INTO absence_makeup_allocations (
        id, student_usn, absence_request_id, attendance_id, item_type, item_id,
        absence_date, subject_name, faculty_id, faculty_name, note, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(student_usn, item_type, item_id) DO UPDATE SET
        absence_request_id = COALESCE(excluded.absence_request_id, absence_makeup_allocations.absence_request_id),
        attendance_id = COALESCE(excluded.attendance_id, absence_makeup_allocations.attendance_id),
        absence_date = COALESCE(excluded.absence_date, absence_makeup_allocations.absence_date),
        subject_name = COALESCE(excluded.subject_name, absence_makeup_allocations.subject_name),
        faculty_id = excluded.faculty_id,
        faculty_name = excluded.faculty_name,
        note = COALESCE(excluded.note, absence_makeup_allocations.note)
    `);

    const createdIds: string[] = [];
    const recipientIds: string[] = [];

    for (const usn of targetUsns) {
      const st = db
        .prepare("SELECT id, usn, name FROM users WHERE UPPER(usn) = ? AND role = 'student' LIMIT 1")
        .get(usn) as { id: string; usn: string; name: string } | undefined;
      if (!st) continue;

      if (itemType === 'lab') {
        db.prepare('INSERT OR IGNORE INTO assignment_allocations (id, assignment_id, student_usn) VALUES (?, ?, ?)')
          .run(`alloc_${cleanItemId}_${st.usn}`, cleanItemId, st.usn);
      } else {
        db.prepare('INSERT OR IGNORE INTO quiz_allocations (id, quiz_id, student_usn) VALUES (?, ?, ?)')
          .run(`qalloc_${cleanItemId}_${st.usn}`, cleanItemId, st.usn);
      }

      const allocId = `amk_${crypto.randomUUID().slice(0, 12)}`;
      upsertMakeup.run(
        allocId,
        st.usn,
        absenceRequestId || null,
        attendanceId || null,
        itemType,
        cleanItemId,
        resolvedRequestDate || now.split('T')[0],
        resolvedSubject || null,
        user.facultyId || user.userId,
        user.name,
        note ? String(note).trim() : null,
        now
      );
      createdIds.push(allocId);
      recipientIds.push(st.id);

      const notifId = crypto.randomUUID();
      const label = itemType === 'lab' ? 'Lab Program' : 'Quiz';
      const title = `Absence Makeup ${label} Assigned`;
      const message = `${user.name} assigned ${label} "${itemTitle}" for your absence${resolvedRequestDate ? ` (${resolvedRequestDate})` : ''}.${note ? ` Note: ${String(note).trim()}` : ''}`;

      db.prepare(`
        INSERT INTO notifications (id, recipient_id, recipient_role, request_id, title, message, is_read, created_at)
        VALUES (?, ?, 'Student', ?, ?, ?, 0, ?)
      `).run(notifId, st.id, absenceRequestId || allocId, title, message, now);

      const savedNotif = db.prepare('SELECT * FROM notifications WHERE id = ?').get(notifId);
      pushNotificationToUser(st.id, {
        type: 'notification:new',
        notification: savedNotif,
        unreadCount: getUnreadCountForUser(st.id),
      });
    }

    if (itemType === 'lab') {
      syncPerformanceAndCounters();
    }
    checkpointDatabase();

    if (recipientIds.length > 0) {
      pushRealtimeEvent(recipientIds, {
        type: 'absence:work_assigned',
        itemType,
        itemId: cleanItemId,
      });
      pushRealtimeEvent(recipientIds, {
        type: 'lab:access_updated',
        assignmentId: itemType === 'lab' ? cleanItemId : undefined,
      });
      if (itemType === 'quiz' && startQuizNow) {
        pushRealtimeEvent(recipientIds, {
          type: 'quiz:status',
          quizId: cleanItemId,
          isStarted: true,
          startedAt: now,
        });
      }
    }

    res.status(201).json({
      success: true,
      assignedCount: createdIds.length,
      message: `${itemType === 'lab' ? 'Lab Program' : 'Quiz'} "${itemTitle}" assigned for absence successfully.`,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Faculty: Remove an absence makeup assignment link
labAbsenceRouter.delete('/absence-assignments/:id', authenticateToken, requireFaculty, (req, res) => {
  try {
    const { id } = req.params;
    const existing = db.prepare('SELECT * FROM absence_makeup_allocations WHERE id = ?').get(id) as any;
    if (!existing) {
      return res.status(404).json({ error: 'Absence assignment not found.' });
    }

    db.prepare('DELETE FROM absence_makeup_allocations WHERE id = ?').run(id);
    checkpointDatabase();

    const st = db
      .prepare("SELECT id FROM users WHERE UPPER(usn) = ? AND role = 'student' LIMIT 1")
      .get(String(existing.student_usn || '').toUpperCase()) as { id: string } | undefined;
    if (st) {
      pushRealtimeEvent([st.id], {
        type: 'absence:work_assigned',
        itemType: existing.item_type,
        itemId: existing.item_id,
      });
    }

    res.json({ success: true, message: 'Removed absence assignment.' });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Fetch single request details (row-level authorized)
labAbsenceRouter.get('/lab-absence/:id', authenticateToken, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const { id } = req.params;
    const row = db.prepare('SELECT * FROM lab_absence_requests WHERE id = ?').get(id) as any;
    if (!row) {
      return res.status(404).json({ error: 'Lab absence request not found.' });
    }

    if (user.role === 'student') {
      if (row.student_id !== user.userId) {
        return res.status(403).json({ error: 'Access denied.' });
      }
    } else if (user.role === 'faculty' || user.role === 'admin') {
      if (!isFacultyAuthorizedForRequest(user, row)) {
        return res.status(403).json({ error: 'Access denied.' });
      }
    } else {
      return res.status(403).json({ error: 'Access denied.' });
    }

    res.json({ request: row });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 3. REAL-TIME NOTIFICATIONS ENDPOINTS
// ==========================================

// List recipient's own notifications (plus associated request metadata)
labAbsenceRouter.get('/notifications', authenticateToken, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const rows = db
      .prepare(
        `
        SELECT n.*,
               r.student_id, r.student_usn, r.student_name, r.department, r.branch,
               r.semester, r.batch, r.subject_name, r.lab_session_date, r.lab_start_time,
               r.lab_end_time, r.reason, r.supporting_document_url, r.supporting_document_name,
               r.status as request_status, r.faculty_comment, r.faculty_name as decided_faculty_name,
               r.decided_at
        FROM notifications n
        LEFT JOIN lab_absence_requests r ON n.request_id = r.id
        WHERE n.recipient_id = ?
        ORDER BY n.created_at DESC
        LIMIT 100
      `
      )
      .all(user.userId) as any[];

    const notifications = rows.map((row) => ({
      id: row.id,
      recipient_id: row.recipient_id,
      recipient_role: row.recipient_role,
      request_id: row.request_id,
      title: row.title,
      message: row.message,
      is_read: Boolean(row.is_read),
      created_at: row.created_at,
      request: row.student_name
        ? {
            id: row.request_id,
            student_id: row.student_id,
            student_usn: row.student_usn,
            student_name: row.student_name,
            department: row.department,
            branch: row.branch,
            semester: row.semester,
            batch: row.batch,
            subject_name: row.subject_name,
            lab_session_date: row.lab_session_date,
            lab_start_time: row.lab_start_time,
            lab_end_time: row.lab_end_time,
            reason: row.reason,
            supporting_document_url: row.supporting_document_url,
            supporting_document_name: row.supporting_document_name,
            status: row.request_status,
            faculty_comment: row.faculty_comment,
            faculty_name: row.decided_faculty_name,
            decided_at: row.decided_at,
          }
        : null,
    }));

    const unreadCount = notifications.filter((n) => !n.is_read).length;
    res.json({ notifications, unreadCount });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Mark all notifications as read for current user
labAbsenceRouter.patch('/notifications/read-all', authenticateToken, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    db.prepare('UPDATE notifications SET is_read = 1 WHERE recipient_id = ? AND is_read = 0').run(user.userId);
    checkpointDatabase();
    pushNotificationToUser(user.userId, { type: 'notifications:read', unreadCount: 0 });
    res.json({ success: true, unreadCount: 0 });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Mark single notification as read (ownership enforced)
labAbsenceRouter.patch('/notifications/:id/read', authenticateToken, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const { id } = req.params;
    const existing = db.prepare('SELECT id, recipient_id FROM notifications WHERE id = ?').get(id) as
      | { id: string; recipient_id: string }
      | undefined;

    if (!existing) {
      return res.status(404).json({ error: 'Notification not found.' });
    }
    if (existing.recipient_id !== user.userId) {
      return res.status(403).json({ error: 'Access denied.' });
    }

    db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND recipient_id = ?').run(id, user.userId);
    checkpointDatabase();

    const unreadCount = getUnreadCountForUser(user.userId);
    pushNotificationToUser(user.userId, { type: 'notifications:read', unreadCount });
    res.json({ success: true, unreadCount });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});
