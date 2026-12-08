import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Stable project-root database path independent of terminal's current working directory
export const DB_PATH = path.resolve(__dirname, '..', 'smartlab.db');
export const db = new DatabaseSync(DB_PATH);

// Configure SQLite for permanent durability across crashes, restarts, and OS shutdowns
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = FULL;
  PRAGMA busy_timeout = 5000;
`);

export function checkpointDatabase() {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch (err) {
    console.error('Database checkpoint error:', err);
  }
}

// Helper for hashing password with salt
export function hashPassword(password: string, salt?: string): { hash: string; salt: string } {
  const actualSalt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, actualSalt, 1000, 64, 'sha512').toString('hex');
  return { hash, salt: actualSalt };
}

export function verifyPassword(password: string, hash: string, salt: string): boolean {
  if (!password || !hash || !salt) return false;
  const checkHash = crypto.pbkdf2Sync(password, salt, 1000, 64, 'sha512').toString('hex');
  const bufA = Buffer.from(checkHash, 'hex');
  const bufB = Buffer.from(hash, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export const FREE_EXECUTION_LIMIT = 7;

// Up to 7 executions are free; more than 7 executions deducts 1 mark per extra run
export function calculateExecutionPenalty(totalExecutions: number): number {
  if (totalExecutions <= FREE_EXECUTION_LIMIT) return 0;
  return Math.max(0, totalExecutions - FREE_EXECUTION_LIMIT);
}

export function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      role TEXT NOT NULL,
      name TEXT NOT NULL,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      email TEXT NOT NULL,
      branch TEXT,
      semester INTEGER,
      faculty_id TEXT UNIQUE,
      usn TEXT UNIQUE,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS passkeys (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      user_identifier TEXT NOT NULL,
      role TEXT NOT NULL,
      public_key TEXT NOT NULL,
      counter INTEGER NOT NULL DEFAULT 0,
      device_type TEXT,
      backed_up INTEGER DEFAULT 0,
      transports TEXT,
      created_at TEXT NOT NULL,
      last_used_at TEXT
    );

    CREATE TABLE IF NOT EXISTS webauthn_challenges (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      user_identifier TEXT NOT NULL,
      role TEXT NOT NULL,
      type TEXT NOT NULL,
      challenge TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL,
      login_time INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      is_valid INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS recovery_codes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      user_identifier TEXT NOT NULL,
      code TEXT NOT NULL,
      purpose TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS face_templates (
      id TEXT PRIMARY KEY,
      usn TEXT UNIQUE NOT NULL,
      template_data TEXT NOT NULL,
      quality_score REAL NOT NULL,
      registered_at TEXT NOT NULL,
      last_verified_at TEXT
    );

    CREATE TABLE IF NOT EXISTS assignments (
      id TEXT PRIMARY KEY,
      faculty_id TEXT NOT NULL,
      faculty_name TEXT NOT NULL,
      title TEXT NOT NULL,
      subject TEXT NOT NULL,
      lab_number INTEGER NOT NULL,
      problem_statement TEXT NOT NULL,
      instructions TEXT,
      permitted_languages TEXT NOT NULL,
      max_marks INTEGER NOT NULL,
      assigned_date TEXT NOT NULL,
      due_date TEXT NOT NULL,
      branch TEXT NOT NULL,
      semester INTEGER NOT NULL,
      batch TEXT NOT NULL DEFAULT 'all',
      slot_start_time TEXT DEFAULT '00:00',
      slot_end_time TEXT DEFAULT '23:59',
      slot_timezone_offset INTEGER DEFAULT 0,
      allocation_type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'published',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assignment_allocations (
      id TEXT PRIMARY KEY,
      assignment_id TEXT NOT NULL,
      student_usn TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assignment_execution_counters (
      id TEXT PRIMARY KEY,
      assignment_id TEXT NOT NULL,
      student_usn TEXT NOT NULL,
      total_executions INTEGER NOT NULL DEFAULT 0,
      execution_penalty INTEGER NOT NULL DEFAULT 0,
      last_executed_at TEXT NOT NULL,
      UNIQUE(assignment_id, student_usn)
    );

    CREATE TABLE IF NOT EXISTS student_performance_evaluations (
      id TEXT PRIMARY KEY,
      assignment_id TEXT NOT NULL,
      student_usn TEXT NOT NULL,
      student_name TEXT NOT NULL,
      code_correctness_marks REAL NOT NULL DEFAULT 0,
      completion_marks REAL NOT NULL DEFAULT 0,
      activity_effort_marks REAL NOT NULL DEFAULT 0,
      timely_submission_marks REAL NOT NULL DEFAULT 0,
      originality_marks REAL NOT NULL DEFAULT 5,
      slot_attendance_marks REAL NOT NULL DEFAULT 0,
      record_marks REAL NOT NULL DEFAULT 0,
      conduction_marks REAL NOT NULL DEFAULT 0,
      quiz_marks REAL NOT NULL DEFAULT 0,
      copy_paste_penalty REAL NOT NULL DEFAULT 0,
      base_score REAL NOT NULL DEFAULT 0,
      execution_count INTEGER NOT NULL DEFAULT 0,
      execution_penalty INTEGER NOT NULL DEFAULT 0,
      final_score REAL NOT NULL DEFAULT 0,
      flagged_suspicious INTEGER DEFAULT 0,
      flag_reason TEXT,
      active_seconds INTEGER DEFAULT 0,
      idle_seconds INTEGER DEFAULT 0,
      paste_count INTEGER DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Pending',
      last_updated_at TEXT NOT NULL,
      UNIQUE(assignment_id, student_usn)
    );

    CREATE TABLE IF NOT EXISTS student_record_marks (
      id TEXT PRIMARY KEY,
      assignment_id TEXT NOT NULL,
      student_usn TEXT NOT NULL,
      marks REAL NOT NULL DEFAULT 0,
      remarks TEXT,
      uploaded_by TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE(assignment_id, student_usn)
    );

    CREATE TABLE IF NOT EXISTS submissions (
      id TEXT PRIMARY KEY,
      assignment_id TEXT NOT NULL,
      student_usn TEXT NOT NULL,
      student_name TEXT NOT NULL,
      code TEXT NOT NULL,
      language TEXT NOT NULL,
      submitted_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Submitted',
      marks_obtained REAL,
      feedback TEXT,
      evaluated_at TEXT,
      evaluated_by TEXT,
      compilation_count INTEGER DEFAULT 0,
      execution_result TEXT
    );

    CREATE TABLE IF NOT EXISTS code_executions (
      id TEXT PRIMARY KEY,
      student_usn TEXT NOT NULL,
      assignment_id TEXT,
      language TEXT NOT NULL,
      code TEXT NOT NULL,
      status TEXT NOT NULL,
      output TEXT,
      error TEXT,
      execution_time_ms REAL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS quizzes (
      id TEXT PRIMARY KEY,
      faculty_id TEXT NOT NULL,
      faculty_name TEXT NOT NULL,
      title TEXT NOT NULL,
      instructions TEXT,
      branch TEXT NOT NULL,
      semester INTEGER NOT NULL,
      batch TEXT NOT NULL DEFAULT 'all',
      allocation_type TEXT NOT NULL,
      total_marks INTEGER NOT NULL,
      marks_per_question INTEGER NOT NULL,
      duration_minutes INTEGER NOT NULL,
      start_time TEXT,
      end_time TEXT,
      status TEXT NOT NULL DEFAULT 'published',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS quiz_questions (
      id TEXT PRIMARY KEY,
      quiz_id TEXT NOT NULL,
      question_text TEXT NOT NULL,
      options TEXT NOT NULL,
      correct_answer TEXT NOT NULL,
      marks INTEGER NOT NULL,
      order_num INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS quiz_allocations (
      id TEXT PRIMARY KEY,
      quiz_id TEXT NOT NULL,
      student_usn TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS quiz_attempts (
      id TEXT PRIMARY KEY,
      quiz_id TEXT NOT NULL,
      student_usn TEXT NOT NULL,
      student_name TEXT NOT NULL,
      answers TEXT NOT NULL,
      score INTEGER NOT NULL,
      total_marks INTEGER NOT NULL,
      submitted_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS activity_sessions (
      id TEXT PRIMARY KEY,
      student_usn TEXT NOT NULL,
      student_name TEXT NOT NULL,
      login_time TEXT NOT NULL,
      logout_time TEXT,
      last_heartbeat TEXT NOT NULL,
      active_seconds INTEGER DEFAULT 0,
      idle_seconds INTEGER DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Active'
    );

    CREATE TABLE IF NOT EXISTS activity_events (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      student_usn TEXT NOT NULL,
      event_type TEXT NOT NULL,
      details TEXT,
      timestamp TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS paste_events (
      id TEXT PRIMARY KEY,
      student_usn TEXT NOT NULL,
      assignment_id TEXT,
      character_count INTEGER NOT NULL,
      pasted_snippet TEXT NOT NULL,
      flagged_suspicious INTEGER DEFAULT 0,
      timestamp TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS system_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_users_usn ON users(usn);
    CREATE INDEX IF NOT EXISTS idx_users_faculty_id ON users(faculty_id);
    CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);
    CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
    CREATE INDEX IF NOT EXISTS idx_face_templates_usn ON face_templates(usn);
    CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id);
  `);

  // Safe schema migration: ensure any missing columns are added without touching existing data
  ensureUsersColumns();
  ensureAssignmentsColumns();
  ensureQuizzesColumns();
  ensurePerformanceColumns();

  // Seed default faculty account and system config only if database has not been initialized yet
  seedData();
}

