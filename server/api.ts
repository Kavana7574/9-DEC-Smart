import express, { Request, Response, NextFunction } from 'express';
import crypto from 'node:crypto';
import cookieParser from 'cookie-parser';
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import { db, hashPassword, verifyPassword, calculateExecutionPenalty, FREE_EXECUTION_LIMIT, syncPerformanceAndCounters, checkpointDatabase, deriveYearBatchFromUsn, resolveStudentBatch, evaluateAssignmentWorkWindow, evaluateStudentLabLock, isLockRuleActiveNow, LabLockScheduleRow, normalizeDistributionWeights, DEFAULT_EXECUTION_WEIGHT, DEFAULT_VIVA_WEIGHT, DEFAULT_JOURNAL_WEIGHT } from './db.js';
import { compareFaceEmbeddings, verifyLiveness } from './faceBiometrics.js';
import { executeCode } from './codeRunner.js';
import { evaluateCodeSuitability, CodeValidationResult } from './codeValidator.js';
import { labAbsenceRouter } from './labAbsence.js';
import { pushRealtimeEvent, pushNotificationToUser, getUnreadCountForUser } from './realtime.js';

// Anti-spam debounce for code execution requests
const lastExecutionTimes = new Map<string, number>();

export const apiRouter = express.Router();
apiRouter.use(express.json({ limit: '10mb' }));
apiRouter.use(cookieParser());

function getReqTimezoneOffset(req: Request): number {
  const raw = req.headers['x-timezone-offset'];
  const val = Number(Array.isArray(raw) ? raw[0] : raw);
  return Number.isFinite(val) ? val : 0;
}

// Normalizes and verifies language permission against allowed list
export function isLanguagePermitted(permitted: any[], reqLang: string): boolean {
  if (!Array.isArray(permitted) || permitted.length === 0) return true;
  const normalize = (l: string) => {
    const s = String(l || '').trim().toLowerCase();
    if (s === 'c++') return 'cpp';
    return s;
  };
  const target = normalize(reqLang);
  return permitted.some((p) => normalize(p) === target);
}

// Dynamic Relying Party resolver for WebAuthn passkeys
export function getRelyingParty(req: Request) {
  const hostHeader = (req.headers['x-forwarded-host'] as string) || req.headers.host || 'localhost:3000';
  const hostname = hostHeader.split(':')[0];
  const proto = (req.headers['x-forwarded-proto'] as string) || (req.secure ? 'https' : 'http');
  const origin = (req.headers.origin as string) || `${proto}://${hostHeader}`;
  return { rpID: hostname, rpName: 'SmartLab Security Gateway', origin };
}

// In-memory token store for active sessions (backed up by user_sessions table)
export interface SessionData {
  userId: string;
  role: 'student' | 'faculty' | 'admin';
  name: string;
  usn?: string;
  facultyId?: string;
  branch?: string;
  semester?: number;
  batch?: string;
  loginTime: number;
}
export const activeSessions = new Map<string, SessionData>();

// Temporary challenge tokens for 2-step face / passkey login
interface ChallengeData {
  userId: string;
  identifier: string;
  usn?: string;
  name: string;
  role: 'student' | 'faculty' | 'admin';
  branch?: string;
  semester?: number;
  batch?: string;
  expiresAt: number;
}
const faceChallenges = new Map<string, ChallengeData>();

// Helper to revoke a session everywhere
export function revokeSession(token: string) {
  activeSessions.delete(token);
  try {
    db.prepare('UPDATE user_sessions SET is_valid = 0 WHERE token = ?').run(token);
  } catch (e) {
    // ignore if table error
  }
}

const SESSION_TTL_MS = 30 * 24 * 3600 * 1000; // 30 days persistent session across restarts/shutdowns

function setSessionCookie(res: Response, token: string) {
  const req = res.req as Request | undefined;
  const isHttps = Boolean(req?.secure || req?.headers?.['x-forwarded-proto'] === 'https');
  res.cookie('smartlab_session', token, {
    httpOnly: true,
    secure: isHttps,
    sameSite: isHttps ? 'none' : 'lax',
    maxAge: SESSION_TTL_MS,
  });
}

// Helper to issue an authenticated session
export function issueSession(res: Response, user: any): { token: string; sessionData: SessionData } {
  const token = crypto.randomBytes(32).toString('hex');
  const sessionData: SessionData = {
    userId: user.id,
    role: user.role,
    name: user.name,
    usn: user.usn,
    facultyId: user.faculty_id,
    branch: user.branch,
    semester: user.semester,
    batch: user.batch ? user.batch : (user.role === 'student' ? resolveStudentBatch(user.usn, user.batch) : undefined),
    loginTime: Date.now(),
  };

  activeSessions.set(token, sessionData);

  // Persist to SQLite user_sessions table and flush to disk immediately
  const expiresAt = Date.now() + SESSION_TTL_MS;
  try {
    db.prepare(`
      INSERT INTO user_sessions (token, user_id, role, login_time, expires_at, is_valid)
      VALUES (?, ?, ?, ?, ?, 1)
    `).run(token, user.id, user.role, sessionData.loginTime, expiresAt);
    checkpointDatabase();
  } catch (e) {
    console.error('Session persistence error:', e);
  }

  setSessionCookie(res, token);

  return { token, sessionData };
}

// Auth Middleware: checks Bearer header & HTTP-only cookies, validates against SQLite database
export function authenticateToken(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  const bearerToken = authHeader && authHeader.split(' ')[1];
  const cookieToken = req.cookies && req.cookies['smartlab_session'];
  const token = bearerToken || cookieToken;

  if (!token) {
    return res.status(401).json({ error: 'Access token required' });
  }

  // 1. Check in-memory store
  let session = activeSessions.get(token);

  // 2. Fallback to user_sessions table in SQLite
  if (!session) {
    try {
      const dbSession = db.prepare('SELECT * FROM user_sessions WHERE token = ? AND is_valid = 1').get(token) as any;
      if (dbSession && dbSession.expires_at > Date.now()) {
        const user = db.prepare('SELECT id, role, name, usn, faculty_id, branch, semester, batch, status FROM users WHERE id = ?').get(dbSession.user_id) as any;
        if (user && user.status === 'active') {
          session = {
            userId: user.id,
            role: user.role,
            name: user.name,
            usn: user.usn,
            facultyId: user.faculty_id,
            branch: user.branch,
            semester: user.semester,
            batch: user.role === 'student' ? resolveStudentBatch(user.usn, user.batch) : undefined,
            loginTime: dbSession.login_time,
          };
          activeSessions.set(token, session);
        }
      }
    } catch (e) {
      console.error('Auth lookup error:', e);
    }
  }

  if (!session) {
    return res.status(401).json({ error: 'Invalid or expired session. Please sign in again.' });
  }

  // CRITICAL REQUIREMENT 1: Always verify actual user role and status from the backend database!
  const dbUser = db.prepare('SELECT role, status FROM users WHERE id = ?').get(session.userId) as any;
  if (!dbUser || dbUser.status !== 'active') {
    revokeSession(token);
    res.clearCookie('smartlab_session');
    return res.status(401).json({ error: 'User account is inactive or revoked.' });
  }

  // Enforce DB role over session if any tampering occurred
  session.role = dbUser.role;

  (req as any).user = session;
  (req as any).token = token;
  next();
}

// Strict Faculty Middleware: Re-verifies role directly in SQLite DB, rejects students with HTTP 403
export function requireFaculty(req: Request, res: Response, next: NextFunction) {
  const user = (req as any).user as SessionData;
  if (!user) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  // Re-verify role directly against SQLite database to prevent any browser inspection or URL tampering
  const dbUser = db.prepare('SELECT role, status FROM users WHERE id = ?').get(user.userId) as any;
  if (!dbUser || (dbUser.role !== 'faculty' && dbUser.role !== 'admin') || dbUser.status !== 'active') {
    return res.status(403).json({ 
      error: 'Unauthorized Access: You do not have faculty credentials. Access forbidden.',
      role: dbUser?.role || user.role,
      requiredRole: 'faculty'
    });
  }
  next();
}

// Strict Student Middleware: Re-verifies role directly in SQLite DB
export function requireStudent(req: Request, res: Response, next: NextFunction) {
  const user = (req as any).user as SessionData;
  if (!user) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const dbUser = db.prepare('SELECT role, status FROM users WHERE id = ?').get(user.userId) as any;
  if (!dbUser || dbUser.role !== 'student' || dbUser.status !== 'active') {
    return res.status(403).json({ 
      error: 'Unauthorized Access: Student credentials required.',
      role: dbUser?.role || user.role,
      requiredRole: 'student'
    });
  }
  next();
}

// ==========================================
// 1. AUTHENTICATION & WEBAUTHN PASSKEYS ROUTES
// ==========================================

// Student Registration (USN, Password, Branch, Semester, Batch)
apiRouter.post('/auth/student-register', (req, res) => {
  let inTransaction = false;
  try {
    const {
      fullName,
      usn,
      password,
      confirmPassword,
      email,
      branch,
      semester,
      batch
    } = req.body;

    const cleanUsn = (usn || '').trim().toUpperCase();
    const cleanEmail = (email || `${cleanUsn.toLowerCase()}@smartlab.edu`).trim().toLowerCase();
    const cleanName = (fullName || '').trim();
    const semNum = Number(semester);
    const cleanBatch = resolveStudentBatch(cleanUsn, batch);

    if (!cleanName || !cleanUsn || !password || !confirmPassword || !branch || !semester) {
      return res.status(400).json({ error: 'Full Name, USN, Password, Confirm Password, Branch, and Semester are all required.' });
    }

    if (!Number.isInteger(semNum) || semNum < 1 || semNum > 8) {
      return res.status(400).json({ error: 'Semester must be between 1 and 8.' });
    }

    if (password !== confirmPassword) {
      return res.status(400).json({ error: 'Passwords do not match.' });
    }

    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
    }

    // Check uniqueness across USN and email (case-insensitive)
    const existing = db.prepare(`
      SELECT id, usn, email
      FROM users
      WHERE UPPER(usn) = ? OR LOWER(email) = ?
    `).get(cleanUsn, cleanEmail) as any;

    if (existing) {
      return res.status(409).json({ error: 'Account already registered. Please sign in.' });
    }

    // Derive internal username column value safely for existing SQLite UNIQUE NOT NULL schema
    let internalUsername = cleanUsn.toLowerCase();
    const usernameCollision = db.prepare('SELECT id FROM users WHERE LOWER(username) = ?').get(internalUsername);
    if (usernameCollision) {
      internalUsername = cleanEmail;
    }

    const { hash, salt } = hashPassword(password);
    const userId = `usr_${cleanUsn.toLowerCase()}`;
    const now = new Date().toISOString();

    db.exec('BEGIN IMMEDIATE');
    inTransaction = true;

    // Insert user permanently in SQLite
    db.prepare(`
      INSERT INTO users (id, role, name, username, password_hash, salt, email, branch, semester, batch, usn, status, created_at)
      VALUES (?, 'student', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
    `).run(userId, cleanName, internalUsername, hash, salt, cleanEmail, branch, semNum, cleanBatch, cleanUsn, now);

    // Auto-allocate existing published assignments & quizzes matching this student's branch, semester, and batch
    const matchingAssignments = db.prepare(`
      SELECT id FROM assignments
      WHERE branch = ? AND semester = ? AND status = ?
        AND (
          allocation_type = 'all'
          OR (allocation_type = 'batch' AND UPPER(COALESCE(batch, 'all')) IN ('ALL', UPPER(?)))
        )
    `).all(branch, semNum, 'published', cleanBatch) as { id: string }[];
    for (const a of matchingAssignments) {
      db.prepare('INSERT OR IGNORE INTO assignment_allocations (id, assignment_id, student_usn) VALUES (?, ?, ?)')
        .run(`alloc_${a.id}_${cleanUsn}`, a.id, cleanUsn);
    }

    const matchingQuizzes = db.prepare(`
      SELECT id FROM quizzes
      WHERE branch = ? AND semester = ? AND status = ?
        AND (
          allocation_type = 'all'
          OR (allocation_type = 'batch' AND UPPER(COALESCE(batch, 'all')) IN ('ALL', UPPER(?)))
        )
    `).all(branch, semNum, 'published', cleanBatch) as { id: string }[];
    for (const q of matchingQuizzes) {
      db.prepare('INSERT OR IGNORE INTO quiz_allocations (id, quiz_id, student_usn) VALUES (?, ?, ?)')
        .run(`qalloc_${q.id}_${cleanUsn}`, q.id, cleanUsn);
    }

    db.exec('COMMIT');
    inTransaction = false;
    checkpointDatabase();

    res.json({
      success: true,
      message: 'Student account registered successfully. You can now sign in with your USN and password.'
    });
  } catch (err: any) {
    if (inTransaction) {
      try { db.exec('ROLLBACK'); } catch {}
    }
    if (err?.message && err.message.includes('UNIQUE constraint failed')) {
      return res.status(409).json({ error: 'Account already registered. Please sign in.' });
    }
    console.error('Registration error:', err);
    res.status(500).json({ error: err.message || 'Registration failed' });
  }
});

// Direct Student Login: Validate USN, Password, Branch, Semester and issue session
apiRouter.post('/auth/student-login', (req, res) => {
  try {
    const { usn, password, branch, semester } = req.body;

    if (!usn || !password || !branch || !semester) {
      return res.status(400).json({ error: 'USN, Password, Branch, and Semester are all required.' });
    }

    const cleanUsn = usn.trim().toUpperCase();
    const user = db.prepare('SELECT * FROM users WHERE UPPER(usn) = ? AND role = ?').get(cleanUsn, 'student') as any;

    if (!user) {
      return res.status(401).json({ error: 'Student not found with this USN.' });
    }

    if (user.status !== 'active') {
      return res.status(403).json({ error: 'Student account is inactive or disabled. Please contact administration.' });
    }

    if (user.branch !== branch || Number(user.semester) !== Number(semester)) {
      return res.status(401).json({
        error: `Registered branch/semester (${user.branch}, Sem ${user.semester}) does not match entered values.`
      });
    }

    const passwordOk = verifyPassword(password, user.password_hash, user.salt);
    if (!passwordOk) {
      return res.status(401).json({ error: 'Invalid password credentials.' });
    }

    const { token, sessionData } = issueSession(res, user);
    const now = new Date().toISOString();

    const sessionId = `sess_${cleanUsn}_${Date.now()}`;
    db.prepare(`
      INSERT INTO activity_sessions (id, student_usn, student_name, login_time, last_heartbeat, active_seconds, idle_seconds, status)
      VALUES (?, ?, ?, ?, ?, 0, 0, 'Active')
    `).run(sessionId, cleanUsn, user.name, now, now);

    db.prepare(`
      INSERT INTO activity_events (id, session_id, student_usn, event_type, details, timestamp)
      VALUES (?, ?, ?, 'login', 'Student signed in with USN and password', ?)
    `).run(`evt_${Date.now()}`, sessionId, cleanUsn, now);

    checkpointDatabase();

    res.json({
      success: true,
      token,
      sessionId,
      user: {
        id: user.id,
        role: 'student',
        name: user.name,
        usn: cleanUsn,
        email: user.email,
        branch: user.branch,
        semester: user.semester,
        batch: sessionData.batch
      }
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Student sign in failed' });
  }
});



// ------------------------------------------------------------------
// WebAuthn Passkeys & Biometric Authentication Routes
// ------------------------------------------------------------------

// 1. WebAuthn Login Challenge: Validates credentials and generates biometric assertion options
apiRouter.post('/auth/webauthn/login-challenge', async (req, res) => {
  try {
    const { identifier, password, role } = req.body;

    if (!identifier || !password || !role) {
      return res.status(400).json({ error: 'USN / Faculty ID, Password, and Role are required.' });
    }

    if (role !== 'student' && role !== 'faculty') {
      return res.status(400).json({ error: 'Invalid role specified. Role must be student or faculty.' });
    }

    const cleanId = identifier.trim();
    let user: any;

    if (role === 'student') {
      user = db.prepare(`
        SELECT * FROM users 
        WHERE UPPER(usn) = ? AND role = 'student'
      `).get(cleanId.toUpperCase()) as any;
    } else {
      user = db.prepare(`
        SELECT * FROM users 
        WHERE (UPPER(faculty_id) = ? OR LOWER(email) = ?) AND (role = 'faculty' OR role = 'admin')
      `).get(cleanId.toUpperCase(), cleanId.toLowerCase()) as any;
    }

    if (!user) {
      return res.status(401).json({ error: `${role === 'faculty' ? 'Faculty' : 'Student'} account not found with this ${role === 'faculty' ? 'Faculty ID / Email' : 'USN'}.` });
    }

    if (user.status !== 'active') {
      return res.status(403).json({
        error: user.status === 'pending_approval' 
          ? 'Faculty account registration is awaiting administrative approval.' 
          : 'User account is inactive or disabled. Please contact administration.'
      });
    }

    // Verify password
    const passwordOk = verifyPassword(password, user.password_hash, user.salt);
    if (!passwordOk) {
      return res.status(401).json({ error: 'Invalid password. Please check your credentials.' });
    }

    // Credentials verified! Generate WebAuthn challenge
    const { rpID } = getRelyingParty(req);
    const challengeToken = crypto.randomBytes(24).toString('hex');
    const expiresAt = Date.now() + 5 * 60 * 1000; // 5 mins

    // Fetch existing registered passkeys for this user
    const existingPasskeys = db.prepare('SELECT id, transports, public_key FROM passkeys WHERE user_id = ?').all(user.id) as any[];

    let options: any;
    let mode: 'authentication' | 'registration';

    if (existingPasskeys.length > 0) {
      mode = 'authentication';
      options = await generateAuthenticationOptions({
        rpID,
        allowCredentials: existingPasskeys.map(pk => ({
          id: pk.id,
          transports: pk.transports ? JSON.parse(pk.transports) : undefined,
        })),
        userVerification: 'required', // Windows Hello Face / Apple Face ID / Touch ID / Android biometrics
      });
    } else {
      mode = 'registration';
      options = await generateRegistrationOptions({
        rpName: 'SmartLab Security Gateway',
        rpID,
        userID: Buffer.from(user.id),
        userName: user.username || user.usn || user.faculty_id,
        userDisplayName: user.name,
        attestationType: 'none',
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          userVerification: 'required',
          residentKey: 'preferred',
        },
      });
    }

    // Store challenge in SQLite webauthn_challenges table
    db.prepare(`
      INSERT OR REPLACE INTO webauthn_challenges (id, user_id, user_identifier, role, type, challenge, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(challengeToken, user.id, cleanId, user.role, mode, options.challenge, expiresAt, new Date().toISOString());

    // Also cache in-memory for fast lookup
    faceChallenges.set(challengeToken, {
      userId: user.id,
      identifier: cleanId,
      name: user.name,
      role: user.role,
      branch: user.branch,
      semester: user.semester,
      expiresAt,
    });

    res.json({
      success: true,
      challengeToken,
      mode,
      hasPasskey: existingPasskeys.length > 0,
      options,
      user: {
        id: user.id,
        name: user.name,
        role: user.role,
        identifier: user.usn || user.faculty_id || user.username,
        email: user.email,
        branch: user.branch,
        semester: user.semester
      },
      message: existingPasskeys.length > 0 
        ? 'Credentials verified. Device requesting biometric face/passkey verification.'
        : 'Credentials verified. Please complete device biometric passkey registration.'
    });
  } catch (err: any) {
    console.error('WebAuthn challenge error:', err);
    res.status(500).json({ error: err.message || 'Failed to initiate biometric authentication challenge.' });
  }
});

// 2. WebAuthn Login Verify: Cryptographically verifies the device passkey assertion
apiRouter.post('/auth/webauthn/login-verify', async (req, res) => {
  try {
    const { challengeToken, credential } = req.body;

    if (!challengeToken || !credential) {
      return res.status(400).json({ error: 'Challenge token and credential assertion are required.' });
    }

    const challengeRecord = db.prepare('SELECT * FROM webauthn_challenges WHERE id = ?').get(challengeToken) as any;
    if (!challengeRecord || challengeRecord.expires_at < Date.now()) {
      return res.status(401).json({ error: 'Biometric challenge expired or invalid. Please sign in again.' });
    }

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(challengeRecord.user_id) as any;
    if (!user || user.status !== 'active') {
      return res.status(403).json({ error: 'User account is inactive or disabled.' });
    }

    const { rpID, origin } = getRelyingParty(req);
    const now = new Date().toISOString();

    if (challengeRecord.type === 'registration') {
      // Complete initial passkey registration
      const verification = await verifyRegistrationResponse({
        response: credential,
        expectedChallenge: challengeRecord.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: true,
      });

      if (!verification.verified || !verification.registrationInfo) {
        return res.status(401).json({ error: 'Failed to verify device biometric passkey registration.' });
      }

      const { credential: cred, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
      const pubKeyBase64 = Buffer.from(cred.publicKey).toString('base64url');

      // Save passkey in DB
      db.prepare(`
        INSERT OR REPLACE INTO passkeys (id, user_id, user_identifier, role, public_key, counter, device_type, backed_up, transports, created_at, last_used_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        cred.id,
        user.id,
        challengeRecord.user_identifier,
        user.role,
        pubKeyBase64,
        cred.counter,
        credentialDeviceType,
        credentialBackedUp ? 1 : 0,
        JSON.stringify(credential.response.transports || ['internal']),
        now,
        now
      );
    } else {
      // Verify existing passkey authentication
      const passkey = db.prepare('SELECT * FROM passkeys WHERE id = ? AND user_id = ?').get(credential.id, user.id) as any;
      if (!passkey) {
        return res.status(401).json({ error: 'Unrecognized passkey. Please use the device registered for this account.' });
      }

      const verification = await verifyAuthenticationResponse({
        response: credential,
        expectedChallenge: challengeRecord.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        credential: {
          id: passkey.id,
          publicKey: Buffer.from(passkey.public_key, 'base64url'),
          counter: passkey.counter,
          transports: passkey.transports ? JSON.parse(passkey.transports) : undefined,
        },
        requireUserVerification: true,
      });

      if (!verification.verified) {
        return res.status(401).json({ error: 'Biometric verification failed. Please try again.' });
      }

      // Update counter and last_used_at
      db.prepare('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?').run(
        verification.authenticationInfo.newCounter,
        now,
        passkey.id
      );
    }

    // Invalidate used challenge
    db.prepare('DELETE FROM webauthn_challenges WHERE id = ?').run(challengeToken);
    faceChallenges.delete(challengeToken);

    // Issue secure session token & HTTP-only cookie
    const { token, sessionData } = issueSession(res, user);

    // Record login in activity_sessions if student
    let sessionId: string | undefined;
    if (user.role === 'student') {
      sessionId = `sess_${user.usn}_${Date.now()}`;
      db.prepare(`
        INSERT INTO activity_sessions (id, student_usn, student_name, login_time, last_heartbeat, active_seconds, idle_seconds, status)
        VALUES (?, ?, ?, ?, ?, 0, 0, 'Active')
      `).run(sessionId, user.usn, user.name, now, now);

      db.prepare(`
        INSERT INTO activity_events (id, session_id, student_usn, event_type, details, timestamp)
        VALUES (?, ?, ?, 'login', 'WebAuthn platform biometric authentication verified successfully', ?)
      `).run(`evt_${Date.now()}`, sessionId, user.usn, now);
    }

    res.json({
      success: true,
      token,
      sessionId,
      user: {
        id: user.id,
        role: user.role,
        name: user.name,
        usn: user.usn,
        facultyId: user.faculty_id,
        email: user.email,
        branch: user.branch,
        semester: user.semester,
      },
      message: 'Device biometric authentication verified successfully.'
    });
  } catch (err: any) {
    console.error('WebAuthn verification error:', err);
    res.status(401).json({ error: err.message || 'Biometric verification failed' });
  }
});

// 3. Register Passkey Options (for authenticated user adding/updating passkey)
apiRouter.post('/auth/webauthn/register-options', authenticateToken, async (req, res) => {
  try {
    const session = (req as any).user as SessionData;
    const { password } = req.body;

    if (!password) {
      return res.status(400).json({ error: 'Current password verification is required before registering a passkey.' });
    }

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(session.userId) as any;
    if (!user || !verifyPassword(password, user.password_hash, user.salt)) {
      return res.status(401).json({ error: 'Incorrect password. Passkey registration aborted.' });
    }

    const { rpID } = getRelyingParty(req);
    const challengeToken = crypto.randomBytes(24).toString('hex');
    const expiresAt = Date.now() + 5 * 60 * 1000;

    const options = await generateRegistrationOptions({
      rpName: 'SmartLab Security Gateway',
      rpID,
      userID: Buffer.from(user.id),
      userName: user.username || user.usn || user.faculty_id,
      userDisplayName: user.name,
      attestationType: 'none',
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'required',
        residentKey: 'preferred',
      },
    });

    db.prepare(`
      INSERT OR REPLACE INTO webauthn_challenges (id, user_id, user_identifier, role, type, challenge, expires_at, created_at)
      VALUES (?, ?, ?, ?, 'registration', ?, ?, ?)
    `).run(challengeToken, user.id, user.usn || user.faculty_id || user.username, user.role, options.challenge, expiresAt, new Date().toISOString());

    res.json({ success: true, challengeToken, options });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to generate passkey registration options' });
  }
});

