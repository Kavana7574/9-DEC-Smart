import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Stable project-root database path independent of terminal's current working directory
export const DB_PATH = path.resolve(__dirname, '..', 'smartlab.db');
export const db = new DatabaseSync(DB_PATH);

// Configure SQLite for permanent single-file durability across restarts and shutdowns
db.exec(`
  PRAGMA journal_mode = DELETE;
  PRAGMA synchronous = FULL;
  PRAGMA busy_timeout = 5000;
`);

export function checkpointDatabase() {
  // Single-file DELETE journal mode commits directly to smartlab.db on every transaction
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

export const DEFAULT_EXECUTION_WEIGHT = 65;
export const DEFAULT_VIVA_WEIGHT = 20;
export const DEFAULT_JOURNAL_WEIGHT = 15;

export function normalizeDistributionWeights(
  execWeight?: number | string | null,
  vivaWeight?: number | string | null,
  journalWeight?: number | string | null
): {
  executionWeight: number;
  vivaWeight: number;
  journalWeight: number;
  valid: boolean;
  error?: string;
} {
  const hasAny = execWeight !== undefined || vivaWeight !== undefined || journalWeight !== undefined;
  if (!hasAny || (execWeight === null && vivaWeight === null && journalWeight === null)) {
    return {
      executionWeight: DEFAULT_EXECUTION_WEIGHT,
      vivaWeight: DEFAULT_VIVA_WEIGHT,
      journalWeight: DEFAULT_JOURNAL_WEIGHT,
      valid: true
    };
  }
  const e = Math.round(Number(execWeight ?? DEFAULT_EXECUTION_WEIGHT));
  const v = Math.round(Number(vivaWeight ?? DEFAULT_VIVA_WEIGHT));
  const j = Math.round(Number(journalWeight ?? DEFAULT_JOURNAL_WEIGHT));

  if (!Number.isFinite(e) || e < 60 || e > 70) {
    return {
      executionWeight: DEFAULT_EXECUTION_WEIGHT,
      vivaWeight: DEFAULT_VIVA_WEIGHT,
      journalWeight: DEFAULT_JOURNAL_WEIGHT,
      valid: false,
      error: 'Hands-on Execution weightage must be between 60% and 70%.'
    };
  }
  if (!Number.isFinite(v) || v < 15 || v > 20) {
    return {
      executionWeight: DEFAULT_EXECUTION_WEIGHT,
      vivaWeight: DEFAULT_VIVA_WEIGHT,
      journalWeight: DEFAULT_JOURNAL_WEIGHT,
      valid: false,
      error: 'Viva-Voce / Quiz weightage must be between 15% and 20%.'
    };
  }
  if (!Number.isFinite(j) || j < 10 || j > 15) {
    return {
      executionWeight: DEFAULT_EXECUTION_WEIGHT,
      vivaWeight: DEFAULT_VIVA_WEIGHT,
      journalWeight: DEFAULT_JOURNAL_WEIGHT,
      valid: false,
      error: 'Lab Journal weightage must be between 10% and 15%.'
    };
  }
  if (e + v + j !== 100) {
    return {
      executionWeight: DEFAULT_EXECUTION_WEIGHT,
      vivaWeight: DEFAULT_VIVA_WEIGHT,
      journalWeight: DEFAULT_JOURNAL_WEIGHT,
      valid: false,
      error: `Distribution weights must add up to 100% (currently ${e + v + j}%).`
    };
  }

  return { executionWeight: e, vivaWeight: v, journalWeight: j, valid: true };
}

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
      execution_weight INTEGER NOT NULL DEFAULT 65,
      viva_weight INTEGER NOT NULL DEFAULT 20,
      journal_weight INTEGER NOT NULL DEFAULT 15,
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
      execution_weight INTEGER NOT NULL DEFAULT 65,
      viva_weight INTEGER NOT NULL DEFAULT 20,
      journal_weight INTEGER NOT NULL DEFAULT 15,
      lab_allocated_marks REAL NOT NULL DEFAULT 20,
      viva_allocated_marks REAL NOT NULL DEFAULT 0,
      allocated_total_marks REAL NOT NULL DEFAULT 20,
      allocated_earned_marks REAL NOT NULL DEFAULT 0,
      has_allocated_viva INTEGER NOT NULL DEFAULT 0,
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
      max_marks REAL NOT NULL DEFAULT 15,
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
      question_link TEXT,
      branch TEXT NOT NULL,
      semester INTEGER NOT NULL,
      batch TEXT NOT NULL DEFAULT 'all',
      allocation_type TEXT NOT NULL,
      total_marks INTEGER NOT NULL,
      marks_per_question INTEGER NOT NULL,
      duration_minutes INTEGER NOT NULL,
      assigned_date TEXT,
      due_date TEXT,
      slot_start_time TEXT DEFAULT '00:00',
      slot_end_time TEXT DEFAULT '23:59',
      slot_timezone_offset INTEGER DEFAULT 0,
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

    CREATE TABLE IF NOT EXISTS lab_absence_requests (
      id TEXT PRIMARY KEY,
      student_id TEXT NOT NULL,
      student_usn TEXT NOT NULL,
      student_name TEXT NOT NULL,
      department TEXT NOT NULL,
      branch TEXT NOT NULL,
      semester INTEGER NOT NULL,
      batch TEXT NOT NULL,
      subject_id TEXT,
      subject_name TEXT NOT NULL,
      lab_session_date TEXT NOT NULL,
      lab_start_time TEXT NOT NULL,
      lab_end_time TEXT NOT NULL,
      reason TEXT NOT NULL,
      supporting_document_url TEXT,
      supporting_document_name TEXT,
      status TEXT NOT NULL DEFAULT 'Pending',
      faculty_id TEXT,
      faculty_name TEXT,
      faculty_comment TEXT,
      decided_by_faculty_id TEXT,
      decided_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      recipient_id TEXT NOT NULL,
      recipient_role TEXT NOT NULL,
      request_id TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS lab_attendance (
      id TEXT PRIMARY KEY,
      attendance_date TEXT NOT NULL,
      branch TEXT NOT NULL,
      semester INTEGER NOT NULL,
      batch TEXT NOT NULL,
      assignment_id TEXT NOT NULL DEFAULT 'SESSION',
      student_id TEXT,
      student_usn TEXT NOT NULL,
      student_name TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('Present', 'Absent')),
      lab_locked INTEGER NOT NULL DEFAULT 0,
      marked_by TEXT,
      remarks TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE(student_usn, attendance_date, assignment_id)
    );

    CREATE TABLE IF NOT EXISTS lab_lock_schedules (
      id TEXT PRIMARY KEY,
      assignment_id TEXT NOT NULL DEFAULT 'SESSION',
      branch TEXT NOT NULL DEFAULT 'all',
      semester TEXT NOT NULL DEFAULT 'all',
      batch TEXT NOT NULL DEFAULT 'all',
      lock_date TEXT NOT NULL,
      slot_start_time TEXT NOT NULL,
      slot_end_time TEXT NOT NULL,
      timezone_offset INTEGER NOT NULL DEFAULT 0,
      reason TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS absence_makeup_allocations (
      id TEXT PRIMARY KEY,
      student_usn TEXT NOT NULL,
      absence_request_id TEXT,
      attendance_id TEXT,
      item_type TEXT NOT NULL CHECK(item_type IN ('lab', 'quiz')),
      item_id TEXT NOT NULL,
      absence_date TEXT,
      subject_name TEXT,
      faculty_id TEXT,
      faculty_name TEXT,
      note TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(student_usn, item_type, item_id)
    );

    CREATE INDEX IF NOT EXISTS idx_users_usn ON users(usn);
    CREATE INDEX IF NOT EXISTS idx_users_faculty_id ON users(faculty_id);
    CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);
    CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
    CREATE INDEX IF NOT EXISTS idx_face_templates_usn ON face_templates(usn);
    CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_absence_student_id ON lab_absence_requests(student_id);
    CREATE INDEX IF NOT EXISTS idx_absence_status ON lab_absence_requests(status);
    CREATE INDEX IF NOT EXISTS idx_absence_branch_sem ON lab_absence_requests(branch, semester, batch);
    CREATE INDEX IF NOT EXISTS idx_notifications_recipient ON notifications(recipient_id, is_read, created_at);
    CREATE INDEX IF NOT EXISTS idx_lab_attendance_cohort ON lab_attendance(attendance_date, branch, semester, batch);
    CREATE INDEX IF NOT EXISTS idx_lab_attendance_student ON lab_attendance(student_usn, attendance_date);
    CREATE INDEX IF NOT EXISTS idx_lab_lock_sched_lookup ON lab_lock_schedules(is_active, lock_date, assignment_id);
    CREATE INDEX IF NOT EXISTS idx_absence_makeup_student ON absence_makeup_allocations(student_usn, created_at);
    CREATE INDEX IF NOT EXISTS idx_absence_makeup_item ON absence_makeup_allocations(item_type, item_id);
  `);

  // Safe schema migration: ensure any missing columns are added without touching existing data
  ensureUsersColumns();
  ensureAssignmentsColumns();
  ensureSubmissionsColumns();
  ensureCodeExecutionsColumns();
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
  if (!colNames.has('execution_weight')) {
    db.exec(`ALTER TABLE assignments ADD COLUMN execution_weight INTEGER NOT NULL DEFAULT 65;`);
  }
  if (!colNames.has('viva_weight')) {
    db.exec(`ALTER TABLE assignments ADD COLUMN viva_weight INTEGER NOT NULL DEFAULT 20;`);
  }
  if (!colNames.has('journal_weight')) {
    db.exec(`ALTER TABLE assignments ADD COLUMN journal_weight INTEGER NOT NULL DEFAULT 15;`);
  }
  if (!colNames.has('sample_input')) {
    db.exec(`ALTER TABLE assignments ADD COLUMN sample_input TEXT;`);
  }
  if (!colNames.has('expected_output')) {
    db.exec(`ALTER TABLE assignments ADD COLUMN expected_output TEXT;`);
  }
  if (!colNames.has('is_locked')) {
    db.exec(`ALTER TABLE assignments ADD COLUMN is_locked INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!colNames.has('locked_by')) {
    db.exec(`ALTER TABLE assignments ADD COLUMN locked_by TEXT;`);
  }
  if (!colNames.has('locked_at')) {
    db.exec(`ALTER TABLE assignments ADD COLUMN locked_at TEXT;`);
  }
}

