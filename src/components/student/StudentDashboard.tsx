import React, { useState, useEffect, useRef } from 'react';
import { User, Assignment, Quiz, LabAbsenceRequest, AbsenceAssignedWorkItem, WorkspaceLockStatus } from '../../types.ts';
import { api } from '../../services/api.ts';
import { realtimeNotifications } from '../../services/realtime.ts';
import { 
  FileCode2, 
  Terminal, 
  HelpCircle,
  TrendingUp,
  User as UserIcon,
  Clock,
  CheckCircle2,
  ArrowRight,
  ExternalLink,
  Link2,
  Lock,
  Calendar,
  CalendarPlus,
  ClipboardList
} from 'lucide-react';
import { AssignedLabsTab } from './AssignedLabsTab.tsx';
import { CodingWorkspaceTab } from './CodingWorkspaceTab.tsx';
import { AssignedQuizzesTab } from './AssignedQuizzesTab.tsx';
import { MyProgressTab } from './MyProgressTab.tsx';
import { MyProfileTab } from './MyProfileTab.tsx';
import { LabAbsenceTab } from './LabAbsenceTab.tsx';
import { NotificationBell } from '../common/NotificationBell.tsx';
import { UnauthorizedAccess } from '../common/UnauthorizedAccess.tsx';

interface StudentDashboardProps {
  user: User;
}

export type StudentSection = 'labs' | 'workspace' | 'quizzes' | 'progress' | 'absence-apply' | 'absence-list' | 'profile';