function ensureAssignmentsColumns() {
  const cols = db.prepare('PRAGMA table_info(assignments)').all() as Array<{ name: string }>;
  const colNames = new Set(cols.map((c) => c.name));
  if (!colNames.has('batch')) {
    db.exec(`ALTER TABLE assignments ADD COLUMN batch TEXT NOT NULL DEFAULT 'all';`);
  }
  if (!colNames.has('slot_start_time')) {
    db.exec(`ALTER TABLE assignments ADD COLUMN slot_start_time TEXT DEFAULT '00:00';`);
  }
  if (!colNames.has('slot_end_time')) {
    db.exec(`ALTER TABLE assignments ADD COLUMN slot_end_time TEXT DEFAULT '23:59';`);
  }
  if (!colNames.has('slot_timezone_offset')) {
    db.exec(`ALTER TABLE assignments ADD COLUMN slot_timezone_offset INTEGER DEFAULT 0;`);
  }
}

function ensurePerformanceColumns() {
  const cols = db.prepare('PRAGMA table_info(student_performance_evaluations)').all() as Array<{ name: string }>;
  const colNames = new Set(cols.map((c) => c.name));
  if (!colNames.has('slot_attendance_marks')) {
    db.exec(`ALTER TABLE student_performance_evaluations ADD COLUMN slot_attendance_marks REAL NOT NULL DEFAULT 0;`);
  }
  if (!colNames.has('record_marks')) {
    db.exec(`ALTER TABLE student_performance_evaluations ADD COLUMN record_marks REAL NOT NULL DEFAULT 0;`);
  }
  if (!colNames.has('conduction_marks')) {
    db.exec(`ALTER TABLE student_performance_evaluations ADD COLUMN conduction_marks REAL NOT NULL DEFAULT 0;`);
  }
  if (!colNames.has('quiz_marks')) {
    db.exec(`ALTER TABLE student_performance_evaluations ADD COLUMN quiz_marks REAL NOT NULL DEFAULT 0;`);
  }
  if (!colNames.has('copy_paste_penalty')) {
    db.exec(`ALTER TABLE student_performance_evaluations ADD COLUMN copy_paste_penalty REAL NOT NULL DEFAULT 0;`);
  }
}