function ensureSubmissionsColumns() {
  const cols = db.prepare('PRAGMA table_info(submissions)').all() as Array<{ name: string }>;
  const colNames = new Set(cols.map((c) => c.name));
  if (!colNames.has('code_verdict')) {
    db.exec(`ALTER TABLE submissions ADD COLUMN code_verdict TEXT DEFAULT 'Pending';`);
  }
  if (!colNames.has('suitability_score')) {
    db.exec(`ALTER TABLE submissions ADD COLUMN suitability_score REAL DEFAULT 0;`);
  }
  if (!colNames.has('validation_reason')) {
    db.exec(`ALTER TABLE submissions ADD COLUMN validation_reason TEXT;`);
  }
}

function ensureCodeExecutionsColumns() {
  const cols = db.prepare('PRAGMA table_info(code_executions)').all() as Array<{ name: string }>;
  const colNames = new Set(cols.map((c) => c.name));
  if (!colNames.has('verdict')) {
    db.exec(`ALTER TABLE code_executions ADD COLUMN verdict TEXT;`);
  }
  if (!colNames.has('suitability_score')) {
    db.exec(`ALTER TABLE code_executions ADD COLUMN suitability_score REAL;`);
  }
  if (!colNames.has('validation_reason')) {
    db.exec(`ALTER TABLE code_executions ADD COLUMN validation_reason TEXT;`);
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
  if (!colNames.has('execution_weight')) {
    db.exec(`ALTER TABLE student_performance_evaluations ADD COLUMN execution_weight INTEGER NOT NULL DEFAULT 65;`);
  }
  if (!colNames.has('viva_weight')) {
    db.exec(`ALTER TABLE student_performance_evaluations ADD COLUMN viva_weight INTEGER NOT NULL DEFAULT 20;`);
  }
  if (!colNames.has('journal_weight')) {
    db.exec(`ALTER TABLE student_performance_evaluations ADD COLUMN journal_weight INTEGER NOT NULL DEFAULT 15;`);
  }
  if (!colNames.has('lab_allocated_marks')) {
    db.exec(`ALTER TABLE student_performance_evaluations ADD COLUMN lab_allocated_marks REAL NOT NULL DEFAULT 20;`);
  }
  if (!colNames.has('viva_allocated_marks')) {
    db.exec(`ALTER TABLE student_performance_evaluations ADD COLUMN viva_allocated_marks REAL NOT NULL DEFAULT 0;`);
  }
  if (!colNames.has('allocated_total_marks')) {
    db.exec(`ALTER TABLE student_performance_evaluations ADD COLUMN allocated_total_marks REAL NOT NULL DEFAULT 20;`);
  }
  if (!colNames.has('allocated_earned_marks')) {
    db.exec(`ALTER TABLE student_performance_evaluations ADD COLUMN allocated_earned_marks REAL NOT NULL DEFAULT 0;`);
  }
  if (!colNames.has('has_allocated_viva')) {
    db.exec(`ALTER TABLE student_performance_evaluations ADD COLUMN has_allocated_viva INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!colNames.has('code_verdict')) {
    db.exec(`ALTER TABLE student_performance_evaluations ADD COLUMN code_verdict TEXT DEFAULT 'Pending';`);
  }
  if (!colNames.has('code_validation_reason')) {
    db.exec(`ALTER TABLE student_performance_evaluations ADD COLUMN code_validation_reason TEXT;`);
  }
  if (!colNames.has('suitability_score')) {
    db.exec(`ALTER TABLE student_performance_evaluations ADD COLUMN suitability_score REAL NOT NULL DEFAULT 0;`);
  }

  const recCols = db.prepare('PRAGMA table_info(student_record_marks)').all() as Array<{ name: string }>;
  const recColNames = new Set(recCols.map((c) => c.name));
  if (!recColNames.has('max_marks')) {
    db.exec(`ALTER TABLE student_record_marks ADD COLUMN max_marks REAL NOT NULL DEFAULT 15;`);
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
  if (!quizColNames.has('assigned_date')) {
    db.exec(`ALTER TABLE quizzes ADD COLUMN assigned_date TEXT;`);
  }
  if (!quizColNames.has('due_date')) {
    db.exec(`ALTER TABLE quizzes ADD COLUMN due_date TEXT;`);
  }
  if (!quizColNames.has('slot_start_time')) {
    db.exec(`ALTER TABLE quizzes ADD COLUMN slot_start_time TEXT DEFAULT '00:00';`);
  }
  if (!quizColNames.has('slot_end_time')) {
    db.exec(`ALTER TABLE quizzes ADD COLUMN slot_end_time TEXT DEFAULT '23:59';`);
  }
  if (!quizColNames.has('slot_timezone_offset')) {
    db.exec(`ALTER TABLE quizzes ADD COLUMN slot_timezone_offset INTEGER DEFAULT 0;`);
  }
  if (!quizColNames.has('is_started')) {
    db.exec(`ALTER TABLE quizzes ADD COLUMN is_started INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!quizColNames.has('started_by')) {
    db.exec(`ALTER TABLE quizzes ADD COLUMN started_by TEXT;`);
  }
  if (!quizColNames.has('started_at')) {
    db.exec(`ALTER TABLE quizzes ADD COLUMN started_at TEXT;`);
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

export interface LabLockScheduleRow {
  id: string;
  assignment_id: string;
  branch: string;
  semester: string;
  batch: string;
  lock_date: string;
  slot_start_time: string;
  slot_end_time: string;
  timezone_offset: number;
  reason?: string | null;
  is_active: number;
  created_by?: string | null;
  created_at: string;
}

export function isLockRuleActiveNow(
  rule: {
    lock_date: string;
    slot_start_time: string;
    slot_end_time: string;
    timezone_offset?: number | null;
    is_active?: number | boolean | null;
  },
  nowMs: number = Date.now()
): boolean {
  if (rule.is_active === 0 || rule.is_active === false) return false;
  const lockDate = String(rule.lock_date || '').trim();
  const slotStart = String(rule.slot_start_time || '00:00').trim();
  const slotEnd = String(rule.slot_end_time || '23:59').trim();
  if (!lockDate) return false;

  const pad2 = (n: number) => String(n).padStart(2, '0');
  const toDateStr = (d: Date) => `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
  const offsetMs = Number(rule.timezone_offset ?? 0) * 60_000;
  const localNow = new Date(nowMs - offsetMs);
  const localYesterday = new Date(nowMs - offsetMs - 86_400_000);
  const localDateStr = toDateStr(localNow);
  const localYesterdayStr = toDateStr(localYesterday);
  const localMins = localNow.getUTCHours() * 60 + localNow.getUTCMinutes();

  const [sh, sm] = slotStart.split(':').map(Number);
  const [eh, em] = slotEnd.split(':').map(Number);
  const startMins = Number.isFinite(sh) && Number.isFinite(sm) ? sh * 60 + sm : 0;
  const endMins = Number.isFinite(eh) && Number.isFinite(em) ? eh * 60 + em : 23 * 60 + 59;

  if (endMins >= startMins) {
    return localDateStr === lockDate && localMins >= startMins && localMins <= endMins;
  }
  // Overnight lock slot
  return (
    (localDateStr === lockDate && localMins >= startMins) ||
    (localYesterdayStr === lockDate && localMins <= endMins)
  );
}

export interface StudentLabLockStatus {
  isLocked: boolean;
  lockSource: 'none' | 'assignment' | 'attendance' | 'scheduled_slot';
  attendanceStatus: 'Present' | 'Absent' | null;
  reason: string | null;
  scheduledLocks: LabLockScheduleRow[];
  activeLockSchedule: LabLockScheduleRow | null;
}

export function evaluateStudentLabLock(
  studentUsn: string | undefined | null,
  assignment: {
    id?: string;
    branch?: string | null;
    semester?: number | null;
    batch?: string | null;
    is_locked?: number | boolean | null;
    slot_timezone_offset?: number | null;
  } | null | undefined,
  nowMs: number = Date.now(),
  fallbackTimezoneOffset: number = 0
): StudentLabLockStatus {
  const cleanUsn = String(studentUsn || '').trim().toUpperCase();
  const assignmentId = String(assignment?.id || '').trim();

  if (!cleanUsn) {
    return {
      isLocked: false,
      lockSource: 'none',
      attendanceStatus: null,
      scheduledLocks: [],
      activeLockSchedule: null,
      reason: null
    };
  }

  const pad2 = (n: number) => String(n).padStart(2, '0');
  const toDateStr = (d: Date) => `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
  const effectiveOffset =
    assignment?.slot_timezone_offset !== undefined && assignment?.slot_timezone_offset !== null
      ? Number(assignment.slot_timezone_offset)
      : Number(fallbackTimezoneOffset || 0);
  const offsetMs = effectiveOffset * 60_000;
  const localDateStr = toDateStr(new Date(nowMs - offsetMs));
  const utcDateStr = toDateStr(new Date(nowMs));

  let studentBranch = String(assignment?.branch || '').trim();
  let studentSemester = Number(assignment?.semester || 0);
  let studentBatch = String(assignment?.batch || 'all').trim().toUpperCase();
  let studentYearBatch: string | null = null;

  const stRow = db
    .prepare("SELECT branch, semester, batch FROM users WHERE UPPER(usn) = ? AND role = 'student' LIMIT 1")
    .get(cleanUsn) as { branch?: string | null; semester?: number | null; batch?: string | null } | undefined;
  if (stRow) {
    if (!studentBranch && stRow.branch) studentBranch = String(stRow.branch).trim();
    if (!studentSemester && stRow.semester) studentSemester = Number(stRow.semester);
    studentBatch = resolveStudentBatch(cleanUsn, stRow.batch).toUpperCase();
    studentYearBatch = deriveYearBatchFromUsn(cleanUsn)?.toUpperCase() || null;
  }

  // Exempt labs explicitly assigned as absence makeup work from generic SESSION absent locks
  const isMakeupLab = Boolean(
    assignmentId &&
      db
        .prepare(
          "SELECT id FROM absence_makeup_allocations WHERE UPPER(student_usn) = ? AND item_type = 'lab' AND item_id = ? LIMIT 1"
        )
        .get(cleanUsn, assignmentId)
  );

  // Evaluate scheduled date + time-slot lock rules for context
  const rawLockRules = db.prepare(`
    SELECT *
    FROM lab_lock_schedules
    WHERE is_active = 1
      AND (assignment_id = ? OR assignment_id = 'SESSION')
    ORDER BY lock_date ASC, slot_start_time ASC
  `).all(assignmentId || 'SESSION') as unknown as LabLockScheduleRow[];

  const matchingSchedules = rawLockRules.filter((rule) => {
    if (rule.assignment_id === assignmentId && assignmentId) {
      const rBatch = String(rule.batch || 'all').trim().toUpperCase();
      if (rBatch && rBatch !== 'ALL') {
        return rBatch === studentBatch || (Boolean(studentYearBatch) && rBatch === studentYearBatch);
      }
      return true;
    }
    const rBranch = String(rule.branch || 'all').trim().toUpperCase();
    const rSem = String(rule.semester || 'all').trim();
    const rBatch = String(rule.batch || 'all').trim().toUpperCase();

    if (rBranch !== 'ALL' && studentBranch && rBranch !== studentBranch.toUpperCase()) return false;
    if (rSem.toLowerCase() !== 'all' && studentSemester && Number(rSem) !== studentSemester) return false;
    if (rBatch !== 'ALL') {
      const matchesStudentBatch = rBatch === studentBatch || (Boolean(studentYearBatch) && rBatch === studentYearBatch);
      if (!matchesStudentBatch) return false;
    }
    return true;
  });

  const activeLockSchedule = matchingSchedules.find((rule) => isLockRuleActiveNow(rule, nowMs)) || null;

  const allStudentAttendanceRows = db.prepare(`
    SELECT assignment_id, status, lab_locked, attendance_date, updated_at
    FROM lab_attendance
    WHERE UPPER(student_usn) = ?
    ORDER BY attendance_date DESC, updated_at DESC
  `).all(cleanUsn) as Array<{
    assignment_id: string;
    status: 'Present' | 'Absent';
    lab_locked: number;
    attendance_date: string;
    updated_at: string;
  }>;

  const specificRow = assignmentId
    ? allStudentAttendanceRows.find((r) => r.assignment_id === assignmentId)
    : undefined;

  const sessionTodayRow = !isMakeupLab
    ? allStudentAttendanceRows.find(
        (r) =>
          r.assignment_id === 'SESSION' &&
          (r.attendance_date === localDateStr || r.attendance_date === utcDateStr)
      )
    : undefined;

  const sessionScheduleDateRow =
    !isMakeupLab && activeLockSchedule
      ? allStudentAttendanceRows.find(
          (r) => r.assignment_id === 'SESSION' && r.attendance_date === activeLockSchedule.lock_date
        )
      : undefined;

  const effectiveRow = specificRow || sessionTodayRow || sessionScheduleDateRow || null;
  const attendanceStatus: 'Present' | 'Absent' | null = effectiveRow ? effectiveRow.status : null;

  // ONLY lock students whom faculty has marked Absent (and whose lock flag is enabled)
  if (!effectiveRow || effectiveRow.status !== 'Absent' || Number(effectiveRow.lab_locked) !== 1) {
    return {
      isLocked: false,
      lockSource: 'none',
      attendanceStatus,
      scheduledLocks: matchingSchedules,
      activeLockSchedule: null,
      reason: null
    };
  }

  if (activeLockSchedule) {
    const customReason = String(activeLockSchedule.reason || '').trim();
    return {
      isLocked: true,
      lockSource: 'scheduled_slot',
      attendanceStatus: 'Absent',
      scheduledLocks: matchingSchedules,
      activeLockSchedule,
      reason:
        customReason ||
        `You are marked Absent and lab access is locked by faculty for ${activeLockSchedule.lock_date} (${activeLockSchedule.slot_start_time} – ${activeLockSchedule.slot_end_time} 24h).`
    };
  }

  if (Number(assignment?.is_locked) === 1) {
    return {
      isLocked: true,
      lockSource: 'assignment',
      attendanceStatus: 'Absent',
      scheduledLocks: matchingSchedules,
      activeLockSchedule: null,
      reason: 'You are marked Absent and lab access is locked by your faculty for this scheduled lab session.'
    };
  }

  return {
    isLocked: true,
    lockSource: 'attendance',
    attendanceStatus: 'Absent',
    scheduledLocks: matchingSchedules,
    activeLockSchedule: null,
    reason: 'You are marked Absent and your lab access is locked by faculty for this scheduled session.'
  };
}

export function syncPerformanceAndCounters() {
  let inTx = false;
  try {
    const allocations = db.prepare(`
      SELECT aa.assignment_id, aa.student_usn, u.name as student_name, u.branch as student_branch, u.semester as student_semester, u.batch as student_batch,
             a.title, a.assigned_date, a.due_date, a.max_marks,
             a.execution_weight, a.viva_weight, a.journal_weight,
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

      // 2. Weighted Evaluation Model:
      //    Hands-on Execution (60-70%, default 65%) + Viva-Voce/Quiz (15-20%, default 20%) + Lab Journal (10-15%, default 15%) = 100%
      //    Scaled based on what faculty allocated to Lab (assignment.max_marks) and Viva/Quiz (allocated quizzes.total_marks).
      const weights = normalizeDistributionWeights(
        alloc.execution_weight,
        alloc.viva_weight,
        alloc.journal_weight
      );
      const execWeightPct = weights.executionWeight;
      const vivaWeightPct = weights.vivaWeight;
      const journalWeightPct = weights.journalWeight;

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

      // Track slot attendance status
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

      const slotAttendanceMarks = attendedLabSlot ? 1 : 0;

      // Component 1: Hands-on Execution (60-70% of total, e.g. 65 marks out of 100)
      // - Evaluates code correctness & suitability against the assigned program (Correct / Partial / Wrong)
      // - Wrong / failing / unrelated code gets 0 Hands-on Execution marks unless faculty overrides manually
      // - Up to 7 executions free; >7 deducts 1 mark per extra run
      // - Any Ctrl+C / Ctrl+V / paste attempt deducts entire Hands-on Execution marks
      const latestExec = db.prepare(`
        SELECT status, verdict, suitability_score, validation_reason
        FROM code_executions
        WHERE assignment_id = ? AND student_usn = ?
        ORDER BY created_at DESC
        LIMIT 1
      `).get(alloc.assignment_id, alloc.student_usn) as
        | { status: string; verdict?: string | null; suitability_score?: number | null; validation_reason?: string | null }
        | undefined;

      let codeVerdict: string = 'Pending';
      let suitabilityScore = 0;
      let codeValidationReason: string | null = null;

      if (submission && submission.code_verdict && submission.code_verdict !== 'Pending') {
        codeVerdict = submission.code_verdict;
        suitabilityScore = Number(submission.suitability_score ?? 0);
        codeValidationReason = submission.validation_reason || null;
      } else if (latestExec) {
        if (latestExec.verdict) {
          codeVerdict = latestExec.verdict;
          suitabilityScore = Number(latestExec.suitability_score ?? (latestExec.verdict === 'Correct' ? 100 : 0));
          codeValidationReason = latestExec.validation_reason || null;
        } else {
          codeVerdict = latestExec.status === 'success' ? 'Correct' : 'Wrong';
          suitabilityScore = latestExec.status === 'success' ? 100 : 0;
          codeValidationReason = latestExec.status === 'success'
            ? 'Code executed cleanly.'
            : 'Code failed compilation or runtime execution.';
        }
      } else if (submission) {
        codeVerdict = 'Wrong';
        suitabilityScore = 0;
        codeValidationReason = 'Submitted code was not verified to run cleanly for this assignment.';
      }

      const labAllocatedMarks = Math.max(1, Number(alloc.max_marks) || 20);
      let conductionMarks = 0;
      let conductionRaw = 0;
      let copyPastePenalty = 0;
      let flagged = 0;
      let flagReason: string | null = null;

      if (copyPasteDetected) {
        conductionMarks = 0;
        conductionRaw = execCount > 0 || submission ? Math.round(execWeightPct * (suitabilityScore / 100) * 10) / 10 : 0;
        copyPastePenalty = execWeightPct;
        flagged = 1;
        flagReason = `Copy/Paste (Ctrl+C / Ctrl+V) detected — entire ${execWeightPct} Hands-on Execution marks deducted`;
      } else if (execCount > 0 || submission) {
        const hasFacultyEval = submission?.marks_obtained !== null && submission?.marks_obtained !== undefined;
        const attainmentRatio = hasFacultyEval
          ? Math.max(0, Math.min(1, Number(submission.marks_obtained) / labAllocatedMarks))
          : Math.max(0, Math.min(1, suitabilityScore / 100));
        conductionRaw = Math.round(execWeightPct * attainmentRatio * 10) / 10;
        conductionMarks = Math.max(0, Math.round((conductionRaw - penalty) * 10) / 10);
        if (!hasFacultyEval && codeVerdict === 'Wrong') {
          flagged = 1;
          flagReason = codeValidationReason || 'Wrong or unsuitable code detected for this program — 0 Hands-on Execution marks awarded';
        }
      }

      // Component 2: Viva-Voce / Quiz (15-20% of total, e.g. 20 marks out of 100)
      // Based on quizzes/viva actually allocated to this student's branch, semester, batch, or USN
      const cleanStudentUsn = String(alloc.student_usn || '').trim().toUpperCase();
      const studentBatch = resolveStudentBatch(cleanStudentUsn, alloc.student_batch);
      const allocatedQuizzes = db.prepare(`
        SELECT DISTINCT q.id, q.total_marks
        FROM quizzes q
        LEFT JOIN quiz_allocations qa ON q.id = qa.quiz_id AND UPPER(qa.student_usn) = ?
        WHERE qa.id IS NOT NULL
           OR (
             UPPER(q.branch) = UPPER(?)
             AND q.semester = ?
             AND (
               q.allocation_type = 'all'
               OR (q.allocation_type = 'batch' AND UPPER(q.batch) = UPPER(?))
             )
           )
      `).all(cleanStudentUsn, alloc.student_branch || '', Number(alloc.student_semester) || 0, studentBatch) as Array<{
        id: string;
        total_marks: number;
      }>;

      const allocatedQuizMax = allocatedQuizzes.reduce((sum, q) => sum + (Number(q.total_marks) || 0), 0);
      const quizAttemptRow = db.prepare(`
        SELECT COALESCE(SUM(score), 0) as total_score, COALESCE(SUM(total_marks), 0) as max_score
        FROM quiz_attempts
        WHERE UPPER(student_usn) = ?
      `).get(cleanStudentUsn) as { total_score: number; max_score: number } | undefined;

      const attemptedQuizMax = Number(quizAttemptRow?.max_score || 0);
      const earnedQuizScore = Number(quizAttemptRow?.total_score || 0);
      const vivaAllocatedMarks = Math.max(allocatedQuizMax, attemptedQuizMax);
      const hasAllocatedViva = vivaAllocatedMarks > 0 ? 1 : 0;

      const vivaRatio = vivaAllocatedMarks > 0
        ? Math.max(0, Math.min(1, earnedQuizScore / vivaAllocatedMarks))
        : 0;
      const quizMarks = hasAllocatedViva
        ? Math.round(vivaRatio * vivaWeightPct * 10) / 10
        : 0;

      // Component 3: Lab Journal / Record Marks (10-15% of total, e.g. 15 marks out of 100)
      const recordRow = db.prepare(`
        SELECT marks, max_marks FROM student_record_marks
        WHERE assignment_id = ? AND student_usn = ?
      `).get(alloc.assignment_id, alloc.student_usn) as { marks: number; max_marks?: number } | undefined;

      let recordMarks = 0;
      if (recordRow) {
        const storedMax = Number(recordRow.max_marks) > 0 ? Number(recordRow.max_marks) : journalWeightPct;
        const journalRatio = Math.max(0, Math.min(1, Number(recordRow.marks) / storedMax));
        recordMarks = Math.round(journalRatio * journalWeightPct * 10) / 10;
      }

      let status = 'Pending';
      if (submission) {
        status = 'Submitted';
      } else if (execCount > 0) {
        status = 'In Progress';
      }

      // Compute Final Score (/100) and Allocated Marks Equivalent based on Lab + Viva allocations
      const allocatedTotalMarks = labAllocatedMarks + vivaAllocatedMarks;
      let baseScore = 0;
      let finalScore = 0;

      if (hasAllocatedViva) {
        baseScore = Math.round((conductionRaw + quizMarks + recordMarks) * 10) / 10;
        finalScore = Math.max(0, Math.min(100, Math.round(conductionMarks + quizMarks + recordMarks)));
      } else {
        const labOnlyDenom = execWeightPct + journalWeightPct;
        const hasAnyLabWork = conductionRaw > 0 || recordMarks > 0;
        baseScore = hasAnyLabWork
          ? Math.max(0, Math.min(100, Math.round(((conductionRaw + recordMarks) / labOnlyDenom) * 100)))
          : 0;
        finalScore = (conductionMarks === 0 && recordMarks === 0)
          ? 0
          : Math.max(0, Math.min(100, Math.round(((conductionMarks + recordMarks) / labOnlyDenom) * 100)));
      }

      const allocatedEarnedMarks = Math.round((finalScore / 100) * allocatedTotalMarks * 10) / 10;

      db.prepare(`
        INSERT INTO student_performance_evaluations (
          id, assignment_id, student_usn, student_name,
          code_correctness_marks, completion_marks, activity_effort_marks,
          timely_submission_marks, originality_marks,
          slot_attendance_marks, record_marks, conduction_marks, quiz_marks, copy_paste_penalty,
          execution_weight, viva_weight, journal_weight,
          lab_allocated_marks, viva_allocated_marks, allocated_total_marks, allocated_earned_marks, has_allocated_viva,
          code_verdict, code_validation_reason, suitability_score,
          base_score, execution_count, execution_penalty, final_score,
          flagged_suspicious, flag_reason, active_seconds, idle_seconds,
          paste_count, status, last_updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
          execution_weight = excluded.execution_weight,
          viva_weight = excluded.viva_weight,
          journal_weight = excluded.journal_weight,
          lab_allocated_marks = excluded.lab_allocated_marks,
          viva_allocated_marks = excluded.viva_allocated_marks,
          allocated_total_marks = excluded.allocated_total_marks,
          allocated_earned_marks = excluded.allocated_earned_marks,
          has_allocated_viva = excluded.has_allocated_viva,
          code_verdict = excluded.code_verdict,
          code_validation_reason = excluded.code_validation_reason,
          suitability_score = excluded.suitability_score,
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
        attendedLabSlot ? 10 : 0,
        recordMarks,
        quizMarks,
        copyPasteDetected ? 0 : 5,
        slotAttendanceMarks,
        recordMarks,
        conductionMarks,
        quizMarks,
        copyPastePenalty,
        execWeightPct,
        vivaWeightPct,
        journalWeightPct,
        labAllocatedMarks,
        vivaAllocatedMarks,
        allocatedTotalMarks,
        allocatedEarnedMarks,
        hasAllocatedViva,
        codeVerdict,
        codeValidationReason,
        suitabilityScore,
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

