import { User, Assignment, Submission, Quiz, QuizAttempt, LiveStudentStatus, PasteEvent, ActivitySession, ExecutionResponse, ScoreExportResponse, RecordMarksResponse, LabAbsenceRequest, LabAbsenceOptionsResponse, AppNotification, AttendanceRosterResponse, LabLockSchedule, WorkspaceLockStatus, AbsenceAssignedWorkItem, FacultyAbsenceAssignmentItem, FacultyAbsenceCatalogResponse } from '../types.ts';

const TOKEN_KEY = 'smartlab_auth_token';

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearStoredToken() {
  localStorage.removeItem(TOKEN_KEY);
}

const PUBLIC_AUTH_PATHS = [
  '/api/auth/student-register',
  '/api/auth/faculty-register',
  '/api/auth/student-login',
  '/api/auth/faculty-login',
  '/api/auth/password-recovery/',
];

async function parseResponseSafely(response: Response): Promise<any> {
  const rawText = await response.text();
  if (!rawText) {
    return {};
  }
  try {
    return JSON.parse(rawText);
  } catch {
    const trimmed = rawText.trim();
    const isHtml = trimmed.startsWith('<!') || trimmed.toLowerCase().startsWith('<html');
    if (isHtml) {
      throw new Error(
        response.ok
          ? 'Server returned an unexpected HTML page instead of JSON. Please refresh and try again.'
          : `Server returned HTTP ${response.status}. Please ensure the backend service is running and try again.`
      );
    }
    throw new Error(trimmed.slice(0, 200) || `Request failed with status ${response.status}`);
  }
}