function ensureQuizzesColumns() {
  const quizCols = db.prepare('PRAGMA table_info(quizzes)').all() as Array<{ name: string }>;
  const quizColNames = new Set(quizCols.map((c) => c.name));
  if (!quizColNames.has('question_link')) {
    db.exec(`ALTER TABLE quizzes ADD COLUMN question_link TEXT;`);
  }
  if (!quizColNames.has('batch')) {
    db.exec(`ALTER TABLE quizzes ADD COLUMN batch TEXT NOT NULL DEFAULT 'all';`);
  }

  const questionCols = db.prepare('PRAGMA table_info(quiz_questions)').all() as Array<{ name: string }>;
  const questionColNames = new Set(questionCols.map((c) => c.name));
  if (!questionColNames.has('question_link')) {
    db.exec(`ALTER TABLE quiz_questions ADD COLUMN question_link TEXT;`);
  }
}

function ensureUsersColumns() {
  const cols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  const colNames = new Set(cols.map((c) => c.name));
  if (!colNames.has('status')) {
    db.exec(`ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active';`);
  }
  if (!colNames.has('branch')) {
    db.exec(`ALTER TABLE users ADD COLUMN branch TEXT;`);
  }
  if (!colNames.has('semester')) {
    db.exec(`ALTER TABLE users ADD COLUMN semester INTEGER;`);
  }
  if (!colNames.has('batch')) {
    db.exec(`ALTER TABLE users ADD COLUMN batch TEXT;`);
  }
  if (!colNames.has('faculty_id')) {
    db.exec(`ALTER TABLE users ADD COLUMN faculty_id TEXT;`);
  }
  if (!colNames.has('usn')) {
    db.exec(`ALTER TABLE users ADD COLUMN usn TEXT;`);
  }
}

