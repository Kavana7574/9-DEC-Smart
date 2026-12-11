import React, { useEffect, useState } from 'react';
import { api } from '../../services/api.ts';
import { MyProgressResponse, MyProgressAssignment } from '../../types.ts';
import { 
  TrendingUp, 
  Cpu, 
  CheckCircle2, 
  Clock, 
  Award, 
  AlertCircle,
  FileCode2,
  Sparkles,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
  Info
} from 'lucide-react';

export const MyProgressTab: React.FC = () => {
  const [data, setData] = useState<MyProgressResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    async function load() {
      try {
        setIsLoading(true);
        const res = await api.getMyProgress();
        setData(res);
      } catch (err: any) {
        setError(err.message || 'Failed to load progress details');
      } finally {
        setIsLoading(false);
      }
    }
    load();
  }, []);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center p-12 text-slate-400">
        <div className="w-8 h-8 border-2 border-blue-500 border-t-transparent rounded-full animate-spin mr-3" />
        <span>Loading your laboratory progress and performance metrics...</span>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 text-center space-y-2">
        <AlertCircle className="w-8 h-8 text-rose-400 mx-auto" />
        <p className="text-xs text-rose-300">{error || 'Could not load progress'}</p>
      </div>
    );
  }

  const { metrics, assignments } = data;

  const toggleExpand = (id: string) => {
    setExpandedId(prev => (prev === id ? null : id));
  };

  return (
    <div className="space-y-6">
      
      {/* Title */}
      <div>
        <h2 className="text-base font-bold text-white flex items-center gap-2">
          <TrendingUp className="w-5 h-5 text-blue-400" />
          Academic Progress & Performance Analysis
        </h2>
        <p className="text-xs text-slate-400">
          Real-time record of your assigned laboratory programs, automated 100-mark evaluations, execution limits, and faculty feedback.
        </p>
      </div>

      {/* 4 Required Metric Summary Cards (Requirement 1C) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        
        {/* 1. Total Assignments */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between text-slate-400 text-xs">
            <span>Total Assignments</span>
            <FileCode2 className="w-4 h-4 text-blue-400" />
          </div>
          <div className="text-2xl font-extrabold text-white font-mono">
            {metrics.totalAssigned}
          </div>
          <div className="text-[11px] text-slate-400">
            Published Laboratory Programs
          </div>
        </div>

        {/* 2. Completed Assignments */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between text-slate-400 text-xs">
            <span>Completed Assignments</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-2xl font-extrabold text-emerald-300 font-mono">
            {metrics.completedCount}
          </div>
          <div className="text-[11px] text-slate-400">
            Submitted Laboratory Solutions
          </div>
        </div>

        {/* 3. Pending Assignments */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between text-slate-400 text-xs">
            <span>Pending Assignments</span>
            <Clock className="w-4 h-4 text-amber-400" />
          </div>
          <div className="text-2xl font-extrabold text-amber-300 font-mono">
            {metrics.pendingCount}
          </div>
          <div className="text-[11px] text-slate-400">
            Awaiting Completion / In Progress
          </div>
        </div>

        {/* 4. Automatically Calculated Performance */}
        <div className="bg-slate-900 border border-blue-500/30 rounded-2xl p-4 space-y-2 relative overflow-hidden shadow-lg shadow-blue-500/5">
          <div className="flex items-center justify-between text-slate-400 text-xs">
            <span className="text-blue-300 font-semibold">Automatic Performance</span>
            <Award className="w-4 h-4 text-blue-400" />
          </div>
          <div className="text-2xl font-extrabold text-blue-400 font-mono">
            {metrics.overallPerformance} <span className="text-sm font-normal text-slate-400">/ 100</span>
          </div>
          <div className="text-[10px] text-slate-400">
            Weighted 100-mark automated model
          </div>
        </div>

      </div>

      {/* Weighted Lab & Viva Evaluation Breakdown & Execution Rules */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-purple-400" />
            Weighted Lab &amp; Viva Evaluation Breakdown &amp; Execution Rules
          </h3>
          <span className="text-[10px] text-purple-300 font-mono bg-purple-950/60 border border-purple-500/30 px-2 py-0.5 rounded">
            Hands-on Execution (60–70%) + Viva/Quiz (15–20%) + Lab Journal (10–15%) = 100%
          </span>
        </div>
        
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-[11px]">
          <div className="bg-slate-950 p-3 rounded-xl border border-purple-500/30">
            <span className="text-slate-400 block text-[10px]">1. Hands-on Execution</span>
            <strong className="text-purple-300 font-mono text-sm">60–70%</strong>
            <span className="text-[10px] text-slate-400 block mt-0.5">7 free runs • &gt;7 runs: -1 mark/run • Ctrl+C/Ctrl+V: entire execution marks deducted</span>
          </div>
          <div className="bg-slate-950 p-3 rounded-xl border border-slate-800">
            <span className="text-slate-400 block text-[10px]">2. Viva-Voce / Quiz</span>
            <strong className="text-amber-300 font-mono text-sm">15–20%</strong>
            <span className="text-[10px] text-slate-500 block mt-0.5">Scaled from viva/quizzes allocated to your batch</span>
          </div>
          <div className="bg-slate-950 p-3 rounded-xl border border-slate-800">
            <span className="text-slate-400 block text-[10px]">3. Lab Journal (Record)</span>
            <strong className="text-emerald-300 font-mono text-sm">10–15%</strong>
            <span className="text-[10px] text-slate-500 block mt-0.5">Uploaded directly by faculty for your lab journal</span>
          </div>
        </div>

        <p className="text-[11px] text-slate-400 leading-relaxed">
          <strong>Execution &amp; Allocation Scaling:</strong> Up to <strong>7 code executions</strong> are free. Every execution beyond 7 deducts <strong>1 mark</strong> from Hands-on Execution, and <strong>Copy/Paste (Ctrl+C or Ctrl+V)</strong> immediately deducts the entire <strong>Hands-on Execution</strong> marks. Scores automatically scale to the marks your faculty allocated to Lab and Viva/Quiz.
        </p>
      </div>

      {/* Assigned Labs & Automatic Performance Breakdown Table */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
        <div className="px-5 py-3.5 border-b border-slate-800 bg-slate-950/60 flex items-center justify-between">
          <h3 className="text-xs font-bold text-slate-200 uppercase tracking-wider flex items-center gap-2">
            <FileCode2 className="w-4 h-4 text-blue-400" />
            Assigned Laboratory Programs, Marks & Faculty Feedback
          </h3>
          <span className="text-xs text-slate-400 font-mono">
            {assignments.length} Assignment{assignments.length === 1 ? '' : 's'}
          </span>
        </div>

        {assignments.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No lab assignments have been allocated yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-300">
              <thead className="bg-slate-950 text-[11px] uppercase tracking-wider text-slate-400 font-mono border-b border-slate-800">
                <tr>
                  <th className="py-3 px-4">Lab #</th>
                  <th className="py-3 px-4">Title</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Executions</th>
                  <th className="py-3 px-4">Penalty</th>
                  <th className="py-3 px-4">Calculated Score</th>
                  <th className="py-3 px-4">Faculty Marks & Feedback</th>
                  <th className="py-3 px-4 text-right">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {assignments.map((item: MyProgressAssignment) => {
                  const isExpanded = expandedId === item.assignmentId;
                  const finalScore = item.evaluation?.finalScore ?? 0;
                  const penalty = item.executionPenalty;
                  const execWeight = item.evaluation?.executionWeight ?? 65;

                  return (
                    <React.Fragment key={item.assignmentId}>
                      <tr className="hover:bg-slate-800/40 transition">
                        <td className="py-3.5 px-4 font-mono font-bold text-blue-400">
                          Lab {item.labNumber}
                        </td>
                        <td className="py-3.5 px-4">
                          <span className="font-semibold text-white block">{item.title}</span>
                          <span className="text-[10px] text-slate-400 font-mono">{item.subject} • Due: {item.dueDate}</span>
                        </td>
                        <td className="py-3.5 px-4 space-y-1">
                          <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                            item.status === 'Submitted'
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                              : item.status === 'In Progress'
                              ? 'bg-blue-500/20 text-blue-300 border border-blue-500/30'
                              : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                          }`}>
                            {item.status}
                          </span>
                          {(() => {
                            const verdict = item.evaluation?.codeVerdict || item.submission?.codeVerdict;
                            if (!verdict || verdict === 'Pending') return null;
                            return (
                              <span className={`block w-fit px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                                verdict === 'Correct'
                                  ? 'bg-emerald-950/70 text-emerald-300 border border-emerald-500/30'
                                  : verdict === 'Partial'
                                  ? 'bg-amber-950/70 text-amber-300 border border-amber-500/30'
                                  : 'bg-rose-950/70 text-rose-300 border border-rose-500/40'
                              }`}>
                                {verdict === 'Correct' ? 'Code: Correct' : verdict === 'Partial' ? 'Code: Partial' : 'Code: Wrong (0 Marks)'}
                              </span>
                            );
                          })()}
                        </td>
                        <td className="py-3.5 px-4 font-mono">
                          <span className="text-white font-semibold">{item.totalExecutions}</span>
                          <span className="text-slate-400 text-[10px] block">
                            {item.remainingFreeExecutions > 0 ? `${item.remainingFreeExecutions} free left (of 7)` : '7 free limit used'}
                          </span>
                        </td>
                        <td className="py-3.5 px-4 font-mono font-bold space-y-1">
                          {item.evaluation?.copyPasteDetected && (
                            <span className="block w-fit text-rose-300 bg-rose-500/15 px-2 py-0.5 rounded border border-rose-500/40 text-[10px]">
                              -{execWeight} (Copy/Paste)
                            </span>
                          )}
                          {penalty > 0 ? (
                            <span className="inline-block text-rose-400 bg-rose-500/10 px-2 py-0.5 rounded border border-rose-500/20">
                              -{penalty} Run{penalty === 1 ? '' : 's'} (&gt;7)
                            </span>
                          ) : !item.evaluation?.copyPasteDetected ? (
                            <span className="text-emerald-400 text-[11px]">0 (Free)</span>
                          ) : null}
                        </td>
                        <td className="py-3.5 px-4 font-mono font-bold">
                          <span className="text-base text-blue-400">
                            {finalScore}
                          </span>
                          <span className="text-[10px] text-slate-400 font-normal"> / 100</span>
                          {item.evaluation?.allocatedTotalMarks !== undefined && (
                            <span className="block text-[10px] text-slate-400 font-normal">
                              {item.evaluation.allocatedEarnedMarks ?? 0} / {item.evaluation.allocatedTotalMarks} allocated
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 px-4 max-w-xs">
                          {item.submission?.marksObtained !== null && item.submission?.marksObtained !== undefined ? (
                            <div>
                              <span className="font-mono font-bold text-emerald-300">
                                {item.submission.marksObtained} / {item.maxMarks}
                              </span>
                              {item.submission.feedback && (
                                <p className="text-[11px] text-slate-300 italic truncate mt-0.5">
                                  "{item.submission.feedback}"
                                </p>
                              )}
                            </div>
                          ) : item.status === 'Submitted' ? (
                            <span className="text-blue-300 text-[11px] italic">Submitted • Pending faculty review</span>
                          ) : (
                            <span className="text-slate-500 text-[11px] italic">Not submitted</span>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-right">
                          <button
                            onClick={() => toggleExpand(item.assignmentId)}
                            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs transition cursor-pointer"
                            title="Toggle Factor Breakdown"
                          >
                            {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                          </button>
                        </td>
                      </tr>

                      {/* Expandable Weighted Breakdown Row */}
                      {isExpanded && item.evaluation && (() => {
                        const vivaWeight = item.evaluation.vivaWeight ?? 20;
                        const journalWeight = item.evaluation.journalWeight ?? 15;
                        const hasViva = Boolean(item.evaluation.hasAllocatedViva);
                        const labAllocated = item.evaluation.labAllocatedMarks ?? item.maxMarks;
                        const vivaAllocated = item.evaluation.vivaAllocatedMarks ?? 0;
                        const totalAllocated = item.evaluation.allocatedTotalMarks ?? labAllocated;
                        const earnedAllocated = item.evaluation.allocatedEarnedMarks ?? 0;

                        return (
                          <tr className="bg-slate-950/80">
                            <td colSpan={8} className="p-4 border-t border-b border-slate-800">
                              <div className="space-y-3">
                                <div className="text-xs font-bold text-white uppercase tracking-wider flex flex-wrap items-center justify-between gap-2">
                                  <span>Weighted Evaluation Breakdown for Lab {item.labNumber} ({execWeight}% / {vivaWeight}% / {journalWeight}%)</span>
                                  <span className="font-mono text-purple-400">
                                    Final Score: {item.evaluation.finalScore} / 100 ({earnedAllocated} / {totalAllocated} Allocated)
                                  </span>
                                </div>

                                <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
                                  <div className={`bg-slate-900 p-2.5 rounded-xl border ${item.evaluation.copyPasteDetected ? 'border-rose-500/40' : 'border-purple-500/30'}`}>
                                    <span className="text-slate-400 text-[10px] block">1. Hands-on Execution</span>
                                    <span className={`text-sm font-bold font-mono ${item.evaluation.copyPasteDetected ? 'text-rose-400' : 'text-purple-400'}`}>
                                      {item.evaluation.conductionMarks} <span className="text-[10px] font-normal text-slate-400">/ {execWeight}%</span>
                                    </span>
                                  </div>

                                  <div className="bg-slate-900 p-2.5 rounded-xl border border-slate-800">
                                    <span className="text-slate-400 text-[10px] block">2. Viva-Voce / Quiz</span>
                                    {hasViva ? (
                                      <span className="text-sm font-bold text-amber-400 font-mono">
                                        {item.evaluation.quizMarks} <span className="text-[10px] font-normal text-slate-400">/ {vivaWeight}%</span>
                                      </span>
                                    ) : (
                                      <span className="text-xs font-semibold text-slate-400 font-mono block mt-0.5">
                                        Not Allocated (0 / {vivaWeight}%)
                                      </span>
                                    )}
                                  </div>

                                  <div className="bg-slate-900 p-2.5 rounded-xl border border-slate-800">
                                    <span className="text-slate-400 text-[10px] block">3. Lab Journal (Faculty)</span>
                                    <span className="text-sm font-bold text-emerald-400 font-mono">
                                      {item.evaluation.recordMarks} <span className="text-[10px] font-normal text-slate-400">/ {journalWeight}%</span>
                                    </span>
                                  </div>

                                  <div className="bg-slate-900 p-2.5 rounded-xl border border-rose-500/30">
                                    <span className="text-rose-400 text-[10px] block">Deductions Applied</span>
                                    <span className="text-sm font-bold text-rose-400 font-mono">
                                      {item.evaluation.copyPasteDetected
                                        ? `-${execWeight} (Copy/Paste)`
                                        : item.evaluation.executionPenalty > 0
                                        ? `-${item.evaluation.executionPenalty} (>7 Runs)`
                                        : '0'}
                                    </span>
                                  </div>
                                </div>

                                <div className="text-[11px] text-slate-400 font-mono bg-slate-900/50 p-2 rounded-lg border border-slate-800 flex flex-wrap items-center justify-between gap-2">
                                  <span>
                                    Exec ({item.evaluation.conductionMarks}/{execWeight}) + {hasViva ? `Viva (${item.evaluation.quizMarks}/${vivaWeight}) + ` : ''}Journal ({item.evaluation.recordMarks}/{journalWeight}) = {item.evaluation.finalScore} / 100
                                  </span>
                                  <span className="text-cyan-300">
                                    Allocated Basis: Lab ({labAllocated}) + Viva ({vivaAllocated}) = {earnedAllocated} / {totalAllocated}
                                  </span>
                                  {item.evaluation.copyPasteDetected && (
                                    <span className="text-rose-400 font-semibold">
                                      Copy/Paste (Ctrl+C / Ctrl+V) penalty active
                                    </span>
                                  )}
                                </div>

                                {item.evaluation.codeVerdict && item.evaluation.codeVerdict !== 'Pending' && (
                                  <div className={`text-[11px] p-2.5 rounded-lg border flex flex-wrap items-center justify-between gap-2 ${
                                    item.evaluation.codeVerdict === 'Correct'
                                      ? 'bg-emerald-950/30 border-emerald-500/30 text-emerald-200'
                                      : item.evaluation.codeVerdict === 'Partial'
                                      ? 'bg-amber-950/30 border-amber-500/30 text-amber-200'
                                      : 'bg-rose-950/40 border-rose-500/40 text-rose-200'
                                  }`}>
                                    <div>
                                      <strong className="uppercase tracking-wider mr-2">
                                        Code Check: {item.evaluation.codeVerdict} ({item.evaluation.suitabilityScore ?? 0}%)
                                      </strong>
                                      <span>
                                        {item.evaluation.codeValidationReason || item.submission?.validationReason || ''}
                                      </span>
                                    </div>
                                  </div>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })()}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

    </div>
  );
};