// 4. Register Passkey Verify (for authenticated user)
apiRouter.post('/auth/webauthn/register-verify', authenticateToken, async (req, res) => {
  try {
    const session = (req as any).user as SessionData;
    const { challengeToken, credential } = req.body;

    if (!challengeToken || !credential) {
      return res.status(400).json({ error: 'Challenge token and credential are required.' });
    }

    const challengeRecord = db.prepare('SELECT * FROM webauthn_challenges WHERE id = ? AND user_id = ?').get(challengeToken, session.userId) as any;
    if (!challengeRecord || challengeRecord.expires_at < Date.now()) {
      return res.status(401).json({ error: 'Passkey registration challenge expired or invalid.' });
    }

    const { rpID, origin } = getRelyingParty(req);
    const verification = await verifyRegistrationResponse({
      response: credential,
      expectedChallenge: challengeRecord.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
    });

    if (!verification.verified || !verification.registrationInfo) {
      return res.status(401).json({ error: 'Failed to verify passkey registration response.' });
    }

    const { credential: cred, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
    const pubKeyBase64 = Buffer.from(cred.publicKey).toString('base64url');
    const now = new Date().toISOString();

    db.prepare(`
      INSERT OR REPLACE INTO passkeys (id, user_id, user_identifier, role, public_key, counter, device_type, backed_up, transports, created_at, last_used_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      cred.id,
      session.userId,
      session.usn || session.facultyId || session.name,
      session.role,
      pubKeyBase64,
      cred.counter,
      credentialDeviceType,
      credentialBackedUp ? 1 : 0,
      JSON.stringify(credential.response.transports || ['internal']),
      now,
      now
    );

    db.prepare('DELETE FROM webauthn_challenges WHERE id = ?').run(challengeToken);

    res.json({
      success: true,
      message: 'New biometric passkey registered successfully and linked to your account.'
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Passkey registration failed' });
  }
});

// 5. Device Without Biometric Support Fallback (Requirement 5 & Test scenario 12)
apiRouter.post('/auth/recovery/request-code', (req, res) => {
  try {
    const { challengeToken } = req.body;
    if (!challengeToken) {
      return res.status(400).json({ error: 'Challenge token is required.' });
    }

    const challengeRecord = db.prepare('SELECT * FROM webauthn_challenges WHERE id = ?').get(challengeToken) as any;
    if (!challengeRecord || challengeRecord.expires_at < Date.now()) {
      return res.status(401).json({ error: 'Authentication challenge expired. Please enter your credentials again.' });
    }

    const user = db.prepare('SELECT id, name, email, role, status FROM users WHERE id = ?').get(challengeRecord.user_id) as any;
    if (!user || user.status !== 'active') {
      return res.status(403).json({ error: 'User account is inactive or not found.' });
    }

    // Generate secure 6-digit recovery code
    const recoveryCode = (Math.floor(100000 + crypto.randomInt(900000))).toString();
    const expiresAt = Date.now() + 10 * 60 * 1000; // 10 minutes

    db.prepare(`
      INSERT INTO recovery_codes (id, user_id, user_identifier, code, purpose, expires_at, used, created_at)
      VALUES (?, ?, ?, ?, 'login_fallback', ?, 0, ?)
    `).run(`rec_${Date.now()}`, user.id, challengeRecord.user_identifier, recoveryCode, expiresAt, new Date().toISOString());

    console.log(`[SmartLab 2FA Fallback] Generated 2FA Device Verification Code for ${user.name} (${user.email}): ${recoveryCode}`);

    // Masked email for display
    const parts = user.email.split('@');
    const maskedEmail = parts[0].slice(0, 2) + '***@' + parts[1];

    res.json({
      success: true,
      message: `2FA Device Recovery Code generated for ${user.name}.`,
      recoveryCode, // Provided for academic lab environment and verification
      maskedEmail,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to request recovery code.' });
  }
});

apiRouter.post('/auth/recovery/verify-code', (req, res) => {
  try {
    const { challengeToken, code } = req.body;
    if (!challengeToken || !code) {
      return res.status(400).json({ error: 'Challenge token and 6-digit recovery code are required.' });
    }

    const challengeRecord = db.prepare('SELECT * FROM webauthn_challenges WHERE id = ?').get(challengeToken) as any;
    if (!challengeRecord || challengeRecord.expires_at < Date.now()) {
      return res.status(401).json({ error: 'Authentication challenge expired. Please start over.' });
    }

    const cleanCode = code.toString().trim();
    const recRow = db.prepare(`
      SELECT * FROM recovery_codes 
      WHERE user_id = ? AND code = ? AND purpose = 'login_fallback' AND used = 0 AND expires_at > ?
      ORDER BY expires_at DESC LIMIT 1
    `).get(challengeRecord.user_id, cleanCode, Date.now()) as any;

    if (!recRow) {
      return res.status(401).json({ error: 'Invalid or expired 2FA recovery code.' });
    }

    // Mark code used
    db.prepare('UPDATE recovery_codes SET used = 1 WHERE id = ?').run(recRow.id);
    db.prepare('DELETE FROM webauthn_challenges WHERE id = ?').run(challengeToken);
    faceChallenges.delete(challengeToken);

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(challengeRecord.user_id) as any;
    const { token, sessionData } = issueSession(res, user);
    const now = new Date().toISOString();

    let sessionId: string | undefined;
    if (user.role === 'student') {
      sessionId = `sess_${user.usn}_${Date.now()}`;
      db.prepare(`
        INSERT INTO activity_sessions (id, student_usn, student_name, login_time, last_heartbeat, active_seconds, idle_seconds, status)
        VALUES (?, ?, ?, ?, ?, 0, 0, 'Active')
      `).run(sessionId, user.usn, user.name, now, now);

      db.prepare(`
        INSERT INTO activity_events (id, session_id, student_usn, event_type, details, timestamp)
        VALUES (?, ?, ?, 'login', '2FA verified device recovery authentication', ?)
      `).run(`evt_${Date.now()}`, sessionId, user.usn, now);
    }

    res.json({
      success: true,
      token,
      sessionId,
      user: {
        id: user.id,
        role: user.role,
        name: user.name,
        usn: user.usn,
        facultyId: user.faculty_id,
        email: user.email,
        branch: user.branch,
        semester: user.semester,
      },
      message: '2FA device fallback verified successfully.'
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Recovery verification failed.' });
  }
});

// 6. Password Recovery / Forgot Password (Requirement 5 & 7 & Test scenario 10)
apiRouter.post('/auth/password-recovery/request', (req, res) => {
  try {
    const { identifier, email, role } = req.body;
    if (!identifier || !email || !role) {
      return res.status(400).json({ error: 'USN / Faculty ID, registered email, and role are required.' });
    }

    const cleanId = identifier.trim();
    const cleanEmail = email.trim().toLowerCase();

    let user: any;
    if (role === 'student') {
      user = db.prepare(`
        SELECT * FROM users 
        WHERE UPPER(usn) = ? AND LOWER(email) = ? AND role = 'student'
      `).get(cleanId.toUpperCase(), cleanEmail) as any;
    } else {
      user = db.prepare(`
        SELECT * FROM users 
        WHERE (UPPER(faculty_id) = ? OR LOWER(email) = ?) AND LOWER(email) = ? AND (role = 'faculty' OR role = 'admin')
      `).get(cleanId.toUpperCase(), cleanId.toLowerCase(), cleanEmail) as any;
    }

    if (!user) {
      return res.status(404).json({ error: 'No matching user found with the provided identifier and email.' });
    }

    const pin = (Math.floor(100000 + crypto.randomInt(900000))).toString();
    const expiresAt = Date.now() + 15 * 60 * 1000; // 15 mins

    db.prepare(`
      INSERT INTO recovery_codes (id, user_id, user_identifier, code, purpose, expires_at, used, created_at)
      VALUES (?, ?, ?, ?, 'password_reset', ?, 0, ?)
    `).run(`pwd_${Date.now()}`, user.id, cleanId, pin, expiresAt, new Date().toISOString());

    console.log(`[SmartLab Password Reset] Verification PIN for ${user.name} (${user.email}): ${pin}`);

    res.json({
      success: true,
      message: `Password reset PIN generated for ${user.email}.`,
      recoveryPin: pin,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Password recovery request failed.' });
  }
});

apiRouter.post('/auth/password-recovery/reset', (req, res) => {
  try {
    const { identifier, email, recoveryPin, newPassword, confirmPassword } = req.body;
    if (!identifier || !email || !recoveryPin || !newPassword) {
      return res.status(400).json({ error: 'All fields are required.' });
    }

    if (newPassword !== confirmPassword) {
      return res.status(400).json({ error: 'New passwords do not match.' });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
    }

    const cleanId = identifier.trim();
    const cleanEmail = email.trim().toLowerCase();
    const cleanPin = recoveryPin.toString().trim();

    const user = db.prepare(`
      SELECT * FROM users 
      WHERE (UPPER(usn) = ? OR UPPER(faculty_id) = ? OR LOWER(email) = ?) AND LOWER(email) = ?
    `).get(cleanId.toUpperCase(), cleanId.toUpperCase(), cleanId.toLowerCase(), cleanEmail) as any;

    if (!user) {
      return res.status(404).json({ error: 'User account not found.' });
    }

    const recRow = db.prepare(`
      SELECT * FROM recovery_codes 
      WHERE user_id = ? AND code = ? AND purpose = 'password_reset' AND used = 0 AND expires_at > ?
      ORDER BY expires_at DESC LIMIT 1
    `).get(user.id, cleanPin, Date.now()) as any;

    if (!recRow) {
      return res.status(401).json({ error: 'Invalid or expired password reset PIN.' });
    }

    // Mark PIN used
    db.prepare('UPDATE recovery_codes SET used = 1 WHERE id = ?').run(recRow.id);

    // Hash new password
    const { hash, salt } = hashPassword(newPassword);
    db.prepare('UPDATE users SET password_hash = ?, salt = ? WHERE id = ?').run(hash, salt, user.id);

    // Invalidate all existing sessions for this user (security hygiene)
    try {
      db.prepare('UPDATE user_sessions SET is_valid = 0 WHERE user_id = ?').run(user.id);
      for (const [token, sess] of activeSessions.entries()) {
        if (sess.userId === user.id) {
          activeSessions.delete(token);
        }
      }
    } catch (e) {}

    checkpointDatabase();

    res.json({
      success: true,
      message: 'Password reset successfully. All previous sessions revoked. Please sign in with your new password.'
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Password reset failed.' });
  }
});

// 7. Passkey Management (Requirement 4)
apiRouter.get('/auth/passkeys', authenticateToken, (req, res) => {
  const session = (req as any).user as SessionData;
  const passkeys = db.prepare('SELECT id, device_type, backed_up, created_at, last_used_at FROM passkeys WHERE user_id = ?').all(session.userId) as any[];
  res.json({ passkeys });
});

apiRouter.post('/auth/passkeys/remove', authenticateToken, (req, res) => {
  try {
    const session = (req as any).user as SessionData;
    const { passkeyId, password } = req.body;

    if (!passkeyId || !password) {
      return res.status(400).json({ error: 'Passkey ID and current password are required.' });
    }

    const user = db.prepare('SELECT password_hash, salt FROM users WHERE id = ?').get(session.userId) as any;
    if (!user || !verifyPassword(password, user.password_hash, user.salt)) {
      return res.status(401).json({ error: 'Incorrect password. Password verification is required to remove a passkey.' });
    }

    db.prepare('DELETE FROM passkeys WHERE id = ? AND user_id = ?').run(passkeyId, session.userId);
    res.json({ success: true, message: 'Passkey removed successfully.' });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to remove passkey.' });
  }
});

// ------------------------------------------------------------------
// Faculty Registration & Login (Faculty ID / Email + Password)
// ------------------------------------------------------------------
apiRouter.post('/auth/faculty-register', (req, res) => {
  let inTransaction = false;
  try {
    const { fullName, facultyId, email, department, password, confirmPassword } = req.body;

    if (!fullName || !facultyId || !email || !department || !password) {
      return res.status(400).json({ error: 'Faculty Name, Faculty ID, Email, Department, and Password are required.' });
    }

    if (confirmPassword !== undefined && password !== confirmPassword) {
      return res.status(400).json({ error: 'Passwords do not match.' });
    }

    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
    }

    const cleanFacId = facultyId.trim().toUpperCase();
    const cleanEmail = email.trim().toLowerCase();
    const cleanName = fullName.trim();

    // Check uniqueness across Faculty ID and email (case-insensitive)
    const existing = db.prepare(`
      SELECT id, faculty_id, email
      FROM users
      WHERE UPPER(faculty_id) = ? OR LOWER(email) = ?
    `).get(cleanFacId, cleanEmail) as any;

    if (existing) {
      return res.status(409).json({ error: 'Account already registered. Please sign in.' });
    }

    // Derive internal username column value safely for existing SQLite UNIQUE NOT NULL schema
    let internalUsername = cleanFacId.toLowerCase();
    const usernameCollision = db.prepare('SELECT id FROM users WHERE LOWER(username) = ?').get(internalUsername);
    if (usernameCollision) {
      internalUsername = cleanEmail;
    }

    const { hash, salt } = hashPassword(password);
    const userId = `fac_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const now = new Date().toISOString();

    db.exec('BEGIN IMMEDIATE');
    inTransaction = true;

    db.prepare(`
      INSERT INTO users (id, role, name, username, password_hash, salt, email, branch, faculty_id, status, created_at)
      VALUES (?, 'faculty', ?, ?, ?, ?, ?, ?, ?, 'active', ?)
    `).run(userId, cleanName, internalUsername, hash, salt, cleanEmail, department, cleanFacId, now);

    db.exec('COMMIT');
    inTransaction = false;
    checkpointDatabase();

    res.json({
      success: true,
      status: 'active',
      facultyId: cleanFacId,
      email: cleanEmail,
      message: 'Faculty account registered successfully. Please sign in with your Faculty ID or Email.'
    });
  } catch (err: any) {
    if (inTransaction) {
      try { db.exec('ROLLBACK'); } catch {}
    }
    if (err?.message && err.message.includes('UNIQUE constraint failed')) {
      return res.status(409).json({ error: 'Account already registered. Please sign in.' });
    }
    res.status(500).json({ error: err.message || 'Faculty registration failed' });
  }
});

// Faculty Login (authenticates using Faculty ID or Email + Password)
apiRouter.post('/auth/faculty-login', (req, res) => {
  try {
    const rawIdentifier = req.body.identifier || req.body.facultyId || req.body.email || req.body.username;
    const password = req.body.password;

    if (!rawIdentifier || !rawIdentifier.trim() || !password) {
      return res.status(400).json({ error: 'Faculty ID or Email and Password are required.' });
    }

    const cleanIdentifier = rawIdentifier.trim();
    const user = db.prepare(`
      SELECT * FROM users 
      WHERE (UPPER(faculty_id) = ? OR LOWER(email) = ?) 
      AND (role = 'faculty' OR role = 'admin')
    `).get(cleanIdentifier.toUpperCase(), cleanIdentifier.toLowerCase()) as any;

    if (!user) {
      return res.status(401).json({ error: 'Faculty account not found.' });
    }

    if (user.status === 'pending_approval') {
      return res.status(403).json({
        error: 'Faculty registration awaiting administrator approval. Please contact administration.'
      });
    }

    if (user.status !== 'active') {
      return res.status(403).json({
        error: 'Faculty account is disabled or rejected by administration.'
      });
    }

    const passwordOk = verifyPassword(password, user.password_hash, user.salt);
    if (!passwordOk) {
      return res.status(401).json({ error: 'Invalid password.' });
    }

    const { token } = issueSession(res, user);

    res.json({
      success: true,
      token,
      user: {
        id: user.id,
        role: user.role,
        name: user.name,
        facultyId: user.faculty_id,
        email: user.email,
        branch: user.branch
      }
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Faculty login failed' });
  }
});

// Current User Profile: Verifies against SQLite database
apiRouter.get('/auth/me', authenticateToken, (req, res) => {
  const session = (req as any).user as SessionData;
  const user = db.prepare('SELECT id, role, name, username, email, branch, semester, batch, usn, faculty_id, status FROM users WHERE id = ?').get(session.userId) as any;
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }
  res.json({
    user: {
      ...user,
      batch: user.role === 'student' ? resolveStudentBatch(user.usn, user.batch) : user.batch,
      facultyId: user.faculty_id,
    }
  });
});

// Non-throwing session check (supports cookie or Bearer token restore across restarts)
apiRouter.get('/auth/session', (req, res) => {
  const authHeader = req.headers.authorization;
  const bearerToken = authHeader && authHeader.split(' ')[1];
  const cookieToken = req.cookies && req.cookies['smartlab_session'];
  const token = bearerToken || cookieToken;
  if (!token) {
    return res.json({ authenticated: false, user: null });
  }

  try {
    const dbSession = db.prepare('SELECT * FROM user_sessions WHERE token = ? AND is_valid = 1').get(token) as any;
    if (!dbSession || dbSession.expires_at <= Date.now()) {
      return res.json({ authenticated: false, user: null });
    }
    const user = db.prepare('SELECT id, role, name, username, email, branch, semester, batch, usn, faculty_id, status FROM users WHERE id = ?').get(dbSession.user_id) as any;
    if (!user || user.status !== 'active') {
      return res.json({ authenticated: false, user: null });
    }
    return res.json({
      authenticated: true,
      token,
      user: {
        ...user,
        batch: user.role === 'student' ? resolveStudentBatch(user.usn, user.batch) : user.batch,
        facultyId: user.faculty_id,
      }
    });
  } catch {
    return res.status(500).json({ error: 'Failed to verify persisted session' });
  }
});

// Logout: Invalidation of sessions in database & cookie clearing (Requirement 6 & Test scenario 11)
apiRouter.post('/auth/logout', authenticateToken, (req, res) => {
  const token = (req as any).token;
  const user = (req as any).user as SessionData;

  if (token) {
    revokeSession(token);
  }

  res.clearCookie('smartlab_session');

  if (user && user.usn) {
    const now = new Date().toISOString();
    try {
      db.prepare(`
        UPDATE activity_sessions 
        SET logout_time = ?, status = 'Logged Out' 
        WHERE student_usn = ? AND logout_time IS NULL
      `).run(now, user.usn);

      db.prepare(`
        INSERT INTO activity_events (id, student_usn, event_type, details, timestamp)
        VALUES (?, ?, 'logout', 'User logged out - session invalidated', ?)
      `).run(`evt_${Date.now()}`, user.usn, now);
    } catch (e) {}
  }

  checkpointDatabase();
  res.json({ success: true, message: 'Logged out successfully. Session invalidated.' });
});

// Faculty Approval Management (for Admin / HOD)
apiRouter.get('/auth/pending-faculty', authenticateToken, requireFaculty, (req, res) => {
  const pending = db.prepare(`
    SELECT id, name, username, email, branch, faculty_id, status, created_at 
    FROM users 
    WHERE role = 'faculty' AND status = 'pending_approval'
    ORDER BY created_at DESC
  `).all();
  res.json({ pending });
});

apiRouter.post('/auth/approve-faculty', authenticateToken, requireFaculty, (req, res) => {
  const { facultyId, action } = req.body; // action: 'approve' | 'reject'
  if (!facultyId || !action) {
    return res.status(400).json({ error: 'facultyId and action (approve/reject) required' });
  }

  const newStatus = action === 'approve' ? 'active' : 'rejected';
  db.prepare('UPDATE users SET status = ? WHERE faculty_id = ? AND role = ?').run(newStatus, facultyId, 'faculty');

  res.json({
    success: true,
    message: `Faculty account ${newStatus === 'active' ? 'Approved' : 'Rejected'} successfully.`
  });
});

// Authorized Face Re-Enrollment (Faculty / Admin utility)
apiRouter.post('/auth/re-enroll-face', authenticateToken, requireFaculty, (req, res) => {
  const { usn, faceVector, qualityScore = 95 } = req.body;
  if (!usn || !faceVector || faceVector.length !== 128) {
    return res.status(400).json({ error: 'Valid USN and 128-D face embedding vector are required' });
  }

  const cleanUsn = usn.trim().toUpperCase();
  const student = db.prepare('SELECT id, name FROM users WHERE usn = ?').get(cleanUsn);
  if (!student) {
    return res.status(404).json({ error: 'Student not found' });
  }

  const now = new Date().toISOString();
  db.prepare(`
    INSERT OR REPLACE INTO face_templates (id, usn, template_data, quality_score, registered_at, last_verified_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(`face_${cleanUsn}`, cleanUsn, JSON.stringify(faceVector), Number(qualityScore), now, now);

  res.json({ success: true, message: `Face biometric re-enrolled successfully for USN ${cleanUsn}.` });
});

// ==========================================
// 2. ASSIGNMENTS ROUTES
// ==========================================

// Get Assignments (Filtered by role)
apiRouter.get('/assignments', authenticateToken, (req, res) => {
  try {
    const user = (req as any).user as SessionData;

    if (user.role === 'student') {
      // Return only lab programs allocated to this student!
      const rows = db.prepare(`
        SELECT a.*, 
          COALESCE(s.status, 'Pending') as submission_status,
          s.marks_obtained,
          s.feedback,
          s.submitted_at,
          COALESCE(s.compilation_count, 0) as student_compilation_count
        FROM assignments a
        JOIN assignment_allocations alloc ON a.id = alloc.assignment_id
        LEFT JOIN submissions s ON a.id = s.assignment_id AND s.student_usn = ?
        WHERE alloc.student_usn = ? AND a.status = 'published'
        ORDER BY a.lab_number ASC, a.created_at DESC
      `).all(user.usn || '', user.usn || '') as any[];

      const reqTz = getReqTimezoneOffset(req);
      const workspaceLockInfo = evaluateStudentLabLock(user.usn, null, Date.now(), reqTz);

      const assignments = rows.map(r => {
        const lockInfo = evaluateStudentLabLock(user.usn, r, Date.now(), reqTz);
        return {
          ...r,
          is_locked: Boolean(r.is_locked),
          is_student_lab_locked: lockInfo.isLocked,
          lock_source: lockInfo.lockSource,
          attendance_status: lockInfo.attendanceStatus,
          lock_reason: lockInfo.reason,
          scheduled_locks: lockInfo.scheduledLocks,
          permitted_languages: JSON.parse(r.permitted_languages || '["Java"]'),
          is_work_time_active: !lockInfo.isLocked,
          work_time_reason: lockInfo.isLocked ? 'teacher_locked' : 'open',
          work_time_message: lockInfo.isLocked
            ? (lockInfo.reason || 'Lab access is locked by your faculty for this scheduled session.')
            : 'Lab access is open.'
        };
      });

      return res.json({
        assignments,
        workspaceLock: {
          isLocked: workspaceLockInfo.isLocked,
          lockSource: workspaceLockInfo.lockSource,
          attendanceStatus: workspaceLockInfo.attendanceStatus,
          reason: workspaceLockInfo.reason,
          scheduledLocks: workspaceLockInfo.scheduledLocks
        }
      });
    }

    // Faculty: Return assignments created by faculty or for department
    const assignments = db.prepare(`
      SELECT a.*,
        (SELECT COUNT(*) FROM assignment_allocations WHERE assignment_id = a.id) as allocated_count,
        (SELECT COUNT(*) FROM submissions WHERE assignment_id = a.id) as submitted_count,
        (SELECT COUNT(*) FROM submissions WHERE assignment_id = a.id AND status = 'Evaluated') as evaluated_count
      FROM assignments a
      ORDER BY a.created_at DESC
    `).all().map((r: any) => ({
      ...r,
      is_locked: Boolean(r.is_locked),
      permitted_languages: JSON.parse(r.permitted_languages || '["Java"]')
    }));

    res.json({ assignments });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Get Single Assignment Details
apiRouter.get('/assignments/:id', authenticateToken, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const { id } = req.params;

    const assignment = db.prepare('SELECT * FROM assignments WHERE id = ?').get(id) as any;
    if (!assignment) {
      return res.status(404).json({ error: 'Assignment not found' });
    }

    assignment.permitted_languages = JSON.parse(assignment.permitted_languages || '["Java"]');
    assignment.is_locked = Boolean(assignment.is_locked);

    if (user.role === 'student') {
      // Check allocation
      const isAllocated = db.prepare('SELECT id FROM assignment_allocations WHERE assignment_id = ? AND student_usn = ?').get(id, user.usn || '');
      if (!isAllocated) {
        return res.status(403).json({ error: 'This assignment is not assigned to you.' });
      }

      // Get student's submission if any
      const submission = db.prepare('SELECT * FROM submissions WHERE assignment_id = ? AND student_usn = ?').get(id, user.usn || '');
      const reqTz = getReqTimezoneOffset(req);
      const lockInfo = evaluateStudentLabLock(user.usn, assignment, Date.now(), reqTz);
      assignment.is_student_lab_locked = lockInfo.isLocked;
      assignment.lock_source = lockInfo.lockSource;
      assignment.attendance_status = lockInfo.attendanceStatus;
      assignment.lock_reason = lockInfo.reason;
      assignment.scheduled_locks = lockInfo.scheduledLocks;
      assignment.is_work_time_active = !lockInfo.isLocked;
      assignment.work_time_reason = lockInfo.isLocked ? 'teacher_locked' : 'open';
      assignment.work_time_message = lockInfo.isLocked
        ? (lockInfo.reason || 'Lab access is locked by your faculty for this scheduled session.')
        : 'Lab access is open.';

      return res.json({ assignment, submission });
    }

    // Faculty: include list of allocated students and submissions
    const allocations = db.prepare(`
      SELECT alloc.student_usn, u.name, u.branch, u.semester, s.status as submission_status, s.marks_obtained, s.submitted_at, s.compilation_count
      FROM assignment_allocations alloc
      JOIN users u ON alloc.student_usn = u.usn
      LEFT JOIN submissions s ON alloc.assignment_id = s.assignment_id AND alloc.student_usn = s.student_usn
      WHERE alloc.assignment_id = ?
      ORDER BY u.usn ASC
    `).all(id);

    res.json({ assignment, allocations });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

function normalizeTime24(value: unknown, fallback: string): string | null {
  const str = String(value ?? '').trim();
  if (!str) return fallback;
  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(str)) return str;
  if (str === '24:00') return '23:59';
  return null;
}

function getBatchFilteredActiveUsns(branch: string, semester: number, batchFilter: string): string[] {
  const branchStudents = db.prepare(
    "SELECT usn, batch FROM users WHERE role = 'student' AND branch = ? AND semester = ? AND status = 'active'"
  ).all(branch, Number(semester)) as Array<{ usn: string; batch?: string | null }>;

  const cleanBatch = String(batchFilter || 'all').trim();
  if (!cleanBatch || cleanBatch.toLowerCase() === 'all') {
    return branchStudents.map((s) => s.usn);
  }
  const target = cleanBatch.toUpperCase();
  return branchStudents
    .filter((s) => {
      const explicitBatch = resolveStudentBatch(s.usn, s.batch).toUpperCase();
      const yearBatch = deriveYearBatchFromUsn(s.usn)?.toUpperCase();
      return explicitBatch === target || yearBatch === target;
    })
    .map((s) => s.usn);
}

function recordAbsenceMakeupEntries(params: {
  targetUsns: string[];
  itemType: 'lab' | 'quiz';
  itemId: string;
  itemTitle: string;
  subjectName: string;
  absenceDate?: string | null;
  facultyId: string;
  facultyName: string;
  note?: string | null;
}) {
  const cleanUsns = Array.from(
    new Set((params.targetUsns || []).map((u) => String(u || '').trim().toUpperCase()).filter(Boolean))
  );
  if (cleanUsns.length === 0) return;
  const now = new Date().toISOString();
  const upsertStmt = db.prepare(`
    INSERT INTO absence_makeup_allocations (
      id, student_usn, absence_request_id, attendance_id, item_type, item_id,
      absence_date, subject_name, faculty_id, faculty_name, note, created_at
    ) VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(student_usn, item_type, item_id) DO UPDATE SET
      absence_date = COALESCE(excluded.absence_date, absence_makeup_allocations.absence_date),
      subject_name = COALESCE(excluded.subject_name, absence_makeup_allocations.subject_name),
      faculty_id = excluded.faculty_id,
      faculty_name = excluded.faculty_name,
      note = COALESCE(excluded.note, absence_makeup_allocations.note)
  `);

  for (const usn of cleanUsns) {
    const allocId = `amk_${crypto.randomUUID().slice(0, 12)}`;
    upsertStmt.run(
      allocId,
      usn,
      params.itemType,
      params.itemId,
      params.absenceDate || now.split('T')[0],
      params.subjectName || null,
      params.facultyId,
      params.facultyName,
      params.note || null,
      now
    );

    const stUser = db
      .prepare("SELECT id, name FROM users WHERE UPPER(usn) = ? AND role = 'student' LIMIT 1")
      .get(usn) as { id: string; name: string } | undefined;
    if (stUser) {
      const notifId = crypto.randomUUID();
      const label = params.itemType === 'lab' ? 'Lab Program' : 'Quiz';
      const title = `Absence Makeup ${label} Assigned`;
      const message = `${params.facultyName} assigned ${label} "${params.itemTitle}" for your absence${params.absenceDate ? ` (${params.absenceDate})` : ''}.${params.note ? ` Note: ${params.note}` : ''}`;
      db.prepare(`
        INSERT INTO notifications (id, recipient_id, recipient_role, request_id, title, message, is_read, created_at)
        VALUES (?, ?, 'Student', ?, ?, ?, 0, ?)
      `).run(notifId, stUser.id, allocId, title, message, now);
      const savedNotif = db.prepare('SELECT * FROM notifications WHERE id = ?').get(notifId);
      pushNotificationToUser(stUser.id, {
        type: 'notification:new',
        notification: savedNotif,
        unreadCount: getUnreadCountForUser(stUser.id)
      });
      pushRealtimeEvent([stUser.id], {
        type: 'absence:work_assigned',
        itemType: params.itemType,
        itemId: params.itemId
      });
      pushRealtimeEvent([stUser.id], {
        type: 'lab:access_updated',
        assignmentId: params.itemType === 'lab' ? params.itemId : undefined
      });
    }
  }
}

// Create Lab Program (Faculty only)
apiRouter.post('/assignments', authenticateToken, requireFaculty, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const {
      title,
      subject,
      labNumber,
      problemStatement,
      instructions,
      permittedLanguages,
      maxMarks,
      assignedDate,
      dueDate,
      branch,
      semester,
      batch = 'all',
      slotStartTime = '00:00',
      slotEndTime = '23:59',
      slotTimezoneOffset = 0,
      executionWeight,
      vivaWeight,
      journalWeight,
      sampleInput = '',
      expectedOutput = '',
      allocationType, // 'all' | 'batch' | 'specific'
      selectedStudents = [], // Array of USNs
      status = 'published',
      forAbsence = false,
      absenceDate = '',
      absenceNote = ''
    } = req.body;

    if (!title || !subject || !labNumber || !problemStatement || !permittedLanguages || !maxMarks || !branch || !semester) {
      return res.status(400).json({ error: 'All required assignment fields must be filled.' });
    }

    const dist = normalizeDistributionWeights(executionWeight, vivaWeight, journalWeight);
    if (!dist.valid) {
      return res.status(400).json({ error: dist.error });
    }

    const normSlotStart = normalizeTime24(slotStartTime, '00:00');
    const normSlotEnd = normalizeTime24(slotEndTime, '23:59');
    if (!normSlotStart || !normSlotEnd) {
      return res.status(400).json({ error: 'Time slot must be in 24-hour HH:mm format (00:00 to 23:59).' });
    }

    const cleanBatch = String(batch || 'all').trim() || 'all';
    let normalizedBatch = cleanBatch.toLowerCase() === 'all' ? 'all' : cleanBatch.toUpperCase();
    if (allocationType === 'all' || allocationType === 'specific') {
      if (allocationType === 'all') normalizedBatch = 'all';
    } else if (allocationType === 'batch') {
      if (!normalizedBatch || normalizedBatch === 'all') {
        return res.status(400).json({ error: 'Please select a specific batch (A, B, or C).' });
      }
    }

    const assignId = `assign_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const now = new Date().toISOString();

    db.prepare(`
      INSERT INTO assignments (
        id, faculty_id, faculty_name, title, subject, lab_number, problem_statement,
        instructions, permitted_languages, max_marks, execution_weight, viva_weight, journal_weight,
        sample_input, expected_output,
        assigned_date, due_date,
        branch, semester, batch, slot_start_time, slot_end_time, slot_timezone_offset,
        allocation_type, status, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      assignId,
      user.facultyId || user.userId,
      user.name,
      title.trim(),
      subject.trim(),
      Number(labNumber),
      problemStatement.trim(),
      instructions?.trim() || '',
      JSON.stringify(Array.isArray(permittedLanguages) ? permittedLanguages : [permittedLanguages]),
      Number(maxMarks),
      dist.executionWeight,
      dist.vivaWeight,
      dist.journalWeight,
      String(sampleInput || '').trim(),
      String(expectedOutput || '').trim(),
      assignedDate || now.split('T')[0],
      dueDate || now.split('T')[0],
      branch,
      Number(semester),
      normalizedBatch,
      normSlotStart,
      normSlotEnd,
      Number(slotTimezoneOffset || 0),
      allocationType,
      status,
      now
    );

    // Allocate students
    let targetUsns: string[] = [];
    if (allocationType === 'all' || allocationType === 'batch') {
      const effectiveBatch = allocationType === 'all' ? 'all' : normalizedBatch;
      targetUsns = getBatchFilteredActiveUsns(branch, Number(semester), effectiveBatch);
    } else {
      targetUsns = selectedStudents;
    }

    for (const usn of targetUsns) {
      db.prepare('INSERT OR IGNORE INTO assignment_allocations (id, assignment_id, student_usn) VALUES (?, ?, ?)')
        .run(`alloc_${assignId}_${usn}`, assignId, usn);
    }

    if (Boolean(forAbsence) && status === 'published' && targetUsns.length > 0) {
      recordAbsenceMakeupEntries({
        targetUsns,
        itemType: 'lab',
        itemId: assignId,
        itemTitle: title.trim(),
        subjectName: subject.trim(),
        absenceDate: String(absenceDate || assignedDate || now.split('T')[0]).trim(),
        facultyId: user.facultyId || user.userId,
        facultyName: user.name,
        note: String(absenceNote || '').trim() || null
      });
    }

    syncPerformanceAndCounters();
    checkpointDatabase();

    res.json({
      success: true,
      assignmentId: assignId,
      allocatedCount: targetUsns.length,
      message: `Lab Program "${title}" ${status === 'published' ? 'published and assigned' : 'saved as draft'} successfully.`
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Edit Assignment
apiRouter.put('/assignments/:id', authenticateToken, requireFaculty, (req, res) => {
  try {
    const { id } = req.params;
    const {
      title,
      subject,
      labNumber,
      problemStatement,
      instructions,
      permittedLanguages,
      maxMarks,
      assignedDate,
      dueDate,
      branch,
      semester,
      batch = 'all',
      slotStartTime = '00:00',
      slotEndTime = '23:59',
      slotTimezoneOffset = 0,
      executionWeight,
      vivaWeight,
      journalWeight,
      sampleInput = '',
      expectedOutput = '',
      allocationType,
      selectedStudents = [],
      status
    } = req.body;

    const dist = normalizeDistributionWeights(executionWeight, vivaWeight, journalWeight);
    if (!dist.valid) {
      return res.status(400).json({ error: dist.error });
    }

    const normSlotStart = normalizeTime24(slotStartTime, '00:00');
    const normSlotEnd = normalizeTime24(slotEndTime, '23:59');
    if (!normSlotStart || !normSlotEnd) {
      return res.status(400).json({ error: 'Time slot must be in 24-hour HH:mm format (00:00 to 23:59).' });
    }

    const cleanBatch = String(batch || 'all').trim() || 'all';
    let normalizedBatch = cleanBatch.toLowerCase() === 'all' ? 'all' : cleanBatch.toUpperCase();
    if (allocationType === 'all') {
      normalizedBatch = 'all';
    } else if (allocationType === 'batch' && (!normalizedBatch || normalizedBatch === 'all')) {
      return res.status(400).json({ error: 'Please select a specific batch (A, B, or C).' });
    }

    db.prepare(`
      UPDATE assignments SET
        title = ?, subject = ?, lab_number = ?, problem_statement = ?, instructions = ?,
        permitted_languages = ?, max_marks = ?, execution_weight = ?, viva_weight = ?, journal_weight = ?,
        sample_input = ?, expected_output = ?,
        assigned_date = ?, due_date = ?,
        branch = ?, semester = ?, batch = ?, slot_start_time = ?, slot_end_time = ?, slot_timezone_offset = ?,
        allocation_type = ?, status = ?
      WHERE id = ?
    `).run(
      title,
      subject,
      Number(labNumber),
      problemStatement,
      instructions || '',
      JSON.stringify(Array.isArray(permittedLanguages) ? permittedLanguages : [permittedLanguages]),
      Number(maxMarks),
      dist.executionWeight,
      dist.vivaWeight,
      dist.journalWeight,
      String(sampleInput || '').trim(),
      String(expectedOutput || '').trim(),
      assignedDate,
      dueDate,
      branch,
      Number(semester),
      normalizedBatch,
      normSlotStart,
      normSlotEnd,
      Number(slotTimezoneOffset || 0),
      allocationType,
      status || 'published',
      id
    );

    // Refresh allocations if requested
    if (allocationType === 'all' || allocationType === 'batch') {
      const effectiveBatch = allocationType === 'all' ? 'all' : normalizedBatch;
      const targetUsns = getBatchFilteredActiveUsns(branch, Number(semester), effectiveBatch);
      const targetSet = new Set(targetUsns);
      const existingAllocs = db.prepare('SELECT student_usn FROM assignment_allocations WHERE assignment_id = ?').all(id) as Array<{ student_usn: string }>;
      for (const ex of existingAllocs) {
        if (!targetSet.has(ex.student_usn)) {
          const hasSub = db.prepare('SELECT id FROM submissions WHERE assignment_id = ? AND student_usn = ?').get(id, ex.student_usn);
          if (!hasSub) {
            db.prepare('DELETE FROM assignment_allocations WHERE assignment_id = ? AND student_usn = ?').run(id, ex.student_usn);
          }
        }
      }
      for (const usn of targetUsns) {
        db.prepare('INSERT OR IGNORE INTO assignment_allocations (id, assignment_id, student_usn) VALUES (?, ?, ?)').run(`alloc_${id}_${usn}`, id, usn);
      }
    } else if (selectedStudents.length > 0) {
      db.prepare('DELETE FROM assignment_allocations WHERE assignment_id = ?').run(id);
      for (const usn of selectedStudents) {
        db.prepare('INSERT INTO assignment_allocations (id, assignment_id, student_usn) VALUES (?, ?, ?)').run(`alloc_${id}_${usn}`, id, usn);
      }
    }

    syncPerformanceAndCounters();
    checkpointDatabase();

    res.json({ success: true, message: 'Assignment updated successfully.' });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Delete Assignment
apiRouter.delete('/assignments/:id', authenticateToken, requireFaculty, (req, res) => {
  try {
    const { id } = req.params;
    db.prepare('DELETE FROM assignments WHERE id = ?').run(id);
    db.prepare('DELETE FROM assignment_allocations WHERE assignment_id = ?').run(id);
    db.prepare("DELETE FROM absence_makeup_allocations WHERE item_type = 'lab' AND item_id = ?").run(id);
    checkpointDatabase();
    res.json({ success: true, message: 'Assignment deleted successfully.' });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Faculty: Lock or Unlock a scheduled lab assignment
apiRouter.patch('/assignments/:id/lock', authenticateToken, requireFaculty, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const { id } = req.params;
    const locked = Boolean(req.body?.locked);

    const assignment = db.prepare('SELECT id, title FROM assignments WHERE id = ?').get(id) as any;
    if (!assignment) {
      return res.status(404).json({ error: 'Assignment not found.' });
    }

    const now = new Date().toISOString();
    db.prepare(`
      UPDATE assignments
      SET is_locked = ?, locked_by = ?, locked_at = ?
      WHERE id = ?
    `).run(locked ? 1 : 0, locked ? (user.facultyId || user.userId) : null, locked ? now : null, id);

    const allocRows = db.prepare('SELECT student_usn FROM assignment_allocations WHERE assignment_id = ?').all(id) as Array<{ student_usn: string }>;
    const usnSet = new Set(allocRows.map((a) => String(a.student_usn || '').trim().toUpperCase()));
    if (usnSet.size > 0) {
      const students = db.prepare("SELECT id, usn FROM users WHERE role = 'student' AND status = 'active'").all() as Array<{ id: string; usn: string }>;
      const studentIds = students.filter((s) => usnSet.has(String(s.usn || '').trim().toUpperCase())).map((s) => s.id);
      pushRealtimeEvent(studentIds, {
        type: 'lab:access_updated',
        assignmentId: id,
        isLocked: locked,
      });
    }

    checkpointDatabase();

    res.json({
      success: true,
      assignmentId: id,
      isLocked: locked,
      message: locked
        ? `Lab "${assignment.title}" locked. Students can no longer access this scheduled lab.`
        : `Lab "${assignment.title}" unlocked for eligible Present students.`,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 3. CODE EXECUTION & SUBMISSION WITH AUTOMATIC PENALTY CALCULATION
// ==========================================

// Get Assignment Execution Stats (Passive read: opening assignment never deducts marks or increments count)
apiRouter.get('/assignments/:id/execution-stats', authenticateToken, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const { id } = req.params;
    const studentUsn = user.role === 'student' ? user.usn : (req.query.usn as string);

    if (!studentUsn) {
      return res.status(400).json({ error: 'Student USN is required' });
    }

    const row = db.prepare(`
      SELECT total_executions, execution_penalty, last_executed_at
      FROM assignment_execution_counters
      WHERE assignment_id = ? AND student_usn = ?
    `).get(id, studentUsn) as { total_executions: number; execution_penalty: number; last_executed_at: string } | undefined;

    const totalExecutions = row ? row.total_executions : 0;
    const executionPenalty = calculateExecutionPenalty(totalExecutions);
    const remainingFreeExecutions = Math.max(0, FREE_EXECUTION_LIMIT - totalExecutions);
    const nextPenaltyAt = totalExecutions < FREE_EXECUTION_LIMIT ? FREE_EXECUTION_LIMIT + 1 : totalExecutions + 1;

    const pasteRow = db.prepare(`
      SELECT COUNT(*) as count FROM paste_events
      WHERE assignment_id = ? AND student_usn = ?
    `).get(id, studentUsn) as { count: number } | undefined;
    const copyPasteDetected = (pasteRow?.count || 0) > 0;

    res.json({
      assignmentId: id,
      studentUsn,
      totalExecutions,
      remainingFreeExecutions,
      executionPenalty,
      freeLimit: FREE_EXECUTION_LIMIT,
      nextPenaltyAt,
      copyPasteDetected,
      copyPastePenalty: copyPasteDetected ? 40 : 0
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Run Code in Workspace
apiRouter.post('/code/run', authenticateToken, async (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const { language, code, stdin = '', assignmentId } = req.body;

    if (!language || !code) {
      return res.status(400).json({ error: 'Language and Code are required.' });
    }

    // Verify faculty lab/session lock (both for assigned labs and standalone Coding Workspace)
    const reqTz = getReqTimezoneOffset(req);
    let assignmentRow: any = null;
    if (assignmentId) {
      assignmentRow = db.prepare('SELECT * FROM assignments WHERE id = ?').get(assignmentId) as any;
    }

    if (user.role === 'student') {
      const lockInfo = evaluateStudentLabLock(user.usn, assignmentRow, Date.now(), reqTz);
      if (lockInfo.isLocked) {
        return res.status(403).json({
          error: lockInfo.reason || 'Lab access is locked by your faculty for this scheduled session.',
          code: 'LAB_ACCESS_LOCKED',
          lockSource: lockInfo.lockSource
        });
      }
    }

    if (assignmentRow && assignmentRow.permitted_languages) {
      try {
        const permitted = JSON.parse(assignmentRow.permitted_languages);
        if (Array.isArray(permitted) && permitted.length > 0 && !isLanguagePermitted(permitted, language)) {
          return res.status(400).json({ error: `Language "${language}" is not permitted for this assignment by faculty.` });
        }
      } catch {}
    }

    // Prevent rapid repeated clicks / abuse
    if (user.usn && assignmentId) {
      const execKey = `${user.usn}:${assignmentId}`;
      const now = Date.now();
      const lastTime = lastExecutionTimes.get(execKey) || 0;
      if (now - lastTime < 450) {
        return res.status(429).json({ error: 'Please wait a moment before executing code again.' });
      }
      lastExecutionTimes.set(execKey, now);
    }

    // Execute through sandbox / Judge0
    const result = await executeCode({
      language,
      code,
      stdin,
      studentUsn: user.usn,
      assignmentId
    });

    // Validate code correctness & suitability against the assigned lab program
    let validation: CodeValidationResult | null = null;
    if (assignmentRow) {
      validation = await evaluateCodeSuitability({
        assignment: assignmentRow,
        language,
        code,
        executionResult: result,
        stdin
      });
      if (result.executionId) {
        db.prepare(`
          UPDATE code_executions
          SET verdict = ?, suitability_score = ?, validation_reason = ?
          WHERE id = ?
        `).run(
          validation.verdict,
          validation.suitabilityScore,
          validation.reason,
          result.executionId
        );
      }
    }

    let assignmentExecution = null;

    // Backend Authoritative Execution Counter & Penalty Calculation
    if (user.usn && assignmentId) {
      const nowIso = new Date().toISOString();
      const existing = db.prepare(`
        SELECT total_executions FROM assignment_execution_counters
        WHERE assignment_id = ? AND student_usn = ?
      `).get(assignmentId, user.usn) as { total_executions: number } | undefined;

      const newExecCount = (existing?.total_executions || 0) + 1;
      const penalty = calculateExecutionPenalty(newExecCount);

      db.prepare(`
        INSERT INTO assignment_execution_counters (
          id, assignment_id, student_usn, total_executions, execution_penalty, last_executed_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(assignment_id, student_usn) DO UPDATE SET
          total_executions = excluded.total_executions,
          execution_penalty = excluded.execution_penalty,
          last_executed_at = excluded.last_executed_at
      `).run(
        `cnt_${assignmentId}_${user.usn}`,
        assignmentId,
        user.usn,
        newExecCount,
        penalty,
        nowIso
      );

      // Trigger automatic performance re-evaluation
      syncPerformanceAndCounters();

      const pasteRow = db.prepare(`
        SELECT COUNT(*) as count FROM paste_events
        WHERE assignment_id = ? AND student_usn = ?
      `).get(assignmentId, user.usn) as { count: number } | undefined;
      const copyPasteDetected = (pasteRow?.count || 0) > 0;
      const execWeight = Number(assignmentRow?.execution_weight ?? DEFAULT_EXECUTION_WEIGHT);

      assignmentExecution = {
        totalExecutions: newExecCount,
        remainingFreeExecutions: Math.max(0, FREE_EXECUTION_LIMIT - newExecCount),
        executionPenalty: penalty,
        freeLimit: FREE_EXECUTION_LIMIT,
        nextPenaltyAt: newExecCount < FREE_EXECUTION_LIMIT ? FREE_EXECUTION_LIMIT + 1 : newExecCount + 1,
        copyPasteDetected,
        copyPastePenalty: copyPasteDetected ? execWeight : 0
      };
    }

    // Query exact total compilation count across all works for this student
    let totalCompilationCount = 0;
    if (user.usn) {
      const countRow = db.prepare('SELECT COUNT(*) as count FROM code_executions WHERE student_usn = ?').get(user.usn) as { count: number };
      totalCompilationCount = countRow ? countRow.count : 0;
    }

    res.json({
      ...result,
      success: result.status === 'success',
      stdout: result.output,
      stderr: result.error || null,
      validation,
      assignmentExecution,
      studentCompilationCount: totalCompilationCount
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Submit Code for an Assignment
apiRouter.post('/code/submit', authenticateToken, requireStudent, async (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const { assignmentId, code, language, executionResult = '' } = req.body;

    if (!assignmentId || !code || !language) {
      return res.status(400).json({ error: 'Assignment ID, Code, and Language are required.' });
    }

    // Verify assignment exists
    const assignment = db.prepare('SELECT * FROM assignments WHERE id = ?').get(assignmentId) as any;
    if (!assignment) {
      return res.status(404).json({ error: 'Assignment not found.' });
    }

    const studentUsn = user.usn!;

    // Verify student is allocated
    const alloc = db.prepare('SELECT id FROM assignment_allocations WHERE assignment_id = ? AND student_usn = ?').get(assignmentId, studentUsn);
    if (!alloc) {
      return res.status(403).json({ error: 'You are not assigned to this laboratory program.' });
    }

    // Enforce faculty lab/attendance lock
    const reqTz = getReqTimezoneOffset(req);
    const lockInfo = evaluateStudentLabLock(studentUsn, assignment, Date.now(), reqTz);
    if (lockInfo.isLocked) {
      return res.status(403).json({
        error: lockInfo.reason || 'Lab access is locked by your faculty for this scheduled session.',
        code: 'LAB_ACCESS_LOCKED',
        lockSource: lockInfo.lockSource
      });
    }

    // Verify language permission
    if (assignment.permitted_languages) {
      try {
        const permitted = JSON.parse(assignment.permitted_languages);
        if (Array.isArray(permitted) && permitted.length > 0 && !isLanguagePermitted(permitted, language)) {
          return res.status(400).json({ error: `Language "${language}" is not permitted for this assignment by faculty.` });
        }
      } catch {}
    }

    // Execute and validate submitted code against the assignment (without incrementing student's run penalty)
    const verifyStdin = String(assignment.sample_input || '').trim();
    const verifyExec = await executeCode({
      language,
      code,
      stdin: verifyStdin,
      assignmentId
    });
    const validation = await evaluateCodeSuitability({
      assignment,
      language,
      code,
      executionResult: verifyExec,
      stdin: verifyStdin
    });

    const recordedExecutionLog =
      verifyExec.status === 'success'
        ? (verifyExec.output || executionResult || '')
        : `${verifyExec.error || 'Execution failed'}${verifyExec.output ? `\n${verifyExec.output}` : ''}`;

    // Get exact execution count for this assignment
    const counterRow = db.prepare(`
      SELECT total_executions, execution_penalty FROM assignment_execution_counters
      WHERE assignment_id = ? AND student_usn = ?
    `).get(assignmentId, studentUsn) as { total_executions: number; execution_penalty: number } | undefined;

    const assignmentExecutions = counterRow?.total_executions || 0;
    const executionPenalty = counterRow?.execution_penalty || 0;

    const subId = `sub_${assignmentId}_${studentUsn}`;
    const now = new Date().toISOString();
    const isLate = assignment.due_date && new Date().toISOString().split('T')[0] > assignment.due_date;

    db.prepare(`
      INSERT INTO submissions (
        id, assignment_id, student_usn, student_name, code, language,
        submitted_at, status, compilation_count, execution_result,
        code_verdict, suitability_score, validation_reason
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        code = excluded.code,
        language = excluded.language,
        submitted_at = excluded.submitted_at,
        status = excluded.status,
        compilation_count = excluded.compilation_count,
        execution_result = excluded.execution_result,
        code_verdict = excluded.code_verdict,
        suitability_score = excluded.suitability_score,
        validation_reason = excluded.validation_reason
    `).run(
      subId,
      assignmentId,
      studentUsn,
      user.name,
      code,
      language,
      now,
      isLate ? 'Late' : 'Submitted',
      assignmentExecutions,
      recordedExecutionLog,
      validation.verdict,
      validation.suitabilityScore,
      validation.reason
    );

    // Record activity event
    db.prepare(`
      INSERT INTO activity_events (id, student_usn, event_type, details, timestamp)
      VALUES (?, ?, 'submission', ?, ?)
    `).run(
      `evt_${Date.now()}`,
      studentUsn,
      JSON.stringify({ assignmentId, title: assignment.title, language, verdict: validation.verdict, suitabilityScore: validation.suitabilityScore }),
      now
    );

    // Sync automatic performance evaluations
    syncPerformanceAndCounters();
    checkpointDatabase();

    res.json({
      success: true,
      submissionId: subId,
      status: isLate ? 'Late' : 'Submitted',
      submittedAt: now,
      compilationCount: assignmentExecutions,
      executionPenalty,
      validation,
      message: validation.isCorrect
        ? 'Solution submitted & verified as CORRECT for this program. Full eligible execution marks applied.'
        : `Solution submitted, but detected as ${validation.verdict.toUpperCase()}: ${validation.reason}`
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});


// Faculty: View all submissions for an assignment
apiRouter.get('/submissions/assignment/:id', authenticateToken, requireFaculty, (req, res) => {
  try {
    const { id } = req.params;
    const submissions = db.prepare(`
      SELECT s.*, u.branch, u.semester
      FROM submissions s
      JOIN users u ON s.student_usn = u.usn
      WHERE s.assignment_id = ?
      ORDER BY s.submitted_at DESC
    `).all(id);

    res.json({ submissions });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Faculty: Evaluate a submission
apiRouter.post('/submissions/:id/evaluate', authenticateToken, requireFaculty, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const { id } = req.params;
    const { marksObtained, feedback } = req.body;

    if (marksObtained === undefined || marksObtained === null) {
      return res.status(400).json({ error: 'Marks obtained is required.' });
    }

    const now = new Date().toISOString();
    db.prepare(`
      UPDATE submissions SET
        marks_obtained = ?,
        feedback = ?,
        status = 'Evaluated',
        evaluated_at = ?,
        evaluated_by = ?
      WHERE id = ?
    `).run(
      Number(marksObtained),
      feedback?.trim() || '',
      now,
      user.name,
      id
    );

    syncPerformanceAndCounters();
    checkpointDatabase();

    res.json({
      success: true,
      message: 'Submission evaluated and marks awarded successfully.'
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 4. QUIZ MANAGEMENT & TAKING
// ==========================================

function sanitizeExternalHttpUrl(rawUrl?: string | null): string | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function getStudentRecordForQuiz(user: SessionData) {
  const row = db.prepare(`
    SELECT usn, branch, semester, batch
    FROM users
    WHERE id = ? OR UPPER(usn) = ?
    LIMIT 1
  `).get(user.userId, (user.usn || '').toUpperCase()) as {
    usn?: string | null;
    branch?: string | null;
    semester?: number | null;
    batch?: string | null;
  } | undefined;

  const usn = String(row?.usn || user.usn || '').trim().toUpperCase();
  const branch = String(row?.branch || user.branch || '').trim();
  const semester = Number(row?.semester ?? user.semester ?? 0);
  const explicitBatch = resolveStudentBatch(usn, row?.batch ?? user.batch).toUpperCase();
  const yearBatch = deriveYearBatchFromUsn(usn)?.toUpperCase() || null;
  return { usn, branch, semester, explicitBatch, yearBatch };
}

function isStudentEligibleForQuiz(
  quiz: any,
  student: ReturnType<typeof getStudentRecordForQuiz>,
  hasExplicitAllocation: boolean
): boolean {
  if (hasExplicitAllocation) return true;

  const allocType = String(quiz.allocation_type || 'all').toLowerCase();
  const sameBranch = String(quiz.branch || '').trim().toUpperCase() === student.branch.toUpperCase();
  const sameSemester = Number(quiz.semester) === student.semester;
  if (!sameBranch || !sameSemester) return false;

  if (allocType === 'all') return true;
  if (allocType === 'batch') {
    const qBatch = String(quiz.batch || 'all').trim().toUpperCase();
    if (!qBatch || qBatch === 'ALL') return true;
    return qBatch === student.explicitBatch || (Boolean(student.yearBatch) && qBatch === student.yearBatch);
  }
  return false;
}

// Get Quizzes
apiRouter.get('/quizzes', authenticateToken, (req, res) => {
  try {
    const user = (req as any).user as SessionData;

    if (user.role === 'student') {
      const student = getStudentRecordForQuiz(user);
      const publishedQuizzes = db.prepare(`
        SELECT q.id, q.title, q.instructions, q.question_link, q.branch, q.semester, q.batch,
               q.allocation_type, q.total_marks, q.marks_per_question, q.duration_minutes,
               q.assigned_date, q.due_date, q.slot_start_time, q.slot_end_time, q.slot_timezone_offset,
               q.start_time, q.end_time, q.status, q.is_started, q.started_at, q.faculty_name, q.created_at,
               (SELECT COUNT(*) FROM quiz_questions WHERE quiz_id = q.id) as question_count
        FROM quizzes q
        WHERE q.status = 'published'
        ORDER BY q.created_at DESC
      `).all() as any[];

      const allocRows = db.prepare(`
        SELECT quiz_id FROM quiz_allocations WHERE UPPER(student_usn) = ?
      `).all(student.usn) as Array<{ quiz_id: string }>;
      const allocSet = new Set(allocRows.map((a) => a.quiz_id));

      const attemptRows = db.prepare(`
        SELECT id, quiz_id, score, submitted_at
        FROM quiz_attempts
        WHERE UPPER(student_usn) = ?
      `).all(student.usn) as Array<{ id: string; quiz_id: string; score: number; submitted_at: string }>;
      const attemptByQuiz = new Map(attemptRows.map((a) => [a.quiz_id, a]));

      const visibleQuizzes = publishedQuizzes
        .filter((q) => isStudentEligibleForQuiz(q, student, allocSet.has(q.id)))
        .map((q) => {
          if (!allocSet.has(q.id) && student.usn) {
            try {
              db.prepare('INSERT OR IGNORE INTO quiz_allocations (id, quiz_id, student_usn) VALUES (?, ?, ?)')
                .run(`qalloc_${q.id}_${student.usn}`, q.id, student.usn);
            } catch {}
          }
          const attempt = attemptByQuiz.get(q.id);
          const isStarted = Number(q.is_started) === 1;
          return {
            ...q,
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
        });

      return res.json({ quizzes: visibleQuizzes });
    }

    // Faculty: view created quizzes
    const quizzes = db.prepare(`
      SELECT q.*,
        (SELECT COUNT(*) FROM quiz_questions WHERE quiz_id = q.id) as question_count,
        (SELECT COUNT(*) FROM quiz_allocations WHERE quiz_id = q.id) as allocated_count,
        (SELECT COUNT(*) FROM quiz_attempts WHERE quiz_id = q.id) as attempt_count
      FROM quizzes q
      ORDER BY q.created_at DESC
    `).all().map((q: any) => ({
      ...q,
      is_started: Number(q.is_started) === 1
    }));

    res.json({ quizzes });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Get Single Quiz
apiRouter.get('/quizzes/:id', authenticateToken, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const { id } = req.params;

    const quiz = db.prepare('SELECT * FROM quizzes WHERE id = ?').get(id) as any;
    if (!quiz) {
      return res.status(404).json({ error: 'Quiz not found' });
    }
    quiz.is_started = Number(quiz.is_started) === 1;

    const questionsRaw = db.prepare('SELECT * FROM quiz_questions WHERE quiz_id = ? ORDER BY order_num ASC').all(id) as any[];

    if (user.role === 'student') {
      const student = getStudentRecordForQuiz(user);
      const isExplicitAllocated = Boolean(
        db.prepare('SELECT id FROM quiz_allocations WHERE quiz_id = ? AND UPPER(student_usn) = ?').get(id, student.usn)
      );
      if (quiz.status !== 'published' || !isStudentEligibleForQuiz(quiz, student, isExplicitAllocated)) {
        return res.status(403).json({ error: 'This quiz is not assigned to you.' });
      }

      if (!isExplicitAllocated && student.usn) {
        try {
          db.prepare('INSERT OR IGNORE INTO quiz_allocations (id, quiz_id, student_usn) VALUES (?, ?, ?)')
            .run(`qalloc_${quiz.id}_${student.usn}`, quiz.id, student.usn);
        } catch {}
      }

      quiz.is_work_time_active = quiz.is_started;
      quiz.work_time_reason = quiz.is_started ? 'open' : 'waiting_for_faculty_start';
      quiz.work_time_message = quiz.is_started
        ? 'Quiz started by faculty. You can attempt now.'
        : 'Waiting for faculty to click Start Quiz before student access opens.';

      // Check existing attempt
      const attempt = db.prepare('SELECT * FROM quiz_attempts WHERE quiz_id = ? AND UPPER(student_usn) = ?').get(id, student.usn) as any;

      if (attempt) {
        // If already submitted, reveal results
        const questions = questionsRaw.map(q => ({
          ...q,
          options: JSON.parse(q.options)
        }));
        return res.json({
          quiz,
          questions,
          attempt: {
            ...attempt,
            answers: JSON.parse(attempt.answers)
          }
        });
      }

      if (!quiz.is_started) {
        return res.status(403).json({
          error: 'Waiting for faculty to start this quiz. You can access it once your faculty clicks Start.',
          code: 'QUIZ_NOT_STARTED_BY_FACULTY'
        });
      }

      // Student taking quiz: DO NOT REVEAL correct answers!
      const sanitizedQuestions = questionsRaw.map(q => ({
        id: q.id,
        quiz_id: q.quiz_id,
        question_text: q.question_text,
        question_link: q.question_link || null,
        options: JSON.parse(q.options),
        marks: q.marks,
        order_num: q.order_num
      }));

      return res.json({ quiz, questions: sanitizedQuestions, attempt: null });
    }

    // Faculty: include correct answers and student attempts
    const questions = questionsRaw.map(q => ({
      ...q,
      options: JSON.parse(q.options)
    }));
    const attempts = db.prepare(`
      SELECT qa.*, u.branch, u.semester
      FROM quiz_attempts qa
      LEFT JOIN users u ON UPPER(qa.student_usn) = UPPER(u.usn)
      WHERE qa.quiz_id = ?
      ORDER BY qa.submitted_at DESC
    `).all(id);

    res.json({ quiz, questions, attempts });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Faculty: Create Quiz
apiRouter.post('/quizzes', authenticateToken, requireFaculty, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const {
      title,
      instructions,
      questionLink,
      branch,
      semester,
      batch = 'all',
      allocationType = 'all',
      selectedStudents = [],
      totalMarks, // 10, 15, or 20
      durationMinutes,
      assignedDate,
      dueDate,
      slotStartTime = '00:00',
      slotEndTime = '23:59',
      slotTimezoneOffset = 0,
      startTime,
      endTime,
      questions = [],
      forAbsence = false,
      absenceDate = '',
      absenceNote = ''
    } = req.body;

    const rawQuizLink = String(questionLink || '').trim();
    const sanitizedQuizLink = rawQuizLink ? sanitizeExternalHttpUrl(rawQuizLink) : null;
    if (rawQuizLink && !sanitizedQuizLink) {
      return res.status(400).json({ error: 'Question link must be a valid http:// or https:// URL.' });
    }

    if (!title || !branch || !semester || !totalMarks || (questions.length === 0 && !sanitizedQuizLink)) {
      return res.status(400).json({ error: 'Title, branch, semester, total marks, and either questions or a question link are required.' });
    }

    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      if (q?.questionLink && String(q.questionLink).trim() && !sanitizeExternalHttpUrl(q.questionLink)) {
        return res.status(400).json({ error: `Question #${i + 1} link must be a valid http:// or https:// URL.` });
      }
    }

    const validMarks = [10, 15, 20];
    if (!validMarks.includes(Number(totalMarks))) {
      return res.status(400).json({ error: 'Total marks must be either 10, 15, or 20.' });
    }

    const parsedDuration = Number(durationMinutes ?? 20);
    if (!Number.isFinite(parsedDuration) || parsedDuration < 1 || parsedDuration > 180) {
      return res.status(400).json({ error: 'Duration to complete quiz must be between 1 and 180 minutes.' });
    }

    const normSlotStart = normalizeTime24(slotStartTime, '00:00');
    const normSlotEnd = normalizeTime24(slotEndTime, '23:59');
    if (!normSlotStart || !normSlotEnd) {
      return res.status(400).json({ error: 'Quiz time slot must be in 24-hour HH:mm format (00:00 to 23:59).' });
    }

    const cleanAssignedDate = assignedDate ? String(assignedDate).trim() : '';
    const cleanDueDate = dueDate ? String(dueDate).trim() : cleanAssignedDate;

    const cleanBatch = String(batch || 'all').trim() || 'all';
    let normalizedBatch = cleanBatch.toLowerCase() === 'all' ? 'all' : cleanBatch.toUpperCase();
    if (allocationType === 'all') {
      normalizedBatch = 'all';
    } else if (allocationType === 'batch' && (!normalizedBatch || normalizedBatch === 'all')) {
      return res.status(400).json({ error: 'Please select a specific batch (A, B, or C).' });
    }

    if (allocationType === 'specific' && (!Array.isArray(selectedStudents) || selectedStudents.length === 0)) {
      return res.status(400).json({ error: 'Please select at least one student for individual allocation.' });
    }

    const quizId = `quiz_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const now = new Date().toISOString();

    // If quiz has 10 questions, each question carries 2 marks (20 total marks)
    const effectiveTotalMarks = questions.length === 10 ? 20 : Number(totalMarks);
    const marksPerQ = questions.length === 10
      ? 2
      : questions.length > 0
      ? (Math.round((effectiveTotalMarks / questions.length) * 100) / 100 || 1)
      : effectiveTotalMarks;

    db.prepare(`
      INSERT INTO quizzes (
        id, faculty_id, faculty_name, title, instructions, question_link, branch, semester, batch,
        allocation_type, total_marks, marks_per_question, duration_minutes,
        assigned_date, due_date, slot_start_time, slot_end_time, slot_timezone_offset,
        start_time, end_time, status, is_started, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', 0, ?)
    `).run(
      quizId,
      user.facultyId || user.userId,
      user.name,
      title.trim(),
      instructions?.trim() || '',
      sanitizedQuizLink,
      branch,
      Number(semester),
      normalizedBatch,
      allocationType,
      effectiveTotalMarks,
      marksPerQ,
      Math.round(parsedDuration),
      cleanAssignedDate || null,
      cleanDueDate || null,
      normSlotStart,
      normSlotEnd,
      Number(slotTimezoneOffset || 0),
      startTime || now,
      endTime || new Date(Date.now() + 86400000 * 7).toISOString(),
      now
    );

    // Insert Questions
    questions.forEach((q: any, idx: number) => {
      const sanitizedQLink = q.questionLink ? sanitizeExternalHttpUrl(q.questionLink) : null;
      const questionMarks = questions.length === 10 ? 2 : marksPerQ;
      db.prepare(`
        INSERT INTO quiz_questions (id, quiz_id, question_text, question_link, options, correct_answer, marks, order_num)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        `q_${quizId}_${idx + 1}`,
        quizId,
        q.questionText.trim(),
        sanitizedQLink,
        JSON.stringify(q.options),
        q.correctAnswer.trim(),
        questionMarks,
        idx + 1
      );
    });

    // Allocations
    let targetUsns: string[] = [];
    if (allocationType === 'all' || allocationType === 'batch') {
      const effectiveBatch = allocationType === 'all' ? 'all' : normalizedBatch;
      targetUsns = getBatchFilteredActiveUsns(branch, Number(semester), effectiveBatch);
    } else {
      targetUsns = selectedStudents.map((u: string) => String(u).trim().toUpperCase()).filter(Boolean);
    }

    for (const usn of targetUsns) {
      db.prepare('INSERT OR IGNORE INTO quiz_allocations (id, quiz_id, student_usn) VALUES (?, ?, ?)')
        .run(`qalloc_${quizId}_${usn}`, quizId, usn);
    }

    if (Boolean(forAbsence) && targetUsns.length > 0) {
      recordAbsenceMakeupEntries({
        targetUsns,
        itemType: 'quiz',
        itemId: quizId,
        itemTitle: title.trim(),
        subjectName: title.trim(),
        absenceDate: String(absenceDate || cleanAssignedDate || now.split('T')[0]).trim(),
        facultyId: user.facultyId || user.userId,
        facultyName: user.name,
        note: String(absenceNote || '').trim() || null
      });
    }

    checkpointDatabase();

    res.json({
      success: true,
      quizId,
      allocatedCount: targetUsns.length,
      totalMarks: effectiveTotalMarks,
      marksPerQuestion: marksPerQ,
      message: `Quiz "${title}" published and assigned to ${targetUsns.length} students.`
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Faculty: Start or Stop Quiz (controls live student access even inside scheduled window)
apiRouter.patch('/quizzes/:id/start', authenticateToken, requireFaculty, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const { id } = req.params;
    const started = req.body?.started !== undefined ? Boolean(req.body.started) : true;

    const quiz = db.prepare('SELECT * FROM quizzes WHERE id = ?').get(id) as any;
    if (!quiz) {
      return res.status(404).json({ error: 'Quiz not found.' });
    }

    const now = new Date().toISOString();
    db.prepare(`
      UPDATE quizzes
      SET is_started = ?, started_by = ?, started_at = ?
      WHERE id = ?
    `).run(started ? 1 : 0, started ? (user.facultyId || user.userId) : null, started ? now : null, id);

    // Notify eligible connected students in real time
    const allocUsns = (
      db.prepare('SELECT student_usn FROM quiz_allocations WHERE quiz_id = ?').all(id) as Array<{ student_usn: string }>
    ).map((r) => String(r.student_usn || '').trim().toUpperCase());

    const activeStudents = db
      .prepare("SELECT id, usn, branch, semester, batch FROM users WHERE role = 'student' AND status = 'active'")
      .all() as Array<{ id: string; usn: string; branch: string; semester: number; batch?: string | null }>;

    const allocSet = new Set(allocUsns);
    const recipientIds = activeStudents
      .filter((st) => {
        const stUsn = String(st.usn || '').trim().toUpperCase();
        if (allocSet.has(stUsn)) return true;
        const explicitBatch = resolveStudentBatch(stUsn, st.batch).toUpperCase();
        const yearBatch = deriveYearBatchFromUsn(stUsn)?.toUpperCase() || null;
        return isStudentEligibleForQuiz(
          quiz,
          { usn: stUsn, branch: String(st.branch || ''), semester: Number(st.semester || 0), explicitBatch, yearBatch },
          false
        );
      })
      .map((st) => st.id);

    pushRealtimeEvent(recipientIds, {
      type: 'quiz:status',
      quizId: id,
      isStarted: started,
      startedAt: started ? now : null,
    });

    checkpointDatabase();

    res.json({
      success: true,
      quizId: id,
      isStarted: started,
      startedAt: started ? now : null,
      message: started
        ? `Quiz "${quiz.title}" started. Eligible students can now access the quiz.`
        : `Quiz "${quiz.title}" stopped. Student access is now paused.`,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Faculty: Delete Quiz
apiRouter.delete('/quizzes/:id', authenticateToken, requireFaculty, (req, res) => {
  let inTransaction = false;
  try {
    const { id } = req.params;
    const existing = db.prepare('SELECT id, title FROM quizzes WHERE id = ?').get(id) as any;
    if (!existing) {
      return res.status(404).json({ error: 'Quiz not found.' });
    }

    db.exec('BEGIN IMMEDIATE');
    inTransaction = true;
    db.prepare('DELETE FROM quiz_questions WHERE quiz_id = ?').run(id);
    db.prepare('DELETE FROM quiz_allocations WHERE quiz_id = ?').run(id);
    db.prepare('DELETE FROM quiz_attempts WHERE quiz_id = ?').run(id);
    db.prepare("DELETE FROM absence_makeup_allocations WHERE item_type = 'quiz' AND item_id = ?").run(id);
    db.prepare('DELETE FROM quizzes WHERE id = ?').run(id);
    db.exec('COMMIT');
    inTransaction = false;

    syncPerformanceAndCounters();
    checkpointDatabase();

    res.json({ success: true, message: `Quiz "${existing.title}" deleted successfully.` });
  } catch (err: any) {
    if (inTransaction) {
      try { db.exec('ROLLBACK'); } catch {}
    }
    res.status(500).json({ error: err.message });
  }
});

// Student: Submit Quiz
apiRouter.post('/quizzes/:id/submit', authenticateToken, requireStudent, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const { id } = req.params;
    const { answers } = req.body; // map: { [questionId]: selectedOption }

    if (!answers || typeof answers !== 'object') {
      return res.status(400).json({ error: 'Submitted answers object is required.' });
    }

    const student = getStudentRecordForQuiz(user);
    const studentUsn = student.usn || user.usn!;

    // Check if already attempted
    const existing = db.prepare('SELECT id FROM quiz_attempts WHERE quiz_id = ? AND UPPER(student_usn) = ?').get(id, studentUsn);
    if (existing) {
      return res.status(400).json({ error: 'You have already submitted this quiz. Multiple attempts are not permitted.' });
    }

    const quiz = db.prepare('SELECT * FROM quizzes WHERE id = ?').get(id) as any;
    if (!quiz) {
      return res.status(404).json({ error: 'Quiz not found.' });
    }

    const isExplicitAllocated = Boolean(
      db.prepare('SELECT id FROM quiz_allocations WHERE quiz_id = ? AND UPPER(student_usn) = ?').get(id, studentUsn)
    );
    if (quiz.status !== 'published' || !isStudentEligibleForQuiz(quiz, student, isExplicitAllocated)) {
      return res.status(403).json({ error: 'This quiz is not assigned to you.' });
    }

    if (Number(quiz.is_started) !== 1) {
      return res.status(403).json({
        error: 'This quiz has not been started by your faculty yet (or has been stopped).',
        code: 'QUIZ_NOT_STARTED_BY_FACULTY'
      });
    }

    const questions = db.prepare('SELECT * FROM quiz_questions WHERE quiz_id = ? ORDER BY order_num ASC').all(id) as any[];
    let totalScore = 0;

    for (const q of questions) {
      const studentAnswer = answers[q.id];
      if (studentAnswer && studentAnswer.trim().toLowerCase() === q.correct_answer.trim().toLowerCase()) {
        totalScore += Number(q.marks || 0);
      }
    }
    totalScore = Math.round(totalScore * 100) / 100;

    const attemptId = `att_${id}_${studentUsn}`;
    const now = new Date().toISOString();

    db.prepare(`
      INSERT INTO quiz_attempts (id, quiz_id, student_usn, student_name, answers, score, total_marks, submitted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      attemptId,
      id,
      studentUsn,
      user.name,
      JSON.stringify(answers),
      totalScore,
      quiz.total_marks,
      now
    );

    syncPerformanceAndCounters();
    checkpointDatabase();

    res.json({
      success: true,
      attemptId,
      score: totalScore,
      totalMarks: quiz.total_marks,
      submittedAt: now,
      attempt: {
        id: attemptId,
        quiz_id: id,
        student_usn: studentUsn,
        student_name: user.name,
        answers,
        score: totalScore,
        total_marks: quiz.total_marks,
        submitted_at: now
      },
      questions: questions.map((q) => ({
        ...q,
        options: JSON.parse(q.options)
      })),
      message: `Quiz submitted successfully! You scored ${totalScore} out of ${quiz.total_marks} marks.`
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 5. MONITORING & ACTIVITY TRACKING
// ==========================================

// Periodic Heartbeat from student client
apiRouter.post('/monitoring/heartbeat', authenticateToken, requireStudent, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const studentUsn = user.usn!;
    const { activeSeconds = 30, idleSeconds = 0, isCurrentlyIdle = false } = req.body;

    const now = new Date().toISOString();
    const status = isCurrentlyIdle ? 'Idle' : 'Active';

    // Find active session
    const session = db.prepare(`
      SELECT id, active_seconds, idle_seconds 
      FROM activity_sessions 
      WHERE student_usn = ? AND logout_time IS NULL 
      ORDER BY login_time DESC LIMIT 1
    `).get(studentUsn) as any;

    if (session) {
      db.prepare(`
        UPDATE activity_sessions SET
          last_heartbeat = ?,
          active_seconds = active_seconds + ?,
          idle_seconds = idle_seconds + ?,
          status = ?
        WHERE id = ?
      `).run(now, Number(activeSeconds), Number(idleSeconds), status, session.id);
    } else {
      // Create new session if missing
      const sessId = `sess_${studentUsn}_${Date.now()}`;
      db.prepare(`
        INSERT INTO activity_sessions (id, student_usn, student_name, login_time, last_heartbeat, active_seconds, idle_seconds, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(sessId, studentUsn, user.name, now, now, Number(activeSeconds), Number(idleSeconds), status);
    }

    res.json({ success: true, timestamp: now });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Monaco Editor Copy/Paste Event Logger (Ctrl+C / Ctrl+V reduces entire 40 conduction marks)
apiRouter.post('/monitoring/paste', authenticateToken, requireStudent, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const studentUsn = user.usn!;
    const { assignmentId, characterCount = 0, snippet = '', actionType = 'paste' } = req.body;

    const normalizedAction = actionType === 'copy' ? 'copy' : 'paste';
    const isSuspicious = assignmentId || normalizedAction === 'copy' || Number(characterCount) > 0 ? 1 : 0;
    const now = new Date().toISOString();
    const formattedSnippet = normalizedAction === 'copy'
      ? `[CTRL+C COPY ATTEMPT] ${String(snippet || '').substring(0, 270)}`.trim()
      : `[CTRL+V / PASTE] ${String(snippet || '').substring(0, 275)}`.trim();

    db.prepare(`
      INSERT INTO paste_events (id, student_usn, assignment_id, character_count, pasted_snippet, flagged_suspicious, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      `paste_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      studentUsn,
      assignmentId || null,
      Number(characterCount || 0),
      formattedSnippet.substring(0, 300),
      isSuspicious,
      now
    );

    // Also record an activity event
    db.prepare(`
      INSERT INTO activity_events (id, student_usn, event_type, details, timestamp)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      `evt_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
      studentUsn,
      normalizedAction,
      JSON.stringify({ characterCount: Number(characterCount || 0), actionType: normalizedAction, isSuspicious, assignmentId }),
      now
    );

    if (assignmentId) {
      syncPerformanceAndCounters();
      checkpointDatabase();
    }

    res.json({ success: true, recorded: true, copyPastePenaltyApplied: Boolean(assignmentId) });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Faculty Live Monitoring View
apiRouter.get('/monitoring/live', authenticateToken, requireFaculty, (req, res) => {
  try {
    const students = db.prepare(`
      SELECT u.usn, u.name, u.branch, u.semester,
        s.id as session_id, s.login_time, s.last_heartbeat, s.status, s.active_seconds, s.idle_seconds,
        (SELECT COUNT(*) FROM code_executions WHERE student_usn = u.usn) as total_compilations,
        (SELECT COUNT(*) FROM paste_events WHERE student_usn = u.usn) as paste_count
      FROM users u
      LEFT JOIN activity_sessions s ON u.usn = s.student_usn AND s.logout_time IS NULL
      WHERE u.role = 'student'
      ORDER BY u.branch, u.semester, u.usn
    `).all() as any[];

    // Calculate real-time status based on last heartbeat
    const now = Date.now();
    const liveStudents = students.map(st => {
      let liveStatus = 'Logged Out';
      if (st.session_id) {
        const lastHb = new Date(st.last_heartbeat).getTime();
        const diffSeconds = (now - lastHb) / 1000;
        if (diffSeconds > 180) {
          liveStatus = 'Disconnected';
        } else if (st.status === 'Idle' || diffSeconds > 120) {
          liveStatus = 'Idle';
        } else {
          liveStatus = 'Active';
        }
      }
      return {
        ...st,
        liveStatus
      };
    });

    res.json({ students: liveStudents });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Faculty Activity History View
apiRouter.get('/monitoring/history', authenticateToken, requireFaculty, (req, res) => {
  try {
    const { usn } = req.query;

    let sessionsQuery = `
      SELECT s.*, u.name as student_name, u.branch, u.semester
      FROM activity_sessions s
      JOIN users u ON s.student_usn = u.usn
    `;
    const params: any[] = [];
    if (usn) {
      sessionsQuery += ` WHERE s.student_usn = ?`;
      params.push(usn);
    }
    sessionsQuery += ` ORDER BY s.login_time DESC LIMIT 50`;

    const sessions = db.prepare(sessionsQuery).all(...params);

    const pasteEventsQuery = `
      SELECT p.*, u.name as student_name, a.title as assignment_title
      FROM paste_events p
      JOIN users u ON p.student_usn = u.usn
      LEFT JOIN assignments a ON p.assignment_id = a.id
      ${usn ? 'WHERE p.student_usn = ?' : ''}
      ORDER BY p.timestamp DESC LIMIT 50
    `;
    const pasteEvents = db.prepare(pasteEventsQuery).all(...params);

    res.json({ sessions, pasteEvents });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 6. STUDENT DIRECTORY & PROGRESS
// ==========================================

// Faculty: Student Enrollment Directory
apiRouter.get('/students', authenticateToken, requireFaculty, (req, res) => {
  try {
    const { branch, semester, batch, search } = req.query;

    let query = `
      SELECT u.id, u.name, u.usn, u.username, u.email, u.branch, u.semester, u.batch, u.status, u.created_at,
        CASE WHEN f.id IS NOT NULL THEN 1 ELSE 0 END as face_enrolled,
        (SELECT COUNT(*) FROM code_executions WHERE student_usn = u.usn) as total_compilations,
        (SELECT COUNT(*) FROM assignment_allocations WHERE student_usn = u.usn) as assigned_assignments,
        (SELECT COUNT(*) FROM submissions WHERE student_usn = u.usn) as submitted_assignments,
        (SELECT COUNT(*) FROM submissions WHERE student_usn = u.usn AND status = 'Evaluated') as evaluated_assignments
      FROM users u
      LEFT JOIN face_templates f ON u.usn = f.usn
      WHERE u.role = 'student'
    `;
    const params: any[] = [];

    if (branch && branch !== 'all') {
      query += ` AND u.branch = ?`;
      params.push(branch);
    }
    if (semester && semester !== 'all') {
      query += ` AND u.semester = ?`;
      params.push(Number(semester));
    }
    if (search) {
      query += ` AND (LOWER(u.name) LIKE ? OR UPPER(u.usn) LIKE ? OR LOWER(u.username) LIKE ?)`;
      const s = `%${String(search).toLowerCase()}%`;
      params.push(s, s.toUpperCase(), s);
    }

    query += ` ORDER BY u.branch, u.semester, u.usn`;

    let students = (db.prepare(query).all(...params) as any[]).map((st) => ({
      ...st,
      batch: resolveStudentBatch(st.usn, st.batch),
      admission_year_batch: deriveYearBatchFromUsn(st.usn)
    }));

    if (batch && batch !== 'all') {
      const targetBatch = String(batch).trim().toUpperCase();
      students = students.filter((st) =>
        st.batch === targetBatch ||
        (st.admission_year_batch && st.admission_year_batch.toUpperCase() === targetBatch)
      );
    }

    res.json({ students });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Faculty: Update a student's lab batch
apiRouter.patch('/students/:usn/batch', authenticateToken, requireFaculty, (req, res) => {
  try {
    const cleanUsn = String(req.params.usn || '').trim().toUpperCase();
    const cleanBatch = String(req.body?.batch || '').trim().toUpperCase();
    if (!cleanUsn || !cleanBatch) {
      return res.status(400).json({ error: 'Student USN and Batch are required.' });
    }
    const result = db.prepare(`UPDATE users SET batch = ? WHERE UPPER(usn) = ? AND role = 'student'`).run(cleanBatch, cleanUsn);
    if (result.changes === 0) {
      return res.status(404).json({ error: `Student with USN ${cleanUsn} not found.` });
    }
    checkpointDatabase();
    res.json({ success: true, usn: cleanUsn, batch: cleanBatch });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Student Progress & Performance Summary (Simplified strictly to 3 core sections: Labs, Workspace, Progress)
apiRouter.get('/students/my-progress', authenticateToken, requireStudent, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const studentUsn = user.usn!;

    // Ensure performance evaluations and counters are in sync
    syncPerformanceAndCounters();

    // 1. Fetch allocated assignments for this student
    const allocatedAssignments = db.prepare(`
      SELECT a.id, a.title, a.subject, a.lab_number, a.due_date, a.max_marks, a.permitted_languages,
             a.batch, a.slot_start_time, a.slot_end_time
      FROM assignment_allocations aa
      JOIN assignments a ON aa.assignment_id = a.id
      WHERE aa.student_usn = ?
      ORDER BY a.lab_number ASC
    `).all(studentUsn) as any[];

    const totalAssigned = allocatedAssignments.length;

    // 2. Query execution counters, submissions, and evaluations
    const counters = db.prepare(`
      SELECT assignment_id, total_executions, execution_penalty, last_executed_at
      FROM assignment_execution_counters
      WHERE student_usn = ?
    `).all(studentUsn) as any[];
    const countersMap = new Map<string, any>(counters.map(c => [c.assignment_id, c]));

    const submissions = db.prepare(`
      SELECT * FROM submissions WHERE student_usn = ?
    `).all(studentUsn) as any[];
    const subsMap = new Map<string, any>(submissions.map(s => [s.assignment_id, s]));

    const evaluations = db.prepare(`
      SELECT * FROM student_performance_evaluations WHERE student_usn = ?
    `).all(studentUsn) as any[];
    const evalsMap = new Map<string, any>(evaluations.map(e => [e.assignment_id, e]));

    let completedCount = 0;
    let pendingCount = 0;
    let totalScoreSum = 0;
    let totalExecutionsSum = 0;
    let totalPenaltySum = 0;

    const assignmentItems = allocatedAssignments.map(a => {
      const counter = countersMap.get(a.id);
      const sub = subsMap.get(a.id);
      const ev = evalsMap.get(a.id);

      const totalExec = counter?.total_executions || 0;
      const penalty = counter?.execution_penalty || calculateExecutionPenalty(totalExec);
      totalExecutionsSum += totalExec;
      totalPenaltySum += penalty;

      let status = 'Pending';
      if (sub) {
        status = 'Submitted';
        completedCount++;
      } else if (totalExec > 0) {
        status = 'In Progress';
        pendingCount++;
      } else {
        pendingCount++;
      }

      const finalScore = ev ? ev.final_score : 0;
      totalScoreSum += finalScore;

      return {
        assignmentId: a.id,
        labNumber: a.lab_number,
        title: a.title,
        subject: a.subject,
        dueDate: a.due_date,
        maxMarks: a.max_marks,
        batch: a.batch || 'all',
        slotStartTime: a.slot_start_time || '00:00',
        slotEndTime: a.slot_end_time || '23:59',
        status,
        totalExecutions: totalExec,
        remainingFreeExecutions: Math.max(0, FREE_EXECUTION_LIMIT - totalExec),
        executionPenalty: penalty,
        evaluation: ev ? {
          slotAttendanceMarks: ev.slot_attendance_marks ?? 0,
          recordMarks: ev.record_marks ?? 0,
          conductionMarks: ev.conduction_marks ?? 0,
          quizMarks: ev.quiz_marks ?? 0,
          executionWeight: ev.execution_weight ?? DEFAULT_EXECUTION_WEIGHT,
          vivaWeight: ev.viva_weight ?? DEFAULT_VIVA_WEIGHT,
          journalWeight: ev.journal_weight ?? DEFAULT_JOURNAL_WEIGHT,
          labAllocatedMarks: ev.lab_allocated_marks ?? a.max_marks,
          vivaAllocatedMarks: ev.viva_allocated_marks ?? 0,
          allocatedTotalMarks: ev.allocated_total_marks ?? a.max_marks,
          allocatedEarnedMarks: ev.allocated_earned_marks ?? 0,
          hasAllocatedViva: Boolean(ev.has_allocated_viva),
          codeVerdict: ev.code_verdict || 'Pending',
          codeValidationReason: ev.code_validation_reason || null,
          suitabilityScore: ev.suitability_score ?? 0,
          copyPastePenalty: ev.copy_paste_penalty ?? 0,
          copyPasteDetected: Boolean((ev.copy_paste_penalty ?? 0) > 0),
          flagReason: ev.flag_reason || null,
          codeCorrectnessMarks: ev.code_correctness_marks,
          completionMarks: ev.completion_marks,
          activityEffortMarks: ev.activity_effort_marks,
          timelySubmissionMarks: ev.timely_submission_marks,
          originalityMarks: ev.originality_marks,
          baseScore: ev.base_score,
          executionPenalty: ev.execution_penalty,
          finalScore: ev.final_score
        } : null,
        submission: sub ? {
          submittedAt: sub.submitted_at,
          language: sub.language,
          marksObtained: sub.marks_obtained,
          feedback: sub.feedback,
          status: sub.status,
          compilationCount: sub.compilation_count,
          executionResult: sub.execution_result,
          codeVerdict: sub.code_verdict || 'Pending',
          suitabilityScore: sub.suitability_score ?? 0,
          validationReason: sub.validation_reason || null
        } : null
      };
    });

    const overallPerformance = totalAssigned > 0 ? Math.round(totalScoreSum / totalAssigned) : 0;

    res.json({
      student: {
        name: user.name,
        usn: user.usn,
        branch: user.branch,
        semester: user.semester
      },
      metrics: {
        totalAssigned,
        completedCount,
        pendingCount,
        overallPerformance,
        totalExecutions: totalExecutionsSum,
        totalPenaltyDeducted: totalPenaltySum
      },
      assignments: assignmentItems
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 7. FACULTY RECORD MARKS UPLOAD & AUTOMATIC PERFORMANCE ANALYSIS
// ==========================================

// Faculty: Get students & existing record marks for an assignment
apiRouter.get('/faculty/record-marks', authenticateToken, requireFaculty, (req, res) => {
  try {
    syncPerformanceAndCounters();

    const assignmentId = String(req.query.assignmentId || '').trim();
    if (!assignmentId) {
      return res.status(400).json({ error: 'assignmentId query parameter is required.' });
    }

    const assignment = db.prepare('SELECT id, title, lab_number, branch, semester, max_marks, execution_weight, viva_weight, journal_weight FROM assignments WHERE id = ?').get(assignmentId) as any;
    if (!assignment) {
      return res.status(404).json({ error: 'Assignment not found.' });
    }

    const journalMaxMarks = Number(assignment.journal_weight ?? DEFAULT_JOURNAL_WEIGHT);

    const rows = db.prepare(`
      SELECT aa.student_usn, u.name as student_name, u.branch, u.semester, u.batch,
             srm.marks as record_marks, srm.max_marks as record_max_marks, srm.remarks as record_remarks, srm.updated_at as record_updated_at,
             spe.slot_attendance_marks, spe.conduction_marks, spe.quiz_marks,
             spe.execution_weight, spe.viva_weight, spe.journal_weight,
             spe.lab_allocated_marks, spe.viva_allocated_marks, spe.allocated_total_marks, spe.allocated_earned_marks, spe.has_allocated_viva,
             spe.code_verdict, spe.code_validation_reason, spe.suitability_score,
             spe.execution_count, spe.execution_penalty, spe.copy_paste_penalty, spe.final_score
      FROM assignment_allocations aa
      JOIN users u ON aa.student_usn = u.usn
      LEFT JOIN student_record_marks srm ON aa.assignment_id = srm.assignment_id AND aa.student_usn = srm.student_usn
      LEFT JOIN student_performance_evaluations spe ON aa.assignment_id = spe.assignment_id AND aa.student_usn = spe.student_usn
      WHERE aa.assignment_id = ?
      ORDER BY aa.student_usn ASC
    `).all(assignmentId) as any[];

    const students = rows.map((r) => {
      const storedMax = Number(r.record_max_marks) > 0 ? Number(r.record_max_marks) : journalMaxMarks;
      const normalizedRecord = r.record_marks !== null && r.record_marks !== undefined
        ? Math.round((Number(r.record_marks) / storedMax) * journalMaxMarks * 10) / 10
        : 0;
      return {
        usn: r.student_usn,
        name: r.student_name,
        branch: r.branch,
        semester: r.semester,
        batch: resolveStudentBatch(r.student_usn, r.batch),
        recordMarks: normalizedRecord,
        recordMaxMarks: journalMaxMarks,
        hasUploadedRecord: r.record_marks !== null && r.record_marks !== undefined,
        remarks: r.record_remarks || '',
        updatedAt: r.record_updated_at || null,
        slotAttendanceMarks: r.slot_attendance_marks ?? 0,
        conductionMarks: r.conduction_marks ?? 0,
        quizMarks: r.quiz_marks ?? 0,
        executionWeight: r.execution_weight ?? (assignment.execution_weight || DEFAULT_EXECUTION_WEIGHT),
        vivaWeight: r.viva_weight ?? (assignment.viva_weight || DEFAULT_VIVA_WEIGHT),
        journalWeight: r.journal_weight ?? journalMaxMarks,
        labAllocatedMarks: r.lab_allocated_marks ?? assignment.max_marks,
        vivaAllocatedMarks: r.viva_allocated_marks ?? 0,
        allocatedTotalMarks: r.allocated_total_marks ?? assignment.max_marks,
        allocatedEarnedMarks: r.allocated_earned_marks ?? 0,
        hasAllocatedViva: Boolean(r.has_allocated_viva),
        codeVerdict: r.code_verdict || 'Pending',
        codeValidationReason: r.code_validation_reason || null,
        suitabilityScore: r.suitability_score ?? 0,
        executionCount: r.execution_count ?? 0,
        executionPenalty: r.execution_penalty ?? 0,
        copyPastePenalty: r.copy_paste_penalty ?? 0,
        finalScore: r.final_score ?? 0
      };
    });

    res.json({ assignment, journalMaxMarks, students });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Faculty: Upload single or bulk Lab Journal / Record Marks (0 - journal_weight marks, e.g. 0-15) for an assignment
apiRouter.post('/faculty/record-marks', authenticateToken, requireFaculty, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const { assignmentId, studentUsn, marks, remarks = '', entries } = req.body;

    if (!assignmentId) {
      return res.status(400).json({ error: 'assignmentId is required.' });
    }

    const assignment = db.prepare('SELECT id, title, journal_weight FROM assignments WHERE id = ?').get(assignmentId) as any;
    if (!assignment) {
      return res.status(404).json({ error: 'Assignment not found.' });
    }

    const journalMaxMarks = Number(assignment.journal_weight ?? DEFAULT_JOURNAL_WEIGHT);

    const itemsToSave: Array<{ studentUsn: string; marks: number; remarks?: string }> = Array.isArray(entries)
      ? entries
      : [{ studentUsn, marks, remarks }];

    if (itemsToSave.length === 0) {
      return res.status(400).json({ error: 'At least one student lab journal mark entry is required.' });
    }

    const now = new Date().toISOString();
    const skipped: string[] = [];
    let updatedCount = 0;

    for (const item of itemsToSave) {
      const cleanUsn = String(item?.studentUsn || '').trim().toUpperCase();
      const numericMarks = Number(item?.marks);

      if (!cleanUsn || !Number.isFinite(numericMarks) || numericMarks < 0 || numericMarks > journalMaxMarks) {
        skipped.push(cleanUsn || 'UNKNOWN');
        continue;
      }

      const studentExists = db.prepare("SELECT usn FROM users WHERE usn = ? AND role = 'student'").get(cleanUsn);
      if (!studentExists) {
        skipped.push(cleanUsn);
        continue;
      }

      const clampedMarks = Math.round(numericMarks * 10) / 10;

      db.prepare(`
        INSERT INTO student_record_marks (id, assignment_id, student_usn, marks, max_marks, remarks, uploaded_by, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(assignment_id, student_usn) DO UPDATE SET
          marks = excluded.marks,
          max_marks = excluded.max_marks,
          remarks = excluded.remarks,
          uploaded_by = excluded.uploaded_by,
          updated_at = excluded.updated_at
      `).run(
        `rec_${assignmentId}_${cleanUsn}`,
        assignmentId,
        cleanUsn,
        clampedMarks,
        journalMaxMarks,
        String(item?.remarks || '').trim(),
        user.facultyId || user.name,
        now
      );

      updatedCount++;
    }

    if (updatedCount === 0) {
      return res.status(400).json({
        error: `No valid lab journal marks were saved. Verify USN exists and marks are between 0 and ${journalMaxMarks}.`
      });
    }

    syncPerformanceAndCounters();
    checkpointDatabase();

    res.json({
      success: true,
      updatedCount,
      skipped,
      journalMaxMarks,
      message: `Saved lab journal marks (out of ${journalMaxMarks}) for ${updatedCount} student${updatedCount === 1 ? '' : 's'}.`
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Faculty: Comprehensive Automatic Performance Overview (Requirement 4A & 4B)
apiRouter.get('/faculty/performance-overview', authenticateToken, requireFaculty, (req, res) => {
  try {
    // Ensure all tables are synced
    syncPerformanceAndCounters();

    // 1. All registered students with performance metrics
    const studentUsers = db.prepare(`
      SELECT u.id, u.name, u.usn, u.branch, u.semester, u.email, u.created_at
      FROM users u
      WHERE u.role = 'student'
      ORDER BY u.usn ASC
    `).all() as any[];

    const students = studentUsers.map(st => {
      // Get allocations count
      const allocRow = db.prepare('SELECT COUNT(*) as count FROM assignment_allocations WHERE student_usn = ?').get(st.usn) as { count: number };
      const assignedCount = allocRow?.count || 0;

      // Get evaluations
      const evals = db.prepare('SELECT * FROM student_performance_evaluations WHERE student_usn = ?').all(st.usn) as any[];
      const completedCount = evals.filter(e => e.status === 'Submitted').length;
      const completionPercentage = assignedCount > 0 ? Math.round((completedCount / assignedCount) * 100) : 0;

      const totalExecutions = evals.reduce((sum, e) => sum + (e.execution_count || 0), 0);
      const totalPenalty = evals.reduce((sum, e) => sum + (e.execution_penalty || 0), 0);
      const avgSlotAttendance = evals.length > 0 ? Math.round(evals.reduce((sum, e) => sum + (e.slot_attendance_marks || 0), 0) / evals.length) : 0;
      const avgRecordMarks = evals.length > 0 ? Math.round((evals.reduce((sum, e) => sum + (e.record_marks || 0), 0) / evals.length) * 10) / 10 : 0;
      const avgConductionMarks = evals.length > 0 ? Math.round((evals.reduce((sum, e) => sum + (e.conduction_marks || 0), 0) / evals.length) * 10) / 10 : 0;
      const avgQuizMarks = evals.length > 0 ? Math.round((evals.reduce((sum, e) => sum + (e.quiz_marks || 0), 0) / evals.length) * 10) / 10 : 0;
      const avgExecutionWeight = evals.length > 0 ? Math.round(evals.reduce((sum, e) => sum + (e.execution_weight || DEFAULT_EXECUTION_WEIGHT), 0) / evals.length) : DEFAULT_EXECUTION_WEIGHT;
      const avgVivaWeight = evals.length > 0 ? Math.round(evals.reduce((sum, e) => sum + (e.viva_weight || DEFAULT_VIVA_WEIGHT), 0) / evals.length) : DEFAULT_VIVA_WEIGHT;
      const avgJournalWeight = evals.length > 0 ? Math.round(evals.reduce((sum, e) => sum + (e.journal_weight || DEFAULT_JOURNAL_WEIGHT), 0) / evals.length) : DEFAULT_JOURNAL_WEIGHT;
      const totalAllocatedPool = evals.length > 0 ? Math.round((evals.reduce((sum, e) => sum + (e.allocated_total_marks || 0), 0) / evals.length) * 10) / 10 : 0;
      const totalAllocatedEarned = evals.length > 0 ? Math.round((evals.reduce((sum, e) => sum + (e.allocated_earned_marks || 0), 0) / evals.length) * 10) / 10 : 0;
      const hasAllocatedViva = evals.some(e => Boolean(e.has_allocated_viva));
      const copyPasteViolations = evals.filter(e => (e.copy_paste_penalty || 0) > 0 || e.flagged_suspicious).length;
      const avgFinalScore = evals.length > 0 ? Math.round(evals.reduce((sum, e) => sum + (e.final_score || 0), 0) / evals.length) : 0;

      // Activity time
      const actRow = db.prepare('SELECT SUM(active_seconds) as total_active, SUM(idle_seconds) as total_idle FROM activity_sessions WHERE student_usn = ?').get(st.usn) as any;
      const activeSeconds = actRow?.total_active || 0;
      const idleSeconds = actRow?.total_idle || 0;

      // Latest submission timestamp
      const subRow = db.prepare('SELECT MAX(submitted_at) as last_sub FROM submissions WHERE student_usn = ?').get(st.usn) as any;
      const latestSubmissionTime = subRow?.last_sub || null;

      return {
        name: st.name,
        usn: st.usn,
        branch: st.branch,
        semester: st.semester,
        assignedCount,
        completedCount,
        completionPercentage,
        slotAttendanceMarks: avgSlotAttendance,
        recordMarks: avgRecordMarks,
        conductionMarks: avgConductionMarks,
        quizMarks: avgQuizMarks,
        executionWeight: avgExecutionWeight,
        vivaWeight: avgVivaWeight,
        journalWeight: avgJournalWeight,
        allocatedTotalMarks: totalAllocatedPool,
        allocatedEarnedMarks: totalAllocatedEarned,
        hasAllocatedViva,
        copyPasteViolations,
        codeCorrectnessMarks: avgConductionMarks,
        totalExecutions,
        executionPenaltyMarksDeducted: totalPenalty,
        activeSeconds,
        idleSeconds,
        submissionTimestamp: latestSubmissionTime,
        finalCalculatedMarks: avgFinalScore,
        evaluations: evals
      };
    });

    // 2. All Published Lab Programs Monitoring (Requirement 4B)
    const assignmentsList = db.prepare(`
      SELECT a.*, 
        (SELECT COUNT(*) FROM assignment_allocations WHERE assignment_id = a.id) as allocated_count,
        (SELECT COUNT(*) FROM submissions WHERE assignment_id = a.id) as submitted_count
      FROM assignments a
      ORDER BY a.lab_number ASC
    `).all() as any[];

    const assignmentsMonitoring = assignmentsList.map(a => {
      const allocatedCount = a.allocated_count || 0;
      const submittedCount = a.submitted_count || 0;
      const pendingCount = Math.max(0, allocatedCount - submittedCount);

      // Student details for this assignment
      const studentDetails = db.prepare(`
        SELECT aa.student_usn, u.name as student_name,
               ec.total_executions, ec.execution_penalty,
               s.status as submission_status, s.submitted_at, s.marks_obtained, s.execution_result, s.code, s.language,
               s.code_verdict as submission_verdict, s.suitability_score as submission_suitability, s.validation_reason as submission_validation_reason,
               spe.slot_attendance_marks, spe.record_marks, spe.conduction_marks, spe.quiz_marks, spe.copy_paste_penalty,
               spe.execution_weight, spe.viva_weight, spe.journal_weight,
               spe.lab_allocated_marks, spe.viva_allocated_marks, spe.allocated_total_marks, spe.allocated_earned_marks, spe.has_allocated_viva,
               spe.code_verdict, spe.code_validation_reason, spe.suitability_score,
               spe.code_correctness_marks, spe.completion_marks, spe.activity_effort_marks,
               spe.timely_submission_marks, spe.originality_marks, spe.base_score, spe.final_score
        FROM assignment_allocations aa
        JOIN users u ON aa.student_usn = u.usn
        LEFT JOIN assignment_execution_counters ec ON aa.assignment_id = ec.assignment_id AND aa.student_usn = ec.student_usn
        LEFT JOIN submissions s ON aa.assignment_id = s.assignment_id AND aa.student_usn = s.student_usn
        LEFT JOIN student_performance_evaluations spe ON aa.assignment_id = spe.assignment_id AND aa.student_usn = spe.student_usn
        WHERE aa.assignment_id = ?
        ORDER BY aa.student_usn ASC
      `).all(a.id);

      return {
        id: a.id,
        labNumber: a.lab_number,
        title: a.title,
        subject: a.subject,
        dueDate: a.due_date,
        maxMarks: a.max_marks,
        executionWeight: a.execution_weight ?? DEFAULT_EXECUTION_WEIGHT,
        vivaWeight: a.viva_weight ?? DEFAULT_VIVA_WEIGHT,
        journalWeight: a.journal_weight ?? DEFAULT_JOURNAL_WEIGHT,
        allocatedCount,
        submittedCount,
        pendingCount,
        studentDetails
      };
    });

    res.json({
      students,
      assignmentsMonitoring
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Faculty: Individual Student Performance Report by USN (Requirement 4C)
apiRouter.get('/faculty/student-report/:usn', authenticateToken, requireFaculty, (req, res) => {
  try {
    const { usn } = req.params;
    const cleanUsn = usn.trim().toUpperCase();

    syncPerformanceAndCounters();

    const student = db.prepare(`
      SELECT id, name, usn, username, email, branch, semester, created_at
      FROM users
      WHERE usn = ? AND role = 'student'
    `).get(cleanUsn) as any;

    if (!student) {
      return res.status(404).json({ error: `Student with USN ${cleanUsn} not found.` });
    }

    // 1. Detailed assignment-wise marks breakdown
    const assignmentEvaluations = db.prepare(`
      SELECT spe.*, a.lab_number, a.title, a.subject, a.due_date, a.max_marks,
             s.submitted_at, s.status as submission_status, s.marks_obtained as faculty_marks, s.feedback as faculty_feedback,
             s.language, s.execution_result
      FROM student_performance_evaluations spe
      JOIN assignments a ON spe.assignment_id = a.id
      LEFT JOIN submissions s ON spe.assignment_id = s.assignment_id AND spe.student_usn = s.student_usn
      WHERE spe.student_usn = ?
      ORDER BY a.lab_number ASC
    `).all(cleanUsn) as any[];

    // 2. Activity time
    const actRow = db.prepare(`
      SELECT SUM(active_seconds) as total_active, SUM(idle_seconds) as total_idle
      FROM activity_sessions WHERE student_usn = ?
    `).get(cleanUsn) as any;
    const totalActiveSeconds = actRow?.total_active || 0;
    const totalIdleSeconds = actRow?.total_idle || 0;

    // 3. Copy-Paste events log
    const pasteLogs = db.prepare(`
      SELECT p.*, a.title as assignment_title, a.lab_number
      FROM paste_events p
      LEFT JOIN assignments a ON p.assignment_id = a.id
      WHERE p.student_usn = ?
      ORDER BY p.timestamp DESC
    `).all(cleanUsn) as any[];

    // 4. Complete submission history
    const submissionHistory = db.prepare(`
      SELECT s.*, a.title as assignment_title, a.lab_number
      FROM submissions s
      JOIN assignments a ON s.assignment_id = a.id
      WHERE s.student_usn = ?
      ORDER BY s.submitted_at DESC
    `).all(cleanUsn) as any[];

    // 5. Code execution logs
    const executionLogs = db.prepare(`
      SELECT ce.*, a.title as assignment_title, a.lab_number
      FROM code_executions ce
      LEFT JOIN assignments a ON ce.assignment_id = a.id
      WHERE ce.student_usn = ?
      ORDER BY ce.created_at DESC
      LIMIT 30
    `).all(cleanUsn) as any[];

    // Summary calculation
    const totalExecutions = assignmentEvaluations.reduce((acc, ev) => acc + (ev.execution_count || 0), 0);
    const totalPenalty = assignmentEvaluations.reduce((acc, ev) => acc + (ev.execution_penalty || 0), 0);
    const overallScore = assignmentEvaluations.length > 0 
      ? Math.round(assignmentEvaluations.reduce((acc, ev) => acc + (ev.final_score || 0), 0) / assignmentEvaluations.length)
      : 0;

    res.json({
      student,
      overall: {
        overallScore,
        totalAssignments: assignmentEvaluations.length,
        completedAssignments: assignmentEvaluations.filter(e => e.status === 'Submitted').length,
        totalExecutions,
        totalPenaltyDeducted: totalPenalty,
        totalActiveSeconds,
        totalIdleSeconds,
        suspiciousPastesCount: pasteLogs.filter(p => p.flagged_suspicious).length
      },
      assignmentEvaluations,
      pasteLogs,
      submissionHistory,
      executionLogs
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Faculty: Score Export by Branch, Semester, and Batch
apiRouter.get('/faculty/scores-export', authenticateToken, requireFaculty, (req, res) => {
  try {
    syncPerformanceAndCounters();

    const branchFilter = String(req.query.branch || 'all').trim();
    const semesterFilter = String(req.query.semester || 'all').trim();
    const batchFilter = String(req.query.batch || 'all').trim();
    const searchFilter = String(req.query.search || '').trim().toLowerCase();

    const allStudentUsers = db.prepare(`
      SELECT u.id, u.name, u.usn, u.email, u.branch, u.semester, u.batch, u.created_at
      FROM users u
      WHERE u.role = 'student'
      ORDER BY u.branch ASC, u.semester ASC, u.usn ASC
    `).all() as any[];

    const batchSet = new Set<string>(['A', 'B', 'C']);
    const enrichedAll = allStudentUsers.map((st) => {
      const resolvedBatch = resolveStudentBatch(st.usn, st.batch);
      const admissionYearBatch = deriveYearBatchFromUsn(st.usn);
      if (resolvedBatch) batchSet.add(resolvedBatch);
      if (admissionYearBatch) batchSet.add(admissionYearBatch);
      return {
        ...st,
        resolvedBatch,
        admissionYearBatch
      };
    });

    const filteredStudents = enrichedAll.filter((st) => {
      if (branchFilter !== 'all' && st.branch !== branchFilter) return false;
      if (semesterFilter !== 'all' && Number(st.semester) !== Number(semesterFilter)) return false;
      if (batchFilter !== 'all') {
        const target = batchFilter.toUpperCase();
        const matchesExplicit = st.resolvedBatch.toUpperCase() === target;
        const matchesYear = Boolean(st.admissionYearBatch && st.admissionYearBatch.toUpperCase() === target);
        if (!matchesExplicit && !matchesYear) return false;
      }
      if (searchFilter) {
        const matchesSearch =
          (st.name || '').toLowerCase().includes(searchFilter) ||
          (st.usn || '').toLowerCase().includes(searchFilter);
        if (!matchesSearch) return false;
      }
      return true;
    });

    const students = filteredStudents.map((st) => {
      const allocRow = db.prepare('SELECT COUNT(*) as count FROM assignment_allocations WHERE student_usn = ?').get(st.usn) as { count: number };
      const assignedLabs = allocRow?.count || 0;

      const evals = db.prepare('SELECT * FROM student_performance_evaluations WHERE student_usn = ?').all(st.usn) as any[];
      const submittedLabs = evals.filter((e) => e.status === 'Submitted').length;

      const subStats = db.prepare(`
        SELECT
          COUNT(*) as total_subs,
          SUM(CASE WHEN s.status = 'Evaluated' THEN 1 ELSE 0 END) as evaluated_labs,
          SUM(CASE WHEN s.marks_obtained IS NOT NULL THEN s.marks_obtained ELSE 0 END) as total_faculty_marks,
          SUM(CASE WHEN s.marks_obtained IS NOT NULL THEN a.max_marks ELSE 0 END) as max_faculty_marks
        FROM submissions s
        JOIN assignments a ON s.assignment_id = a.id
        WHERE s.student_usn = ?
      `).get(st.usn) as any;

      const totalExecutions = evals.reduce((sum, e) => sum + (e.execution_count || 0), 0);
      const totalPenaltyDeducted = evals.reduce((sum, e) => sum + (e.execution_penalty || 0), 0);
      const avgSlotAttendance = evals.length > 0
        ? Math.round(evals.reduce((sum, e) => sum + (e.slot_attendance_marks || 0), 0) / evals.length)
        : 0;
      const avgRecordMarks = evals.length > 0
        ? Math.round((evals.reduce((sum, e) => sum + (e.record_marks || 0), 0) / evals.length) * 10) / 10
        : 0;
      const avgConductionMarks = evals.length > 0
        ? Math.round((evals.reduce((sum, e) => sum + (e.conduction_marks || 0), 0) / evals.length) * 10) / 10
        : 0;
      const avgEvalQuizMarks = evals.length > 0
        ? Math.round((evals.reduce((sum, e) => sum + (e.quiz_marks || 0), 0) / evals.length) * 10) / 10
        : 0;
      const avgExecutionWeight = evals.length > 0
        ? Math.round(evals.reduce((sum, e) => sum + (e.execution_weight || DEFAULT_EXECUTION_WEIGHT), 0) / evals.length)
        : DEFAULT_EXECUTION_WEIGHT;
      const avgVivaWeight = evals.length > 0
        ? Math.round(evals.reduce((sum, e) => sum + (e.viva_weight || DEFAULT_VIVA_WEIGHT), 0) / evals.length)
        : DEFAULT_VIVA_WEIGHT;
      const avgJournalWeight = evals.length > 0
        ? Math.round(evals.reduce((sum, e) => sum + (e.journal_weight || DEFAULT_JOURNAL_WEIGHT), 0) / evals.length)
        : DEFAULT_JOURNAL_WEIGHT;
      const avgAllocatedTotal = evals.length > 0
        ? Math.round((evals.reduce((sum, e) => sum + (e.allocated_total_marks || 0), 0) / evals.length) * 10) / 10
        : 0;
      const avgAllocatedEarned = evals.length > 0
        ? Math.round((evals.reduce((sum, e) => sum + (e.allocated_earned_marks || 0), 0) / evals.length) * 10) / 10
        : 0;
      const copyPasteViolations = evals.filter((e) => (e.copy_paste_penalty || 0) > 0 || e.flagged_suspicious).length;

      const avgLabScore = evals.length > 0
        ? Math.round(evals.reduce((sum, e) => sum + (e.final_score || 0), 0) / evals.length)
        : 0;

      const quizStats = db.prepare(`
        SELECT COUNT(*) as attempted, COALESCE(SUM(score), 0) as total_score, COALESCE(SUM(total_marks), 0) as max_score
        FROM quiz_attempts
        WHERE student_usn = ?
      `).get(st.usn) as any;

      const quizzesAttempted = quizStats?.attempted || 0;
      const totalQuizScore = quizStats?.total_score || 0;
      const maxQuizScore = quizStats?.max_score || 0;
      const scaledQuizMarks = evals.length > 0
        ? avgEvalQuizMarks
        : (maxQuizScore > 0 ? Math.min(DEFAULT_VIVA_WEIGHT, Math.round((totalQuizScore / maxQuizScore) * DEFAULT_VIVA_WEIGHT * 10) / 10) : 0);

      const overallScore = evals.length > 0
        ? avgLabScore
        : (maxQuizScore > 0 ? Math.round((totalQuizScore / maxQuizScore) * 100) : 0);

      return {
        usn: st.usn,
        name: st.name,
        email: st.email,
        branch: st.branch,
        semester: st.semester,
        batch: st.resolvedBatch,
        admissionYearBatch: st.admissionYearBatch,
        assignedLabs,
        submittedLabs,
        evaluatedLabs: subStats?.evaluated_labs || 0,
        totalExecutions,
        totalPenaltyDeducted,
        slotAttendanceMarks: avgSlotAttendance,
        recordMarks: avgRecordMarks,
        conductionMarks: avgConductionMarks,
        quizMarks: scaledQuizMarks,
        executionWeight: avgExecutionWeight,
        vivaWeight: avgVivaWeight,
        journalWeight: avgJournalWeight,
        allocatedTotalMarks: avgAllocatedTotal,
        allocatedEarnedMarks: avgAllocatedEarned,
        copyPasteViolations,
        avgLabScore,
        totalFacultyMarks: subStats?.total_faculty_marks || 0,
        maxFacultyMarks: subStats?.max_faculty_marks || 0,
        quizzesAttempted,
        totalQuizScore,
        maxQuizScore,
        overallScore
      };
    });

    res.json({
      filters: {
        branch: branchFilter,
        semester: semesterFilter,
        batch: batchFilter
      },
      availableBatches: Array.from(batchSet).sort(),
      students
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});


// Judge0 Configuration management
apiRouter.get('/system/judge0', authenticateToken, requireFaculty, (req, res) => {
  const row = db.prepare('SELECT value FROM system_config WHERE key = ?').get('judge0_config') as any;
  const config = row ? JSON.parse(row.value) : { endpoint: '', apiKey: '', useBuiltinFallback: true };
  res.json({ config: { ...config, apiKey: config.apiKey ? '••••••••' : '' } });
});

apiRouter.post('/system/judge0', authenticateToken, requireFaculty, (req, res) => {
  const { endpoint, apiKey, useBuiltinFallback } = req.body;
  const existingRow = db.prepare('SELECT value FROM system_config WHERE key = ?').get('judge0_config') as any;
  const current = existingRow ? JSON.parse(existingRow.value) : {};

  const updated = {
    endpoint: endpoint || current.endpoint || 'https://judge0-ce.p.rapidapi.com',
    apiKey: apiKey !== undefined ? (apiKey === '••••••••' ? current.apiKey : apiKey) : current.apiKey,
    useBuiltinFallback: useBuiltinFallback !== undefined ? useBuiltinFallback : true
  };

  db.prepare('INSERT OR REPLACE INTO system_config (key, value) VALUES (?, ?)').run('judge0_config', JSON.stringify(updated));
  res.json({ success: true, message: 'Judge0 configuration updated.' });
});

// ==========================================
// 7. ATTENDANCE & SCHEDULED LAB ACCESS LOCK
// ==========================================

apiRouter.get('/attendance/roster', authenticateToken, requireFaculty, (req, res) => {
  try {
    const branch = String(req.query.branch || 'all').trim();
    const semester = String(req.query.semester || 'all').trim();
    const batch = String(req.query.batch || 'all').trim();
    const attendanceDate = String(req.query.date || new Date().toISOString().split('T')[0]).trim();
    const assignmentId = String(req.query.assignmentId || 'SESSION').trim() || 'SESSION';

    let studentSql = `
      SELECT id, name, usn, email, branch, semester, batch
      FROM users
      WHERE role = 'student' AND status = 'active'
    `;
    const studentParams: any[] = [];
    if (branch && branch !== 'all') {
      studentSql += ' AND UPPER(branch) = UPPER(?)';
      studentParams.push(branch);
    }
    if (semester && semester !== 'all') {
      studentSql += ' AND semester = ?';
      studentParams.push(Number(semester));
    }
    studentSql += ' ORDER BY branch ASC, semester ASC, usn ASC';

    const rawStudents = db.prepare(studentSql).all(...studentParams) as Array<{
      id: string;
      name: string;
      usn: string;
      email: string;
      branch: string;
      semester: number;
      batch?: string | null;
    }>;

    const batchSet = new Set<string>(['A', 'B', 'C']);
    const enrichedStudents = rawStudents.map((st) => {
      const resolvedBatch = resolveStudentBatch(st.usn, st.batch);
      const yearBatch = deriveYearBatchFromUsn(st.usn);
      batchSet.add(resolvedBatch);
      if (yearBatch) batchSet.add(yearBatch);
      return { ...st, batch: resolvedBatch, admissionYearBatch: yearBatch };
    });

    const filteredStudents =
      batch && batch.toLowerCase() !== 'all'
        ? enrichedStudents.filter((st) => {
            const target = batch.toUpperCase();
            return st.batch.toUpperCase() === target || (st.admissionYearBatch && st.admissionYearBatch.toUpperCase() === target);
          })
        : enrichedStudents;

    let assignSql = `
      SELECT id, lab_number, title, subject, branch, semester, batch, assigned_date, due_date, slot_start_time, slot_end_time, is_locked
      FROM assignments
      WHERE status = 'published'
    `;
    const assignParams: any[] = [];
    if (branch && branch !== 'all') {
      assignSql += ' AND UPPER(branch) = UPPER(?)';
      assignParams.push(branch);
    }
    if (semester && semester !== 'all') {
      assignSql += ' AND semester = ?';
      assignParams.push(Number(semester));
    }
    if (batch && batch.toLowerCase() !== 'all') {
      assignSql += " AND (LOWER(batch) = 'all' OR UPPER(batch) = UPPER(?))";
      assignParams.push(batch.toUpperCase());
    }
    assignSql += ' ORDER BY assigned_date DESC, lab_number ASC';

    const scheduledAssignments = (db.prepare(assignSql).all(...assignParams) as any[]).map((a) => ({
      ...a,
      is_locked: Boolean(a.is_locked)
    }));

    const selectedAssignment =
      assignmentId !== 'SESSION'
        ? scheduledAssignments.find((a) => a.id === assignmentId) ||
          (() => {
            const row = db
              .prepare(
                'SELECT id, lab_number, title, subject, branch, semester, batch, assigned_date, due_date, slot_start_time, slot_end_time, is_locked FROM assignments WHERE id = ?'
              )
              .get(assignmentId) as any;
            return row ? { ...row, is_locked: Boolean(row.is_locked) } : null;
          })()
        : null;

    const attendanceRows = db
      .prepare(`
        SELECT student_usn, assignment_id, status, lab_locked, remarks, updated_at
        FROM lab_attendance
        WHERE attendance_date = ? AND (assignment_id = ? OR assignment_id = 'SESSION')
      `)
      .all(attendanceDate, assignmentId) as Array<{
      student_usn: string;
      assignment_id: string;
      status: 'Present' | 'Absent';
      lab_locked: number;
      remarks?: string | null;
      updated_at: string;
    }>;

    const specificAttendanceMap = new Map<string, (typeof attendanceRows)[number]>();
    const sessionAttendanceMap = new Map<string, (typeof attendanceRows)[number]>();
    for (const row of attendanceRows) {
      const key = String(row.student_usn || '').trim().toUpperCase();
      if (row.assignment_id === assignmentId && assignmentId !== 'SESSION') {
        specificAttendanceMap.set(key, row);
      } else if (row.assignment_id === 'SESSION') {
        sessionAttendanceMap.set(key, row);
      }
    }

    const approvedAbsenceRows = db
      .prepare(`
        SELECT student_usn, reason, subject_name
        FROM lab_absence_requests
        WHERE lab_session_date = ? AND status = 'Approved'
      `)
      .all(attendanceDate) as Array<{ student_usn: string; reason: string; subject_name: string }>;
    const approvedAbsenceMap = new Map<string, { reason: string; subjectName: string }>();
    for (const r of approvedAbsenceRows) {
      approvedAbsenceMap.set(String(r.student_usn || '').trim().toUpperCase(), {
        reason: r.reason,
        subjectName: r.subject_name
      });
    }

    const students = filteredStudents.map((st) => {
      const key = String(st.usn || '').trim().toUpperCase();
      const rec = specificAttendanceMap.get(key) || sessionAttendanceMap.get(key) || null;
      const absInfo = approvedAbsenceMap.get(key) || null;
      return {
        id: st.id,
        name: st.name,
        usn: st.usn,
        email: st.email,
        branch: st.branch,
        semester: st.semester,
        batch: st.batch,
        status: rec ? rec.status : null,
        labLocked: rec ? Number(rec.lab_locked) === 1 : false,
        remarks: rec?.remarks || '',
        updatedAt: rec?.updated_at || null,
        approvedAbsence: Boolean(absInfo),
        absenceReason: absInfo?.reason || null,
        absenceSubject: absInfo?.subjectName || null
      };
    });

    const allLockSchedules = db
      .prepare(`
        SELECT *
        FROM lab_lock_schedules
        WHERE is_active = 1
        ORDER BY lock_date ASC, slot_start_time ASC
      `)
      .all() as unknown as LabLockScheduleRow[];

    const assignmentLookup = new Map<string, { id: string; lab_number: number; title: string; branch: string; semester: number; batch: string }>();
    for (const a of scheduledAssignments) {
      assignmentLookup.set(a.id, a);
    }
    const allPublishedRows = db
      .prepare('SELECT id, lab_number, title, branch, semester, batch FROM assignments')
      .all() as Array<{ id: string; lab_number: number; title: string; branch: string; semester: number; batch: string }>;
    for (const a of allPublishedRows) {
      if (!assignmentLookup.has(a.id)) assignmentLookup.set(a.id, a);
    }

    const lockSchedules = allLockSchedules
      .filter((rule) => {
        if (assignmentId !== 'SESSION') {
          if (rule.assignment_id === assignmentId) return true;
          if (rule.assignment_id !== 'SESSION') return false;
        }
        const assignMeta = rule.assignment_id !== 'SESSION' ? assignmentLookup.get(rule.assignment_id) : null;
        const effectiveBranch = (rule.branch && rule.branch !== 'all' ? rule.branch : assignMeta?.branch || 'all').toUpperCase();
        const effectiveSem = rule.semester && rule.semester !== 'all' ? rule.semester : assignMeta ? String(assignMeta.semester) : 'all';
        const effectiveBatch = (rule.batch && rule.batch !== 'all' ? rule.batch : assignMeta?.batch || 'all').toUpperCase();

        if (branch && branch !== 'all' && effectiveBranch !== 'ALL' && effectiveBranch !== branch.toUpperCase()) {
          return false;
        }
        if (semester && semester !== 'all' && effectiveSem.toLowerCase() !== 'all' && Number(effectiveSem) !== Number(semester)) {
          return false;
        }
        if (batch && batch.toLowerCase() !== 'all' && effectiveBatch !== 'ALL' && effectiveBatch !== batch.toUpperCase()) {
          return false;
        }
        return true;
      })
      .map((rule) => {
        const assignMeta = rule.assignment_id !== 'SESSION' ? assignmentLookup.get(rule.assignment_id) : null;
        return {
          ...rule,
          is_active: Boolean(rule.is_active),
          isCurrentlyActive: isLockRuleActiveNow(rule),
          assignmentTitle:
            rule.assignment_id === 'SESSION'
              ? 'All Scheduled Labs (Session)'
              : assignMeta
              ? `Lab ${assignMeta.lab_number}: ${assignMeta.title}`
              : 'Scheduled Lab'
        };
      });

    res.json({
      date: attendanceDate,
      assignmentId,
      selectedAssignment,
      scheduledAssignments,
      availableBatches: Array.from(batchSet).sort(),
      students,
      lockSchedules
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.post('/attendance/mark', authenticateToken, requireFaculty, (req, res) => {
  let inTx = false;
  try {
    const user = (req as any).user as SessionData;
    const {
      date,
      assignmentId = 'SESSION',
      lockScheduledLab,
      entries = []
    } = req.body as {
      date?: string;
      assignmentId?: string;
      lockScheduledLab?: boolean;
      entries: Array<{
        studentUsn: string;
        status: 'Present' | 'Absent';
        labLocked?: boolean;
        remarks?: string;
      }>;
    };

    const attendanceDate = String(date || new Date().toISOString().split('T')[0]).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(attendanceDate)) {
      return res.status(400).json({ error: 'Attendance date must be in YYYY-MM-DD format.' });
    }

    const targetAssignmentId = String(assignmentId || 'SESSION').trim() || 'SESSION';
    if (!Array.isArray(entries)) {
      return res.status(400).json({ error: 'Attendance entries array is required.' });
    }

    const now = new Date().toISOString();
    const markedBy = user.facultyId || user.userId;
    const affectedStudentIds: string[] = [];

    db.exec('BEGIN IMMEDIATE');
    inTx = true;

    const upsertStmt = db.prepare(`
      INSERT INTO lab_attendance (
        id, attendance_date, branch, semester, batch, assignment_id,
        student_id, student_usn, student_name, status, lab_locked, marked_by, remarks, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(student_usn, attendance_date, assignment_id) DO UPDATE SET
        branch = excluded.branch,
        semester = excluded.semester,
        batch = excluded.batch,
        student_id = excluded.student_id,
        student_name = excluded.student_name,
        status = excluded.status,
        lab_locked = excluded.lab_locked,
        marked_by = excluded.marked_by,
        remarks = excluded.remarks,
        updated_at = excluded.updated_at
    `);

    let savedCount = 0;
    for (const entry of entries) {
      const cleanUsn = String(entry?.studentUsn || '').trim().toUpperCase();
      if (!cleanUsn) continue;
      if (entry.status !== 'Present' && entry.status !== 'Absent') {
        throw new Error(`Invalid attendance status for ${cleanUsn}. Expected Present or Absent.`);
      }

      const st = db
        .prepare("SELECT id, name, usn, branch, semester, batch FROM users WHERE UPPER(usn) = ? AND role = 'student'")
        .get(cleanUsn) as { id: string; name: string; usn: string; branch: string; semester: number; batch?: string | null } | undefined;

      if (!st) continue;

      // Lock ONLY when student is marked Absent (Present students can never be locked)
      const effectiveLocked =
        entry.status === 'Absent'
          ? entry.labLocked === false
            ? 0
            : 1
          : 0;

      const resolvedBatch = resolveStudentBatch(st.usn, st.batch);
      const recordId = `att_${attendanceDate}_${targetAssignmentId}_${cleanUsn}`;

      upsertStmt.run(
        recordId,
        attendanceDate,
        st.branch || 'ISE',
        Number(st.semester || 1),
        resolvedBatch,
        targetAssignmentId,
        st.id,
        cleanUsn,
        st.name,
        entry.status,
        effectiveLocked,
        markedBy,
        entry.remarks ? String(entry.remarks).trim() : '',
        now
      );

      affectedStudentIds.push(st.id);
      savedCount += 1;
    }

    if (targetAssignmentId !== 'SESSION' && typeof lockScheduledLab === 'boolean') {
      db.prepare(`
        UPDATE assignments
        SET is_locked = ?, locked_by = ?, locked_at = ?
        WHERE id = ?
      `).run(lockScheduledLab ? 1 : 0, lockScheduledLab ? markedBy : null, lockScheduledLab ? now : null, targetAssignmentId);

      const allocRows = db
        .prepare('SELECT student_usn FROM assignment_allocations WHERE assignment_id = ?')
        .all(targetAssignmentId) as Array<{ student_usn: string }>;
      if (allocRows.length > 0) {
        const allStudents = db.prepare("SELECT id, usn FROM users WHERE role = 'student'").all() as Array<{ id: string; usn: string }>;
        const usnSet = new Set(allocRows.map((a) => String(a.student_usn || '').trim().toUpperCase()));
        for (const s of allStudents) {
          if (usnSet.has(String(s.usn || '').trim().toUpperCase())) {
            affectedStudentIds.push(s.id);
          }
        }
      }
    }

    db.exec('COMMIT');
    inTx = false;
    checkpointDatabase();

    pushRealtimeEvent(affectedStudentIds, {
      type: 'lab:access_updated',
      date: attendanceDate,
      assignmentId: targetAssignmentId
    });

    res.json({
      success: true,
      savedCount,
      message: `Saved attendance for ${savedCount} student${savedCount === 1 ? '' : 's'} and updated lab access locks.`
    });
  } catch (err: any) {
    if (inTx) {
      try { db.exec('ROLLBACK'); } catch {}
    }
    res.status(500).json({ error: err.message });
  }
});

function findAffectedStudentIdsForLockRule(rule: {
  assignment_id: string;
  branch: string;
  semester: string;
  batch: string;
}): string[] {
  const affectedIds: string[] = [];
  const cleanBatch = String(rule.batch || 'all').trim().toUpperCase();

  if (rule.assignment_id && rule.assignment_id !== 'SESSION') {
    const allocRows = db
      .prepare('SELECT student_usn FROM assignment_allocations WHERE assignment_id = ?')
      .all(rule.assignment_id) as Array<{ student_usn: string }>;
    const usnSet = new Set(allocRows.map((a) => String(a.student_usn || '').trim().toUpperCase()));
    if (usnSet.size === 0) return affectedIds;

    const students = db
      .prepare("SELECT id, usn, batch FROM users WHERE role = 'student' AND status = 'active'")
      .all() as Array<{ id: string; usn: string; batch?: string | null }>;

    for (const s of students) {
      const upperUsn = String(s.usn || '').trim().toUpperCase();
      if (!usnSet.has(upperUsn)) continue;
      if (cleanBatch !== 'ALL') {
        const resolved = resolveStudentBatch(s.usn, s.batch).toUpperCase();
        const yearBatch = deriveYearBatchFromUsn(s.usn)?.toUpperCase();
        if (resolved !== cleanBatch && yearBatch !== cleanBatch) continue;
      }
      affectedIds.push(s.id);
    }
    return affectedIds;
  }

  let sql = "SELECT id, usn, batch FROM users WHERE role = 'student' AND status = 'active'";
  const params: any[] = [];
  if (rule.branch && rule.branch.toLowerCase() !== 'all') {
    sql += ' AND UPPER(branch) = UPPER(?)';
    params.push(rule.branch);
  }
  if (rule.semester && rule.semester.toLowerCase() !== 'all') {
    sql += ' AND semester = ?';
    params.push(Number(rule.semester));
  }
  const students = db.prepare(sql).all(...params) as Array<{ id: string; usn: string; batch?: string | null }>;
  for (const s of students) {
    if (cleanBatch !== 'ALL') {
      const resolved = resolveStudentBatch(s.usn, s.batch).toUpperCase();
      const yearBatch = deriveYearBatchFromUsn(s.usn)?.toUpperCase();
      if (resolved !== cleanBatch && yearBatch !== cleanBatch) continue;
    }
    affectedIds.push(s.id);
  }
  return affectedIds;
}

apiRouter.post('/attendance/lock-schedule', authenticateToken, requireFaculty, (req, res) => {
  try {
    const user = (req as any).user as SessionData;
    const {
      assignmentId = 'SESSION',
      branch = 'all',
      semester = 'all',
      batch = 'all',
      lockDate,
      slotStartTime,
      slotEndTime,
      timezoneOffset = 0,
      reason = ''
    } = req.body as {
      assignmentId?: string;
      branch?: string;
      semester?: string | number;
      batch?: string;
      lockDate?: string;
      slotStartTime?: string;
      slotEndTime?: string;
      timezoneOffset?: number;
      reason?: string;
    };

    const cleanDate = String(lockDate || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      return res.status(400).json({ error: 'Lock date must be in YYYY-MM-DD format.' });
    }

    const normStart = normalizeTime24(slotStartTime, '');
    const normEnd = normalizeTime24(slotEndTime, '');
    if (!normStart || !normEnd) {
      return res.status(400).json({ error: 'Valid 24-hour slot start and end times (HH:mm) are required.' });
    }
    if (normStart === normEnd) {
      return res.status(400).json({ error: 'Slot start time and end time cannot be identical.' });
    }

    const targetAssignmentId = String(assignmentId || 'SESSION').trim() || 'SESSION';
    let targetAssignmentMeta: { id: string; lab_number: number; title: string; branch: string; semester: number; batch: string } | null = null;
    if (targetAssignmentId !== 'SESSION') {
      targetAssignmentMeta = db
        .prepare('SELECT id, lab_number, title, branch, semester, batch FROM assignments WHERE id = ?')
        .get(targetAssignmentId) as any;
      if (!targetAssignmentMeta) {
        return res.status(404).json({ error: 'Selected scheduled lab session was not found.' });
      }
    }

    const cleanBranch = String(branch || targetAssignmentMeta?.branch || 'all').trim() || 'all';
    const cleanSemester =
      semester !== undefined && semester !== null && String(semester).trim() !== ''
        ? String(semester).trim()
        : targetAssignmentMeta
        ? String(targetAssignmentMeta.semester)
        : 'all';
    const cleanBatch = String(batch || 'all').trim() || 'all';
    const cleanOffset = Number.isFinite(Number(timezoneOffset)) ? Number(timezoneOffset) : 0;
    const cleanReason = String(reason || '').trim();
    const id = `lck_${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const createdBy = user.facultyId || user.userId;

    db.prepare(`
      INSERT INTO lab_lock_schedules (
        id, assignment_id, branch, semester, batch, lock_date,
        slot_start_time, slot_end_time, timezone_offset, reason, is_active, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(
      id,
      targetAssignmentId,
      cleanBranch,
      cleanSemester,
      cleanBatch,
      cleanDate,
      normStart,
      normEnd,
      cleanOffset,
      cleanReason,
      createdBy,
      now
    );

    checkpointDatabase();

    const createdRow = db.prepare('SELECT * FROM lab_lock_schedules WHERE id = ?').get(id) as unknown as LabLockScheduleRow;
    const affectedStudentIds = findAffectedStudentIdsForLockRule(createdRow);

    pushRealtimeEvent(affectedStudentIds, {
      type: 'lab:access_updated',
      assignmentId: targetAssignmentId,
      lockDate: cleanDate
    });

    res.status(201).json({
      success: true,
      schedule: {
        ...createdRow,
        is_active: Boolean(createdRow.is_active),
        isCurrentlyActive: isLockRuleActiveNow(createdRow),
        assignmentTitle: targetAssignmentMeta
          ? `Lab ${targetAssignmentMeta.lab_number}: ${targetAssignmentMeta.title}`
          : 'All Scheduled Labs (Session)'
      },
      message: `Scheduled lab lock set for ${cleanDate} (${normStart} – ${normEnd} 24h).`
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.delete('/attendance/lock-schedule/:id', authenticateToken, requireFaculty, (req, res) => {
  try {
    const { id } = req.params;
    const existing = db.prepare('SELECT * FROM lab_lock_schedules WHERE id = ?').get(id) as unknown as LabLockScheduleRow | undefined;
    if (!existing) {
      return res.status(404).json({ error: 'Scheduled lock slot not found.' });
    }

    db.prepare('DELETE FROM lab_lock_schedules WHERE id = ?').run(id);
    checkpointDatabase();

    const affectedStudentIds = findAffectedStudentIdsForLockRule(existing);
    pushRealtimeEvent(affectedStudentIds, {
      type: 'lab:access_updated',
      assignmentId: existing.assignment_id,
      lockDate: existing.lock_date
    });

    res.json({
      success: true,
      message: `Removed scheduled lock for ${existing.lock_date} (${existing.slot_start_time} – ${existing.slot_end_time}).`
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Lab Absence Permission & Real-Time Notifications routes
apiRouter.use(labAbsenceRouter);

// JSON 404 fallback for unmatched /api routes (prevents SPA HTML responses on API calls)
apiRouter.use((_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// JSON error middleware for body-parser/Express errors on /api routes
apiRouter.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  const status = typeof err?.status === 'number' ? err.status : typeof err?.statusCode === 'number' ? err.statusCode : 500;
  res.status(status).json({
    error: err?.message || 'Unexpected server error.'
  });
});