export function deriveYearBatchFromUsn(usn?: string | null): string | null {
  if (!usn) return null;
  const match = String(usn).trim().toUpperCase().match(/^\d[A-Z]{2}(\d{2})[A-Z]{2,3}\d+$/);
  if (match && match[1]) {
    return `20${match[1]}`;
  }
  return null;
}

export function resolveStudentBatch(usn?: string | null, storedBatch?: string | null): string {
  if (storedBatch && storedBatch.trim()) {
    return storedBatch.trim().toUpperCase();
  }
  return deriveYearBatchFromUsn(usn) || 'A';
}

function seedData() {
  const seedFlag = db.prepare("SELECT value FROM system_config WHERE key = 'initial_seed_completed'").get() as { value: string } | undefined;
  if (seedFlag?.value === 'true') {
    return; // Already initialized
  }

  const checkUsers = db.prepare('SELECT COUNT(*) as count FROM users').get() as { count: number };
  if (checkUsers && checkUsers.count > 0) {
    db.prepare("INSERT OR IGNORE INTO system_config (key, value) VALUES ('initial_seed_completed', 'true')").run();
    return; // Existing database already contains users; never overwrite or reset
  }

  const now = new Date().toISOString();

  // Seed default Faculty account: Dr. Bhavesh S S (no sample students, labs, quizzes, or monitoring data)
  const facultyCreds = hashPassword('Faculty@123', 'faculty_salt_2026');
  db.prepare(`
    INSERT INTO users (id, role, name, username, password_hash, salt, email, branch, faculty_id, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'fac_bhavesh',
    'faculty',
    'Dr. Bhavesh S S',
    'bhavesh_ise',
    facultyCreds.hash,
    facultyCreds.salt,
    'dr.bhavesh@smartlab.edu',
    'ISE',
    'FAC-ISE-001',
    'active',
    now
  );

  // Save Judge0 configuration default (without overwriting existing config)
  db.prepare(`
    INSERT OR IGNORE INTO system_config (key, value)
    VALUES (?, ?)
  `).run('judge0_config', JSON.stringify({
    endpoint: 'https://judge0-ce.p.rapidapi.com',
    apiKey: '',
    useBuiltinFallback: true
  }));

  db.prepare(`
    INSERT OR IGNORE INTO system_config (key, value)
    VALUES ('initial_seed_completed', 'true')
  `).run();
}

function parseSlotWindowUtc(
  assignedDate?: string | null,
  slotStartTime?: string | null,
  slotEndTime?: string | null,
  tzOffsetMinutes = 0
): { startMs: number; endMs: number } | null {
  if (!assignedDate || !slotStartTime || !slotEndTime) return null;
  const dateParts = assignedDate.split('-').map(Number);
  const startParts = slotStartTime.split(':').map(Number);
  const endParts = slotEndTime.split(':').map(Number);
  if (dateParts.length !== 3 || startParts.length < 2 || endParts.length < 2) return null;

  const [year, month, day] = dateParts;
  const [sh, sm] = startParts;
  const [eh, em] = endParts;
  if ([year, month, day, sh, sm, eh, em].some((n) => !Number.isFinite(n))) return null;

  const offsetMs = Number(tzOffsetMinutes || 0) * 60_000;
  const startMs = Date.UTC(year, month - 1, day, sh, sm, 0, 0) + offsetMs;
  let endMs = Date.UTC(year, month - 1, day, eh, em, 59, 999) + offsetMs;
  if (endMs <= startMs) {
    endMs += 24 * 60 * 60 * 1000;
  }
  return { startMs, endMs };
}

export interface AssignmentWorkWindowResult {
  isOpen: boolean;
  reason: 'open' | 'upcoming' | 'ended' | 'outside_slot_before' | 'outside_slot_after';
  message: string;
  slotStart: string;
  slotEnd: string;
}

export function evaluateAssignmentWorkWindow(
  assignment: {
    assigned_date?: string | null;
    due_date?: string | null;
    slot_start_time?: string | null;
    slot_end_time?: string | null;
    slot_timezone_offset?: number | null;
  },
  nowMs: number = Date.now()
): AssignmentWorkWindowResult {
  const slotStart = String(assignment.slot_start_time || '00:00').trim();
  const slotEnd = String(assignment.slot_end_time || '23:59').trim();
  const assignedDate = String(assignment.assigned_date || '').trim();
  const dueDate = String(assignment.due_date || assignedDate).trim();

  if (!assignedDate) {
    return {
      isOpen: true,
      reason: 'open',
      message: `Active work slot (${slotStart} – ${slotEnd})`,
      slotStart,
      slotEnd
    };
  }

  const pad2 = (n: number) => String(n).padStart(2, '0');
  const toDateStr = (d: Date) => `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;

  const offsetMs = Number(assignment.slot_timezone_offset ?? 0) * 60_000;
  const localNow = new Date(nowMs - offsetMs);
  const localYesterday = new Date(nowMs - offsetMs - 86_400_000);
  const localDateStr = toDateStr(localNow);
  const localYesterdayStr = toDateStr(localYesterday);
  const localMinutes = localNow.getUTCHours() * 60 + localNow.getUTCMinutes();

  const startParts = slotStart.split(':').map(Number);
  const endParts = slotEnd.split(':').map(Number);
  const startMins =
    startParts.length >= 2 && Number.isFinite(startParts[0]) && Number.isFinite(startParts[1])
      ? startParts[0] * 60 + startParts[1]
      : 0;
  const endMins =
    endParts.length >= 2 && Number.isFinite(endParts[0]) && Number.isFinite(endParts[1])
      ? endParts[0] * 60 + endParts[1]
      : 23 * 60 + 59;

  const isFull24h = (startMins === 0 && endMins >= 23 * 60 + 59) || (slotStart === '00:00' && slotEnd === '23:59');
  const scheduleLabel = `${assignedDate}${dueDate && dueDate !== assignedDate ? ` to ${dueDate}` : ''} (${slotStart} – ${slotEnd} 24h)`;

  if (localDateStr < assignedDate) {
    return {
      isOpen: false,
      reason: 'upcoming',
      message: `Coding is disabled until the scheduled lab window: ${scheduleLabel}.`,
      slotStart,
      slotEnd
    };
  }

  if (dueDate && localDateStr > dueDate) {
    if (!isFull24h && endMins < startMins && localYesterdayStr >= assignedDate && localYesterdayStr <= dueDate && localMinutes <= endMins) {
      return {
        isOpen: true,
        reason: 'open',
        message: `Active work slot (${slotStart} – ${slotEnd})`,
        slotStart,
        slotEnd
      };
    }
    return {
      isOpen: false,
      reason: 'ended',
      message: `The scheduled lab deadline (${dueDate} ${slotEnd}) has ended. Writing code is now disabled.`,
      slotStart,
      slotEnd
    };
  }

  if (isFull24h) {
    return {
      isOpen: true,
      reason: 'open',
      message: `Active 24-hour work window (${assignedDate} to ${dueDate})`,
      slotStart,
      slotEnd
    };
  }

  if (endMins >= startMins) {
    if (localMinutes >= startMins && localMinutes <= endMins) {
      return {
        isOpen: true,
        reason: 'open',
        message: `Active work slot (${slotStart} – ${slotEnd})`,
        slotStart,
        slotEnd
      };
    }
    return {
      isOpen: false,
      reason: localMinutes < startMins ? 'outside_slot_before' : 'outside_slot_after',
      message: `Coding is disabled outside your scheduled lab slot (${slotStart} – ${slotEnd} 24h). Schedule: ${scheduleLabel}.`,
      slotStart,
      slotEnd
    };
  }

  if (localMinutes >= startMins || (localYesterdayStr >= assignedDate && localMinutes <= endMins)) {
    return {
      isOpen: true,
      reason: 'open',
      message: `Active overnight slot (${slotStart} – ${slotEnd})`,
      slotStart,
      slotEnd
    };
  }

  return {
    isOpen: false,
    reason: localMinutes < startMins ? 'outside_slot_before' : 'outside_slot_after',
    message: `Coding is disabled outside your scheduled lab slot (${slotStart} – ${slotEnd} 24h). Schedule: ${scheduleLabel}.`,
    slotStart,
    slotEnd
  };
}

export function syncPerformanceAndCounters() {
  let inTx = false;
  try {
    const allocations = db.prepare(`
      SELECT aa.assignment_id, aa.student_usn, u.name as student_name, a.title, a.assigned_date, a.due_date, a.max_marks,
             a.slot_start_time, a.slot_end_time, a.slot_timezone_offset
      FROM assignment_allocations aa
      JOIN users u ON aa.student_usn = u.usn
      JOIN assignments a ON aa.assignment_id = a.id
    `).all() as any[];

    const now = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    inTx = true;

    for (const alloc of allocations) {
      // 1. Check or initialize assignment execution counter
      const execCountRow = db.prepare(`
        SELECT COUNT(*) as count, MAX(created_at) as last_exec
        FROM code_executions
        WHERE student_usn = ? AND assignment_id = ?
      `).get(alloc.student_usn, alloc.assignment_id) as { count: number; last_exec: string | null };

      const execCount = execCountRow?.count || 0;
      const penalty = calculateExecutionPenalty(execCount);

      db.prepare(`
        INSERT INTO assignment_execution_counters (
          id, assignment_id, student_usn, total_executions, execution_penalty, last_executed_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(assignment_id, student_usn) DO UPDATE SET
          total_executions = excluded.total_executions,
          execution_penalty = excluded.execution_penalty,
          last_executed_at = excluded.last_executed_at
      `).run(
        `cnt_${alloc.assignment_id}_${alloc.student_usn}`,
        alloc.assignment_id,
        alloc.student_usn,
        execCount,
        penalty,
        execCountRow?.last_exec || now
      );

      // 2. Performance breakdown (New 100-Mark Model: Slot Attendance 20 + Record 20 + Conduction 40 + Quiz 20)
      const submission = db.prepare(`
        SELECT * FROM submissions WHERE assignment_id = ? AND student_usn = ?
      `).get(alloc.assignment_id, alloc.student_usn) as any;

      const actRow = db.prepare(`
        SELECT COUNT(*) as session_count, SUM(active_seconds) as total_active, SUM(idle_seconds) as total_idle
        FROM activity_sessions WHERE student_usn = ?
      `).get(alloc.student_usn) as { session_count: number; total_active: number | null; total_idle: number | null };
      const hasSession = (actRow?.session_count || 0) > 0;
      const activeSec = actRow?.total_active || 0;
      const idleSec = actRow?.total_idle || 0;

      const pasteRow = db.prepare(`
        SELECT COUNT(*) as count, SUM(character_count) as total_chars, SUM(flagged_suspicious) as flagged
        FROM paste_events WHERE student_usn = ? AND assignment_id = ?
      `).get(alloc.student_usn, alloc.assignment_id) as any;
      const pasteCount = pasteRow?.count || 0;
      const copyPasteDetected = pasteCount > 0 || (pasteRow?.flagged || 0) > 0;

      // Component 1: Lab Slot Attendance (max 20)
      let attendedLabSlot = false;
      const slotWindow = parseSlotWindowUtc(
        alloc.assigned_date,
        alloc.slot_start_time,
        alloc.slot_end_time,
        alloc.slot_timezone_offset
      );

      if (slotWindow) {
        const isFull24h = alloc.slot_start_time === '00:00' && alloc.slot_end_time === '23:59';
        const sessions = db.prepare(`
          SELECT login_time, last_heartbeat, logout_time
          FROM activity_sessions
          WHERE student_usn = ?
        `).all(alloc.student_usn) as Array<{ login_time: string; last_heartbeat: string; logout_time: string | null }>;

        const sessionInSlot = sessions.some((s) => {
          const sStart = Date.parse(s.login_time);
          const sEnd = Date.parse(s.logout_time || s.last_heartbeat || s.login_time);
          if (!Number.isFinite(sStart)) return false;
          const endVal = Number.isFinite(sEnd) ? sEnd : sStart;
          return sStart <= slotWindow.endMs && endVal >= slotWindow.startMs;
        });

        const execRows = db.prepare(`
          SELECT created_at FROM code_executions WHERE student_usn = ? AND assignment_id = ?
        `).all(alloc.student_usn, alloc.assignment_id) as Array<{ created_at: string }>;
        const execInSlot = execRows.some((e) => {
          const ts = Date.parse(e.created_at);
          return Number.isFinite(ts) && ts >= slotWindow.startMs && ts <= slotWindow.endMs;
        });

        const subTs = submission?.submitted_at ? Date.parse(submission.submitted_at) : NaN;
        const subInSlot = Number.isFinite(subTs) && subTs >= slotWindow.startMs && subTs <= slotWindow.endMs;

        attendedLabSlot = sessionInSlot || execInSlot || subInSlot || (isFull24h && (hasSession || execCount > 0 || Boolean(submission)));
      } else {
        attendedLabSlot = hasSession || execCount > 0 || Boolean(submission);
      }

      const slotAttendanceMarks = attendedLabSlot ? 20 : 0;

      // Component 2: Faculty-Uploaded Record Marks (max 20)
      const recordRow = db.prepare(`
        SELECT marks FROM student_record_marks
        WHERE assignment_id = ? AND student_usn = ?
      `).get(alloc.assignment_id, alloc.student_usn) as { marks: number } | undefined;
      const recordMarks = recordRow
        ? Math.max(0, Math.min(20, Math.round(Number(recordRow.marks) * 10) / 10))
        : 0;

      // Component 3: Lab Conduction (max 40)
      // - Up to 7 executions free; >7 deducts 1 mark per execution over 7
      // - Any Ctrl+C / Ctrl+V / paste attempt deducts all 40 conduction marks
      let conductionMarks = 0;
      let copyPastePenalty = 0;
      let flagged = 0;
      let flagReason: string | null = null;

      if (copyPasteDetected) {
        conductionMarks = 0;
        copyPastePenalty = 40;
        flagged = 1;
        flagReason = 'Copy/Paste (Ctrl+C / Ctrl+V) detected — entire 40 conduction marks deducted';
      } else if (execCount > 0 || submission) {
        conductionMarks = Math.max(0, 40 - penalty);
      }

      // Component 4: Quiz Marks (max 20)
      const quizRow = db.prepare(`
        SELECT COALESCE(SUM(score), 0) as total_score, COALESCE(SUM(total_marks), 0) as max_score
        FROM quiz_attempts
        WHERE student_usn = ?
      `).get(alloc.student_usn) as { total_score: number; max_score: number } | undefined;
      const quizMarks =
        quizRow && quizRow.max_score > 0
          ? Math.max(0, Math.min(20, Math.round((quizRow.total_score / quizRow.max_score) * 20)))
          : 0;

      let status = 'Pending';
      if (submission) {
        status = 'Submitted';
      } else if (execCount > 0) {
        status = 'In Progress';
      }

      const conductionRaw = execCount > 0 || submission ? 40 : 0;
      const baseScore = slotAttendanceMarks + recordMarks + conductionRaw + quizMarks;
      const finalScore = Math.max(
        0,
        Math.min(100, Math.round(slotAttendanceMarks + recordMarks + conductionMarks + quizMarks))
      );

      db.prepare(`
        INSERT INTO student_performance_evaluations (
          id, assignment_id, student_usn, student_name,
          code_correctness_marks, completion_marks, activity_effort_marks,
          timely_submission_marks, originality_marks,
          slot_attendance_marks, record_marks, conduction_marks, quiz_marks, copy_paste_penalty,
          base_score, execution_count, execution_penalty, final_score,
          flagged_suspicious, flag_reason, active_seconds, idle_seconds,
          paste_count, status, last_updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(assignment_id, student_usn) DO UPDATE SET
          student_name = excluded.student_name,
          code_correctness_marks = excluded.code_correctness_marks,
          completion_marks = excluded.completion_marks,
          activity_effort_marks = excluded.activity_effort_marks,
          timely_submission_marks = excluded.timely_submission_marks,
          originality_marks = excluded.originality_marks,
          slot_attendance_marks = excluded.slot_attendance_marks,
          record_marks = excluded.record_marks,
          conduction_marks = excluded.conduction_marks,
          quiz_marks = excluded.quiz_marks,
          copy_paste_penalty = excluded.copy_paste_penalty,
          base_score = excluded.base_score,
          execution_count = excluded.execution_count,
          execution_penalty = excluded.execution_penalty,
          final_score = excluded.final_score,
          flagged_suspicious = excluded.flagged_suspicious,
          flag_reason = excluded.flag_reason,
          active_seconds = excluded.active_seconds,
          idle_seconds = excluded.idle_seconds,
          paste_count = excluded.paste_count,
          status = excluded.status,
          last_updated_at = excluded.last_updated_at
      `).run(
        `eval_${alloc.assignment_id}_${alloc.student_usn}`,
        alloc.assignment_id,
        alloc.student_usn,
        alloc.student_name,
        conductionMarks,
        slotAttendanceMarks,
        recordMarks,
        quizMarks,
        copyPasteDetected ? 0 : 5,
        slotAttendanceMarks,
        recordMarks,
        conductionMarks,
        quizMarks,
        copyPastePenalty,
        baseScore,
        execCount,
        penalty,
        finalScore,
        flagged,
        flagReason,
        activeSec,
        idleSec,
        pasteCount,
        status,
        now
      );
    }
    db.exec('COMMIT');
    inTx = false;
  } catch (e) {
    if (inTx) {
      try { db.exec('ROLLBACK'); } catch {}
    }
    console.error('Error syncing performance and counters:', e);
  }
}

initDatabase();
setImmediate(() => syncPerformanceAndCounters());