async function fetchWithAuth(url: string, options: RequestInit = {}) {
  const token = getStoredToken();
  const headers = new Headers(options.headers || {});
  const isPublicAuth = PUBLIC_AUTH_PATHS.some((prefix) => url.startsWith(prefix));

  if (token && !isPublicAuth) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (!headers.has('Content-Type') && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('X-Timezone-Offset', String(new Date().getTimezoneOffset()));

  const response = await fetch(url, { ...options, headers, credentials: 'include' });
  const data = await parseResponseSafely(response);

  if (!response.ok) {
    const err = new Error(data.error || data.message || `Request failed with status ${response.status}`) as Error & { status?: number };
    err.status = response.status;
    throw err;
  }

  return data;
}

export const api = {
  // Auth
  async studentRegister(payload: {
    fullName: string;
    usn: string;
    password: string;
    confirmPassword: string;
    email: string;
    branch: string;
    semester: number;
    batch?: string;
  }) {
    return fetchWithAuth('/api/auth/student-register', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  async studentLogin(credentials: {
    usn: string;
    password: string;
    branch: string;
    semester: number;
  }) {
    const data = await fetchWithAuth('/api/auth/student-login', {
      method: 'POST',
      body: JSON.stringify(credentials)
    });
    if (data.token) {
      setStoredToken(data.token);
    }
    return data;
  },

  async facultyRegister(payload: {
    fullName: string;
    facultyId: string;
    email: string;
    department: string;
    password: string;
    confirmPassword: string;
  }) {
    return fetchWithAuth('/api/auth/faculty-register', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  async facultyLogin(credentials: { identifier: string; password: string }) {
    const data = await fetchWithAuth('/api/auth/faculty-login', {
      method: 'POST',
      body: JSON.stringify(credentials)
    });
    if (data.token) {
      setStoredToken(data.token);
    }
    return data;
  },

  // WebAuthn Passkeys & Biometric Authentication
  async webauthnLoginChallenge(payload: {
    identifier: string;
    password: string;
    role: 'student' | 'faculty';
  }) {
    return fetchWithAuth('/api/auth/webauthn/login-challenge', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  async webauthnLoginVerify(payload: {
    challengeToken: string;
    credential: any;
  }) {
    const data = await fetchWithAuth('/api/auth/webauthn/login-verify', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (data.token) {
      setStoredToken(data.token);
    }
    return data;
  },

  async webauthnRegisterOptions(password: string) {
    return fetchWithAuth('/api/auth/webauthn/register-options', {
      method: 'POST',
      body: JSON.stringify({ password })
    });
  },

  async webauthnRegisterVerify(payload: {
    challengeToken: string;
    credential: any;
  }) {
    return fetchWithAuth('/api/auth/webauthn/register-verify', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  // 2FA Fallback Verification (Device Without Biometric Hardware)
  async recoveryRequestCode(challengeToken: string) {
    return fetchWithAuth('/api/auth/recovery/request-code', {
      method: 'POST',
      body: JSON.stringify({ challengeToken })
    });
  },

  async recoveryVerifyCode(payload: {
    challengeToken: string;
    code: string;
  }) {
    const data = await fetchWithAuth('/api/auth/recovery/verify-code', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (data.token) {
      setStoredToken(data.token);
    }
    return data;
  },

  // Password Recovery / Reset
  async passwordRecoveryRequest(payload: {
    identifier: string;
    email: string;
    role: 'student' | 'faculty';
  }) {
    return fetchWithAuth('/api/auth/password-recovery/request', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  async passwordRecoveryReset(payload: {
    identifier: string;
    email: string;
    recoveryPin: string;
    newPassword: string;
    confirmPassword: string;
  }) {
    return fetchWithAuth('/api/auth/password-recovery/reset', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  // Passkey Management
  async getPasskeys() {
    return fetchWithAuth('/api/auth/passkeys');
  },

  async removePasskey(payload: { passkeyId: string; password: string }) {
    return fetchWithAuth('/api/auth/passkeys/remove', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  async getCurrentUser(): Promise<{ user: User }> {
    return fetchWithAuth('/api/auth/me');
  },

  async restoreSession(): Promise<{ authenticated: boolean; token?: string; user: User | null }> {
    const data = await fetchWithAuth('/api/auth/session');
    if (data.authenticated && data.token) {
      setStoredToken(data.token);
    }
    return data;
  },

  async logout() {
    try {
      await fetchWithAuth('/api/auth/logout', { method: 'POST' });
    } finally {
      clearStoredToken();
    }
  },

  async getPendingFaculty() {
    return fetchWithAuth('/api/auth/pending-faculty');
  },

  async approveFaculty(facultyId: string, action: 'approve' | 'reject') {
    return fetchWithAuth('/api/auth/approve-faculty', {
      method: 'POST',
      body: JSON.stringify({ facultyId, action })
    });
  },

  // Assignments
  async getAssignments(): Promise<{ assignments: Assignment[]; workspaceLock?: WorkspaceLockStatus }> {
    return fetchWithAuth('/api/assignments');
  },

  async getAssignment(id: string): Promise<{ assignment: Assignment; submission?: Submission; allocations?: any[] }> {
    return fetchWithAuth(`/api/assignments/${id}`);
  },

  async createAssignment(payload: any) {
    return fetchWithAuth('/api/assignments', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  async updateAssignment(id: string, payload: any) {
    return fetchWithAuth(`/api/assignments/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    });
  },

  async deleteAssignment(id: string) {
    return fetchWithAuth(`/api/assignments/${id}`, {
      method: 'DELETE'
    });
  },

  async toggleAssignmentLock(id: string, locked: boolean): Promise<{ success: boolean; assignmentId: string; isLocked: boolean; message: string }> {
    return fetchWithAuth(`/api/assignments/${encodeURIComponent(id)}/lock`, {
      method: 'PATCH',
      body: JSON.stringify({ locked })
    });
  },

  // Code Execution & Submissions
  async runCode(payload: {
    language: string;
    code: string;
    stdin?: string;
    assignmentId?: string;
  }): Promise<ExecutionResponse> {
    return fetchWithAuth('/api/code/run', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  async submitCode(payload: {
    assignmentId: string;
    code: string;
    language: string;
    executionResult?: string;
  }) {
    return fetchWithAuth('/api/code/submit', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  async getAssignmentSubmissions(assignmentId: string): Promise<{ submissions: Submission[] }> {
    return fetchWithAuth(`/api/submissions/assignment/${assignmentId}`);
  },

  async evaluateSubmission(submissionId: string, marksObtained: number, feedback: string) {
    return fetchWithAuth(`/api/submissions/${submissionId}/evaluate`, {
      method: 'POST',
      body: JSON.stringify({ marksObtained, feedback })
    });
  },

  // Quizzes
  async getQuizzes(): Promise<{ quizzes: Quiz[] }> {
    return fetchWithAuth('/api/quizzes');
  },

  async getQuiz(id: string): Promise<{ quiz: Quiz; questions: any[]; attempt?: QuizAttempt | null; attempts?: QuizAttempt[] }> {
    return fetchWithAuth(`/api/quizzes/${id}`);
  },

  async createQuiz(payload: any) {
    return fetchWithAuth('/api/quizzes', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  async deleteQuiz(id: string) {
    return fetchWithAuth(`/api/quizzes/${id}`, {
      method: 'DELETE'
    });
  },

  async submitQuiz(id: string, answers: Record<string, string>) {
    return fetchWithAuth(`/api/quizzes/${id}/submit`, {
      method: 'POST',
      body: JSON.stringify({ answers })
    });
  },

  async toggleQuizStart(id: string, started: boolean): Promise<{ success: boolean; quizId: string; isStarted: boolean; startedAt: string | null; message: string }> {
    return fetchWithAuth(`/api/quizzes/${encodeURIComponent(id)}/start`, {
      method: 'PATCH',
      body: JSON.stringify({ started })
    });
  },

  // Monitoring
  async sendHeartbeat(data: { activeSeconds: number; idleSeconds: number; isCurrentlyIdle: boolean }) {
    return fetchWithAuth('/api/monitoring/heartbeat', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },

  async logPasteEvent(data: { assignmentId?: string; characterCount: number; snippet?: string; actionType?: 'copy' | 'paste' }) {
    return fetchWithAuth('/api/monitoring/paste', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },

  async getLiveMonitoring(): Promise<{ students: LiveStudentStatus[] }> {
    return fetchWithAuth('/api/monitoring/live');
  },

  async getActivityHistory(usn?: string): Promise<{ sessions: ActivitySession[]; pasteEvents: PasteEvent[] }> {
    const q = usn ? `?usn=${encodeURIComponent(usn)}` : '';
    return fetchWithAuth(`/api/monitoring/history${q}`);
  },

  // Students & Progress
  async getStudents(params?: { branch?: string; semester?: string | number; batch?: string; search?: string }): Promise<{ students: any[] }> {
    const searchParams = new URLSearchParams();
    if (params?.branch) searchParams.set('branch', params.branch);
    if (params?.semester) searchParams.set('semester', String(params.semester));
    if (params?.batch) searchParams.set('batch', params.batch);
    if (params?.search) searchParams.set('search', params.search);
    const qs = searchParams.toString() ? `?${searchParams.toString()}` : '';
    return fetchWithAuth(`/api/students${qs}`);
  },

  async updateStudentBatch(usn: string, batch: string): Promise<{ success: boolean; usn: string; batch: string }> {
    return fetchWithAuth(`/api/students/${encodeURIComponent(usn)}/batch`, {
      method: 'PATCH',
      body: JSON.stringify({ batch })
    });
  },

  async getMyProgress(): Promise<any> {
    return fetchWithAuth('/api/students/my-progress');
  },

  async getAssignmentExecutionStats(assignmentId: string, usn?: string): Promise<any> {
    const q = usn ? `?usn=${encodeURIComponent(usn)}` : '';
    return fetchWithAuth(`/api/assignments/${assignmentId}/execution-stats${q}`);
  },

  async getFacultyPerformanceOverview(): Promise<any> {
    return fetchWithAuth('/api/faculty/performance-overview');
  },

  async getFacultyScoresExport(params?: {
    branch?: string;
    semester?: string | number;
    batch?: string;
    search?: string;
  }): Promise<ScoreExportResponse> {
    const searchParams = new URLSearchParams();
    if (params?.branch) searchParams.set('branch', params.branch);
    if (params?.semester) searchParams.set('semester', String(params.semester));
    if (params?.batch) searchParams.set('batch', params.batch);
    if (params?.search) searchParams.set('search', params.search);
    const qs = searchParams.toString() ? `?${searchParams.toString()}` : '';
    return fetchWithAuth(`/api/faculty/scores-export${qs}`);
  },

  async getStudentReport(usn: string): Promise<any> {
    return fetchWithAuth(`/api/faculty/student-report/${encodeURIComponent(usn)}`);
  },

  async getFacultyRecordMarks(assignmentId: string): Promise<RecordMarksResponse> {
    return fetchWithAuth(`/api/faculty/record-marks?assignmentId=${encodeURIComponent(assignmentId)}`);
  },

  async saveFacultyRecordMarks(payload: {
    assignmentId: string;
    studentUsn?: string;
    marks?: number;
    remarks?: string;
    entries?: Array<{ studentUsn: string; marks: number; remarks?: string }>;
  }): Promise<{ success: boolean; updatedCount: number; skipped: string[]; message: string }> {
    return fetchWithAuth('/api/faculty/record-marks', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  async getJudge0Config(): Promise<any> {
    return fetchWithAuth('/api/system/judge0');
  },

  async updateJudge0Config(payload: any): Promise<any> {
    return fetchWithAuth('/api/system/judge0', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  // Lab Absence Permissions
  async getLabAbsenceOptions(): Promise<LabAbsenceOptionsResponse> {
    return fetchWithAuth('/api/lab-absence/options');
  },

  async createLabAbsenceRequest(payload: {
    department?: string;
    subjectId?: string | null;
    subjectName: string;
    labSessionDate: string;
    labStartTime: string;
    labEndTime: string;
    reason: string;
    timezoneOffset?: number;
    supportingDocument?: { fileName: string; base64Data: string } | null;
  }): Promise<{ success: boolean; request: LabAbsenceRequest; notifiedFacultyCount: number; message: string }> {
    return fetchWithAuth('/api/lab-absence', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  async getMyLabAbsenceRequests(): Promise<{ requests: LabAbsenceRequest[] }> {
    return fetchWithAuth('/api/lab-absence/my');
  },

  async updateLabAbsenceRequest(
    id: string,
    payload: {
      subjectName?: string;
      labSessionDate?: string;
      labStartTime?: string;
      labEndTime?: string;
      reason?: string;
      timezoneOffset?: number;
      removeDocument?: boolean;
      supportingDocument?: { fileName: string; base64Data: string } | null;
    }
  ): Promise<{ success: boolean; request: LabAbsenceRequest }> {
    return fetchWithAuth(`/api/lab-absence/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    });
  },

  async getFacultyLabAbsenceRequests(params?: {
    department?: string;
    branch?: string;
    semester?: string | number;
    batch?: string;
    subject?: string;
    status?: string;
  }): Promise<{
    requests: LabAbsenceRequest[];
    counts: { total: number; pending: number; approved: number; rejected: number };
    filterOptions: {
      departments: string[];
      branches: string[];
      semesters: number[];
      batches: string[];
      subjects: string[];
    };
  }> {
    const searchParams = new URLSearchParams();
    if (params?.department) searchParams.set('department', params.department);
    if (params?.branch) searchParams.set('branch', params.branch);
    if (params?.semester !== undefined) searchParams.set('semester', String(params.semester));
    if (params?.batch) searchParams.set('batch', params.batch);
    if (params?.subject) searchParams.set('subject', params.subject);
    if (params?.status) searchParams.set('status', params.status);
    const qs = searchParams.toString() ? `?${searchParams.toString()}` : '';
    return fetchWithAuth(`/api/lab-absence/faculty${qs}`);
  },

  async decideLabAbsenceRequest(
    id: string,
    decision: 'Approved' | 'Rejected',
    comment?: string
  ): Promise<{ success: boolean; request: LabAbsenceRequest; message: string }> {
    return fetchWithAuth(`/api/lab-absence/${encodeURIComponent(id)}/decision`, {
      method: 'POST',
      body: JSON.stringify({ decision, comment: comment || '' })
    });
  },

  async getLabAbsenceRequestById(id: string): Promise<{ request: LabAbsenceRequest }> {
    return fetchWithAuth(`/api/lab-absence/${encodeURIComponent(id)}`);
  },

  async fetchAbsenceDocumentBlob(documentUrl: string): Promise<{ blobUrl: string; contentType: string }> {
    const token = getStoredToken();
    const headers = new Headers();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    const response = await fetch(documentUrl, { headers, credentials: 'include' });
    if (!response.ok) {
      const data = await parseResponseSafely(response).catch(() => ({}));
      throw new Error(data.error || `Failed to load document (HTTP ${response.status})`);
    }
    const blob = await response.blob();
    const contentType = response.headers.get('Content-Type') || blob.type || 'application/octet-stream';
    const blobUrl = URL.createObjectURL(blob);
    return { blobUrl, contentType };
  },

  // Real-Time Notifications
  async getNotifications(): Promise<{ notifications: AppNotification[]; unreadCount: number }> {
    return fetchWithAuth('/api/notifications');
  },

  async markNotificationRead(id: string): Promise<{ success: boolean; unreadCount: number }> {
    return fetchWithAuth(`/api/notifications/${encodeURIComponent(id)}/read`, {
      method: 'PATCH'
    });
  },

  async markAllNotificationsRead(): Promise<{ success: boolean; unreadCount: number }> {
    return fetchWithAuth('/api/notifications/read-all', {
      method: 'PATCH'
    });
  },

  // Attendance & Lab Lock
  async getAttendanceRoster(params: {
    branch?: string;
    semester?: string | number;
    batch?: string;
    date?: string;
    assignmentId?: string;
  }): Promise<AttendanceRosterResponse> {
    const searchParams = new URLSearchParams();
    if (params.branch) searchParams.set('branch', params.branch);
    if (params.semester !== undefined) searchParams.set('semester', String(params.semester));
    if (params.batch) searchParams.set('batch', params.batch);
    if (params.date) searchParams.set('date', params.date);
    if (params.assignmentId) searchParams.set('assignmentId', params.assignmentId);
    const qs = searchParams.toString() ? `?${searchParams.toString()}` : '';
    return fetchWithAuth(`/api/attendance/roster${qs}`);
  },

  async saveAttendance(payload: {
    date: string;
    assignmentId?: string;
    lockScheduledLab?: boolean;
    entries: Array<{
      studentUsn: string;
      status: 'Present' | 'Absent';
      labLocked?: boolean;
      remarks?: string;
    }>;
  }): Promise<{ success: boolean; savedCount: number; message: string }> {
    return fetchWithAuth('/api/attendance/mark', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  async createLabLockSchedule(payload: {
    assignmentId?: string;
    branch?: string;
    semester?: string | number;
    batch?: string;
    lockDate: string;
    slotStartTime: string;
    slotEndTime: string;
    timezoneOffset?: number;
    reason?: string;
  }): Promise<{ success: boolean; schedule: LabLockSchedule; message: string }> {
    return fetchWithAuth('/api/attendance/lock-schedule', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  async deleteLabLockSchedule(id: string): Promise<{ success: boolean; message: string }> {
    return fetchWithAuth(`/api/attendance/lock-schedule/${encodeURIComponent(id)}`, {
      method: 'DELETE'
    });
  },

  // Absence Makeup Labs & Quizzes
  async getStudentAbsenceAssignedWork(): Promise<{ items: AbsenceAssignedWorkItem[] }> {
    return fetchWithAuth('/api/lab-absence/assigned-work');
  },

  async getFacultyAbsenceCatalog(): Promise<FacultyAbsenceCatalogResponse> {
    return fetchWithAuth('/api/absence-assignments/faculty-catalog');
  },

  async getFacultyAbsenceAssignments(params?: {
    studentUsn?: string;
    absenceRequestId?: string;
  }): Promise<{ assignments: FacultyAbsenceAssignmentItem[] }> {
    const searchParams = new URLSearchParams();
    if (params?.studentUsn) searchParams.set('studentUsn', params.studentUsn);
    if (params?.absenceRequestId) searchParams.set('absenceRequestId', params.absenceRequestId);
    const qs = searchParams.toString() ? `?${searchParams.toString()}` : '';
    return fetchWithAuth(`/api/absence-assignments/faculty${qs}`);
  },

  async assignAbsenceWork(payload: {
    studentUsns?: string[];
    studentUsn?: string;
    itemType: 'lab' | 'quiz';
    itemId: string;
    absenceRequestId?: string | null;
    attendanceId?: string | null;
    absenceDate?: string | null;
    subjectName?: string | null;
    note?: string | null;
    startQuizNow?: boolean;
  }): Promise<{ success: boolean; assignedCount: number; message: string }> {
    return fetchWithAuth('/api/absence-assignments', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  async deleteAbsenceAssignment(id: string): Promise<{ success: boolean; message: string }> {
    return fetchWithAuth(`/api/absence-assignments/${encodeURIComponent(id)}`, {
      method: 'DELETE'
    });
  }
};