export const StudentDashboard: React.FC<StudentDashboardProps> = ({ user }) => {
  // Strict Role Guard: Students only
  if (user.role !== 'student') {
    return <UnauthorizedAccess user={user} attemptedRole="student" />;
  }

  const [activeSection, setActiveSection] = useState<StudentSection>('labs');
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [workspaceLock, setWorkspaceLock] = useState<WorkspaceLockStatus | null>(null);
  const [quizzes, setQuizzes] = useState<Quiz[]>([]);
  const [absenceRequests, setAbsenceRequests] = useState<LabAbsenceRequest[]>([]);
  const [absenceAssignedWork, setAbsenceAssignedWork] = useState<AbsenceAssignedWorkItem[]>([]);
  const [currentAssignment, setCurrentAssignment] = useState<Assignment | null>(null);
  const [selectedQuizId, setSelectedQuizId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);

  // Background Heartbeat and Idle/Active Activity Tracker
  const lastActivityTimeRef = useRef<number>(Date.now());
  const activeSecondsAccumulator = useRef<number>(0);
  const idleSecondsAccumulator = useRef<number>(0);

  useEffect(() => {
    // Activity listener for keyboard and mouse
    const recordUserActivity = () => {
      lastActivityTimeRef.current = Date.now();
    };

    window.addEventListener('mousemove', recordUserActivity, { passive: true });
    window.addEventListener('keydown', recordUserActivity, { passive: true });
    window.addEventListener('mousedown', recordUserActivity, { passive: true });
    window.addEventListener('scroll', recordUserActivity, { passive: true });

    // Ticker every second to track active vs idle
    const ticker = setInterval(() => {
      const now = Date.now();
      const secondsSinceLastActivity = (now - lastActivityTimeRef.current) / 1000;
      if (secondsSinceLastActivity > 120) {
        idleSecondsAccumulator.current += 1;
      } else {
        activeSecondsAccumulator.current += 1;
      }
    }, 1000);

    // Periodic Heartbeat to server every 30 seconds
    const heartbeatTimer = setInterval(async () => {
      const active = activeSecondsAccumulator.current;
      const idle = idleSecondsAccumulator.current;
      activeSecondsAccumulator.current = 0;
      idleSecondsAccumulator.current = 0;

      const isCurrentlyIdle = (Date.now() - lastActivityTimeRef.current) / 1000 > 120;

      try {
        await api.sendHeartbeat({
          activeSeconds: active,
          idleSeconds: idle,
          isCurrentlyIdle
        });
      } catch (e) {
        // Silent background catch
      }
    }, 30000);

    return () => {
      window.removeEventListener('mousemove', recordUserActivity);
      window.removeEventListener('keydown', recordUserActivity);
      window.removeEventListener('mousedown', recordUserActivity);
      window.removeEventListener('scroll', recordUserActivity);
      clearInterval(ticker);
      clearInterval(heartbeatTimer);
    };
  }, []);

  const refreshAbsenceRequests = async () => {
    try {
      const res = await api.getMyLabAbsenceRequests();
      setAbsenceRequests(res.requests || []);
    } catch {
      // Silent catch
    }
  };

  const refreshAbsenceAssignedWork = async () => {
    try {
      const res = await api.getStudentAbsenceAssignedWork();
      setAbsenceAssignedWork(res.items || []);
    } catch {
      // Silent catch
    }
  };

  // Fetch initial assignments, quizzes, and lab absence requests/work
  const loadData = async () => {
    try {
      setIsLoading(true);
      const [assignRes, quizRes, absenceRes, absenceWorkRes] = await Promise.all([
        api.getAssignments(),
        api.getQuizzes().catch(() => ({ quizzes: [] as Quiz[] })),
        api.getMyLabAbsenceRequests().catch(() => ({ requests: [] as LabAbsenceRequest[] })),
        api.getStudentAbsenceAssignedWork().catch(() => ({ items: [] as AbsenceAssignedWorkItem[] }))
      ]);
      setAssignments(assignRes.assignments || []);
      setWorkspaceLock(assignRes.workspaceLock || null);
      setQuizzes(quizRes.quizzes || []);
      setAbsenceRequests(absenceRes.requests || []);
      setAbsenceAssignedWork(absenceWorkRes.items || []);

      // If no assignment selected yet and there are assignments, select the first one by default
      if (!currentAssignment && assignRes.assignments?.length > 0) {
        setCurrentAssignment(assignRes.assignments[0]);
      }
    } catch (err) {
      console.error('Failed to load dashboard data:', err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  useEffect(() => {
    const unsubscribe = realtimeNotifications.subscribe((event) => {
      if (event.type === 'quiz:status') {
        setQuizzes((prev) =>
          prev.map((q) =>
            q.id === event.quizId
              ? { ...q, is_started: event.isStarted, started_at: event.startedAt ?? q.started_at }
              : q
          )
        );
        api
          .getQuizzes()
          .then((res) => setQuizzes(res.quizzes || []))
          .catch(() => {});
        refreshAbsenceAssignedWork();
      } else if (event.type === 'lab:access_updated') {
        api
          .getAssignments()
          .then((res) => {
            const list = res.assignments || [];
            setAssignments(list);
            setWorkspaceLock(res.workspaceLock || null);
            setCurrentAssignment((curr) =>
              curr ? list.find((a) => a.id === curr.id) || curr : curr
            );
          })
          .catch(() => {});
        refreshAbsenceAssignedWork();
      } else if (event.type === 'absence:work_assigned') {
        refreshAbsenceAssignedWork();
        api
          .getAssignments()
          .then((res) => {
            setAssignments(res.assignments || []);
            setWorkspaceLock(res.workspaceLock || null);
          })
          .catch(() => {});
        api
          .getQuizzes()
          .then((res) => setQuizzes(res.quizzes || []))
          .catch(() => {});
      } else if (event.type === 'notification:new') {
        refreshAbsenceAssignedWork();
      }
    });
    return () => unsubscribe();
  }, []);

  // When student clicks "Start Assignment" or opens lab from Section 1:
  const handleStartAssignment = (assignment: Assignment) => {
    setCurrentAssignment(assignment);
    setActiveSection('workspace'); // Automatically transitions to coding workspace
  };

  const handleOpenQuizFromDashboard = (quizId: string) => {
    setSelectedQuizId(quizId);
    setActiveSection('quizzes');
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
      
      {/* 5 Main Sections Navigation Bar */}
      <div className="bg-slate-900 border border-slate-800 p-1.5 rounded-2xl flex flex-wrap items-center gap-2 shadow-lg">
        
        {/* 1. Assigned Lab Works */}
        <button
          onClick={() => setActiveSection('labs')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeSection === 'labs'
              ? 'bg-blue-600 text-white shadow-md shadow-blue-600/30'
              : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
          }`}
        >
          <FileCode2 className="w-4 h-4" />
          <span>1. Assigned Lab Works</span>
          {assignments.length > 0 && (
            <span className="px-1.5 py-0.2 rounded-full bg-slate-950/60 text-[10px] font-mono">
              {assignments.length}
            </span>
          )}
        </button>

        {/* 2. Coding Workspace */}
        <button
          onClick={() => setActiveSection('workspace')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeSection === 'workspace'
              ? 'bg-blue-600 text-white shadow-md shadow-blue-600/30'
              : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
          }`}
        >
          <Terminal className="w-4 h-4" />
          <span>2. Coding Workspace</span>
          {currentAssignment && (
            <span className="px-2 py-0.5 rounded bg-blue-500/20 text-blue-200 text-[10px] font-mono hidden sm:inline">
              Lab {currentAssignment.lab_number}
            </span>
          )}
        </button>

        {/* 3. Assigned Quizzes */}
        <button
          onClick={() => {
            setSelectedQuizId(null);
            setActiveSection('quizzes');
          }}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeSection === 'quizzes'
              ? 'bg-blue-600 text-white shadow-md shadow-blue-600/30'
              : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
          }`}
        >
          <HelpCircle className="w-4 h-4" />
          <span>3. Assigned Quizzes</span>
          {quizzes.length > 0 && (
            <span className="px-1.5 py-0.2 rounded-full bg-purple-500/30 text-purple-200 text-[10px] font-mono">
              {quizzes.length}
            </span>
          )}
        </button>

        {/* 4. My Progress */}
        <button
          onClick={() => setActiveSection('progress')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeSection === 'progress'
              ? 'bg-blue-600 text-white shadow-md shadow-blue-600/30'
              : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
          }`}
        >
          <TrendingUp className="w-4 h-4" />
          <span>4. My Progress</span>
        </button>

        {/* 5. Apply for Lab Absence Permission */}
        <button
          onClick={() => setActiveSection('absence-apply')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeSection === 'absence-apply'
              ? 'bg-blue-600 text-white shadow-md shadow-blue-600/30'
              : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
          }`}
        >
          <CalendarPlus className="w-4 h-4" />
          <span>Apply for Lab Absence Permission</span>
        </button>

        {/* 6. Absence Labs & Quizzes */}
        <button
          onClick={() => setActiveSection('absence-list')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeSection === 'absence-list'
              ? 'bg-blue-600 text-white shadow-md shadow-blue-600/30'
              : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
          }`}
        >
          <ClipboardList className="w-4 h-4" />
          <span>Absence Labs &amp; Quizzes</span>
          {absenceAssignedWork.length > 0 && (
            <span className="px-1.5 py-0.2 rounded-full bg-purple-500/30 text-purple-200 text-[10px] font-mono tabular-nums">
              {absenceAssignedWork.length}
            </span>
          )}
        </button>

        {/* 7. My Profile */}
        <button
          onClick={() => setActiveSection('profile')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeSection === 'profile'
              ? 'bg-blue-600 text-white shadow-md shadow-blue-600/30'
              : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
          }`}
        >
          <UserIcon className="w-4 h-4" />
          <span>My Profile</span>
        </button>

        {/* Real-Time Decision Notifications Bell */}
        <div className="ml-auto">
          <NotificationBell
            role={user.role}
            onNewNotification={(_notif, req) => {
              if (req) {
                setAbsenceRequests((prev) => {
                  const exists = prev.some((r) => r.id === req.id);
                  return exists ? prev.map((r) => (r.id === req.id ? req : r)) : [req, ...prev];
                });
              } else {
                refreshAbsenceRequests();
              }
              refreshAbsenceAssignedWork();
            }}
            onRequestUpdated={(req) => {
              setAbsenceRequests((prev) => prev.map((r) => (r.id === req.id ? req : r)));
              refreshAbsenceAssignedWork();
            }}
          />
        </div>

      </div>

      {/* Render Active Section Component */}
      <div>
        {activeSection === 'labs' && (
          <div className="space-y-8">
            <AssignedLabsTab
              assignments={assignments}
              onStartAssignment={handleStartAssignment}
              isLoading={isLoading}
              onRefresh={loadData}
            />

            {/* Assigned Quizzes Overview directly on Student Dashboard */}
            {!isLoading && (
              <div className="space-y-4 pt-4 border-t border-slate-800/80">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold text-white flex items-center gap-2">
                      <HelpCircle className="w-5 h-5 text-purple-400" />
                      <span>Assigned Online Quizzes</span>
                    </h2>
                    <p className="text-xs text-slate-400">
                      Quizzes assigned by faculty for your branch, semester, and batch.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedQuizId(null);
                      setActiveSection('quizzes');
                    }}
                    className="flex items-center gap-1.5 text-xs font-semibold text-purple-300 hover:text-purple-200 px-3 py-1.5 rounded-lg bg-purple-500/10 border border-purple-500/30 transition cursor-pointer"
                  >
                    <span>Open Quizzes Section ({quizzes.length})</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                {quizzes.length === 0 ? (
                  <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 text-center text-xs text-slate-400">
                    No quizzes assigned yet for your branch, semester, or batch.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {quizzes.map((quiz) => {
                      const isAttempted = Boolean((quiz as any).attempt_id) || ((quiz as any).score !== undefined && (quiz as any).score !== null);
                      const score = (quiz as any).score;
                      const isStartedByFaculty = Boolean(quiz.is_started);
                      const isQuizAccessible = isAttempted || isStartedByFaculty;
                      const lockReasonMessage = 'Waiting for faculty to click Start Quiz. Student access opens once faculty starts the quiz.';

                      return (
                        <div
                          key={quiz.id}
                          className="bg-slate-900 border border-slate-800 hover:border-purple-500/40 rounded-2xl p-5 shadow-lg flex flex-col justify-between space-y-4 transition"
                        >
                          <div className="space-y-2.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-purple-500/20 text-purple-300 border border-purple-500/30 uppercase tracking-wider">
                                {quiz.branch} • Sem {quiz.semester} • {quiz.batch && quiz.batch !== 'all' ? `Batch ${quiz.batch}` : 'All Batches'}
                              </span>
                              {isAttempted ? (
                                <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 flex items-center gap-1">
                                  <CheckCircle2 className="w-3 h-3" /> Submitted ({score}/{quiz.total_marks})
                                </span>
                              ) : !isStartedByFaculty ? (
                                <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 flex items-center gap-1">
                                  <Lock className="w-3 h-3 text-amber-400" />
                                  Waiting for Faculty Start
                                </span>
                              ) : (
                                <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                                  Started • Open
                                </span>
                              )}
                            </div>

                            <h3 className="text-sm font-bold text-white">{quiz.title}</h3>
                            {quiz.instructions && (
                              <p className="text-xs text-slate-400 line-clamp-2">{quiz.instructions}</p>
                            )}

                            <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-400 bg-slate-950/60 p-2.5 rounded-xl border border-slate-800/80">
                              <div>
                                Total Marks: <strong className="text-slate-200">{quiz.total_marks}</strong>
                              </div>
                              <div>
                                Time Limit: <strong className="text-slate-200">{quiz.duration_minutes} Mins</strong>
                              </div>
                              {(quiz.assigned_date || quiz.slot_start_time) && (
                                <div className="col-span-2 flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-800/70">
                                  <span className="flex items-center gap-1 text-cyan-300 font-mono">
                                    <Clock className="w-3 h-3 shrink-0" />
                                    {quiz.slot_start_time || '00:00'} – {quiz.slot_end_time || '23:59'} (24h)
                                  </span>
                                  {quiz.assigned_date && (
                                    <span className="flex items-center gap-1 text-slate-400 font-mono text-[10px]">
                                      <Calendar className="w-3 h-3 shrink-0" />
                                      {quiz.assigned_date}
                                      {quiz.due_date && quiz.due_date !== quiz.assigned_date ? ` → ${quiz.due_date}` : ''}
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>

                            {quiz.question_link && isQuizAccessible && (
                              <a
                                href={quiz.question_link}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/30 text-xs text-blue-300 transition"
                              >
                                <span className="flex items-center gap-1.5 font-semibold truncate">
                                  <Link2 className="w-3.5 h-3.5 shrink-0" />
                                  <span className="truncate">Question Link Attached</span>
                                </span>
                                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                              </a>
                            )}

                            {!isAttempted && !isQuizAccessible && (
                              <div className="bg-amber-950/30 border border-amber-500/30 rounded-xl p-2.5 text-[11px] text-amber-200 flex items-start gap-2">
                                <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                                <span>{lockReasonMessage}</span>
                              </div>
                            )}
                          </div>

                          <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between gap-2">
                            <span className="text-[11px] text-slate-500">Faculty: {quiz.faculty_name}</span>

                            {!isQuizAccessible ? (
                              <button
                                type="button"
                                disabled
                                title={lockReasonMessage}
                                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-slate-800 border border-slate-700 text-slate-400 text-xs font-bold cursor-not-allowed opacity-75"
                              >
                                <Lock className="w-3.5 h-3.5 text-amber-400" />
                                <span>Waiting for Start</span>
                              </button>
                            ) : (quiz.question_count ?? 1) === 0 && quiz.question_link ? (
                              <a
                                href={quiz.question_link}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold shadow-md shadow-blue-600/30 transition"
                              >
                                <span>Open Question Link</span>
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleOpenQuizFromDashboard(quiz.id)}
                                className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                                  isAttempted
                                    ? 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
                                    : 'bg-purple-600 hover:bg-purple-500 text-white shadow-md shadow-purple-600/30'
                                }`}
                              >
                                <span>{isAttempted ? 'Review Quiz' : 'Start Quiz'}</span>
                                <ArrowRight className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {activeSection === 'workspace' && (
          <CodingWorkspaceTab
            currentAssignment={currentAssignment}
            workspaceLock={workspaceLock}
            onClearAssignment={() => {
              setCurrentAssignment(null);
              setActiveSection('labs');
            }}
            onSubmissionSuccess={() => {
              loadData();
              setActiveSection('progress');
            }}
          />
        )}

        {activeSection === 'quizzes' && (
          <AssignedQuizzesTab
            user={user}
            initialQuizId={selectedQuizId}
            onClearInitialQuiz={() => setSelectedQuizId(null)}
            onQuizUpdated={loadData}
          />
        )}

        {activeSection === 'progress' && (
          <MyProgressTab />
        )}

        {(activeSection === 'absence-apply' || activeSection === 'absence-list') && (
          <LabAbsenceTab
            mode={activeSection === 'absence-apply' ? 'apply' : 'list'}
            requests={absenceRequests}
            onRefreshRequests={refreshAbsenceRequests}
            assignedWork={absenceAssignedWork}
            onRefreshAssignedWork={refreshAbsenceAssignedWork}
            onStartAssignment={handleStartAssignment}
            onOpenQuiz={handleOpenQuizFromDashboard}
            onSwitchMode={(nextMode) =>
              setActiveSection(nextMode === 'apply' ? 'absence-apply' : 'absence-list')
            }
          />
        )}

        {activeSection === 'profile' && (
          <MyProfileTab
            user={user}
          />
        )}
      </div>

    </div>
  );
};
