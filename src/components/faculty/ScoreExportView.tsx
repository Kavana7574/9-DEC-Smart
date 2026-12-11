import React, { useState, useEffect } from 'react';
import { ALL_BRANCHES, ALL_SEMESTERS, ALL_BATCHES, ScoreExportStudent } from '../../types.ts';
import { api } from '../../services/api.ts';
import { downloadScoresXlsx } from '../../utils/excelSpreadsheets.ts';
import {
  Download,
  FileSpreadsheet,
  Filter,
  Search,
  RefreshCw,
  Users,
  Award,
  CheckCircle2,
  Building2,
  Layers,
  AlertCircle
} from 'lucide-react';

export const ScoreExportView: React.FC = () => {
  const [branch, setBranch] = useState<string>('all');
  const [semester, setSemester] = useState<string>('all');
  const [batch, setBatch] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const [students, setStudents] = useState<ScoreExportStudent[]>([]);
  const [availableBatches, setAvailableBatches] = useState<string[]>(ALL_BATCHES);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [downloadSuccess, setDownloadSuccess] = useState<string | null>(null);

  const loadScores = async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const res = await api.getFacultyScoresExport({
        branch,
        semester,
        batch,
        search: searchQuery.trim() || undefined
      });
      setStudents(res.students || []);
      const mergedBatches = Array.from(
        new Set([...(res.availableBatches || []), ...ALL_BATCHES])
      ).sort();
      setAvailableBatches(mergedBatches);
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to load student scores.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadScores();
  }, [branch, semester, batch]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    loadScores();
  };

  const escapeCsvCell = (value: string | number | null | undefined): string => {
    const str = value === null || value === undefined ? '' : String(value);
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const buildFilterSlug = () => {
    const bSlug = branch === 'all' ? 'AllBranches' : branch.replace(/[^a-zA-Z0-9]+/g, '');
    const sSlug = semester === 'all' ? 'AllSem' : `Sem${semester}`;
    const batchSlug = batch === 'all' ? 'AllBatches' : `Batch_${batch.replace(/[^a-zA-Z0-9]+/g, '')}`;
    const dateSlug = new Date().toISOString().split('T')[0];
    return `SMARTLAB_Scores_${bSlug}_${sSlug}_${batchSlug}_${dateSlug}`;
  };

  const handleDownloadCsv = () => {
    if (students.length === 0) return;

    const headers = [
      'USN',
      'Student Name',
      'Email',
      'Branch',
      'Semester',
      'Batch',
      'Assigned Labs',
      'Submitted Labs',
      'Evaluated Labs',
      'Total Code Runs',
      'Execution Penalty (>7 runs)',
      'Copy/Paste Violations',
      'Hands-on Exec (60-70%)',
      'Viva/Quiz (15-20%)',
      'Lab Journal (10-15%)',
      'Allocated Earned',
      'Allocated Total',
      'Final Score (/100)'
    ];

    const rows = students.map((st) => [
      st.usn,
      st.name,
      st.email,
      st.branch,
      st.semester,
      st.batch,
      st.assignedLabs,
      st.submittedLabs,
      st.evaluatedLabs,
      st.totalExecutions,
      st.totalPenaltyDeducted,
      st.copyPasteViolations ?? 0,
      st.conductionMarks ?? 0,
      st.quizMarks ?? 0,
      st.recordMarks ?? 0,
      st.allocatedEarnedMarks ?? 0,
      st.allocatedTotalMarks ?? 0,
      st.overallScore
    ]);

    const csvLines = [
      headers.map(escapeCsvCell).join(','),
      ...rows.map((row) => row.map(escapeCsvCell).join(','))
    ];

    const csvContent = '\uFEFF' + csvLines.join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const filename = `${buildFilterSlug()}.csv`;

    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    setDownloadSuccess(`Downloaded ${filename} (${students.length} student record${students.length === 1 ? '' : 's'}).`);
    setTimeout(() => setDownloadSuccess(null), 5000);
  };

  const handleDownloadExcel = () => {
    if (students.length === 0) return;
    const filename = `${buildFilterSlug()}.xlsx`;
    downloadScoresXlsx(filename, students, { branch, semester, batch });
    setDownloadSuccess(`Downloaded Excel workbook ${filename} (${students.length} student record${students.length === 1 ? '' : 's'}).`);
    setTimeout(() => setDownloadSuccess(null), 5000);
  };

  const avgOverall = students.length > 0
    ? Math.round(students.reduce((sum, s) => sum + s.overallScore, 0) / students.length)
    : 0;
  const totalSubmitted = students.reduce((sum, s) => sum + s.submittedLabs, 0);
  const totalQuizAttempts = students.reduce((sum, s) => sum + s.quizzesAttempted, 0);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-xl flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <FileSpreadsheet className="w-5 h-5 text-emerald-400" />
            Download Student Scores
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Select Branch, Semester, and Batch to preview and download student lab, quiz, and overall score sheets as Excel (.xlsx) or CSV.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={loadScores}
            disabled={isLoading}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          <button
            onClick={handleDownloadExcel}
            disabled={isLoading || students.length === 0}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold shadow-lg shadow-emerald-600/25 transition cursor-pointer"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>Download Excel (.xlsx) ({students.length})</span>
          </button>

          <button
            onClick={handleDownloadCsv}
            disabled={isLoading || students.length === 0}
            title="Download plain CSV format"
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed text-slate-200 border border-slate-700 text-xs font-semibold transition cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>.csv</span>
          </button>
        </div>
      </div>

      {/* Feedback Banners */}
      {downloadSuccess && (
        <div className="flex items-center gap-2 p-3 bg-emerald-500/10 border border-emerald-500/30 rounded-xl text-xs text-emerald-300">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{downloadSuccess}</span>
        </div>
      )}

      {errorMsg && (
        <div className="flex items-center gap-2 p-3 bg-rose-500/10 border border-rose-500/30 rounded-xl text-xs text-rose-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Selection Filters: Branch, Semester, Batch & Search */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 shadow-lg space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          {/* Branch */}
          <div>
            <label className="block text-[11px] font-semibold text-slate-400 mb-1.5 flex items-center gap-1.5">
              <Building2 className="w-3.5 h-3.5 text-purple-400" />
              Select Branch
            </label>
            <select
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white font-medium focus:outline-none focus:border-purple-500 cursor-pointer"
            >
              <option value="all">All Branches</option>
              {ALL_BRANCHES.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.id} — {b.name}
                </option>
              ))}
            </select>
          </div>

          {/* Semester */}
          <div>
            <label className="block text-[11px] font-semibold text-slate-400 mb-1.5 flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-blue-400" />
              Select Semester
            </label>
            <select
              value={semester}
              onChange={(e) => setSemester(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white font-medium focus:outline-none focus:border-purple-500 cursor-pointer"
            >
              <option value="all">All Semesters</option>
              {ALL_SEMESTERS.map((s) => (
                <option key={s} value={String(s)}>
                  Semester {s}
                </option>
              ))}
            </select>
          </div>

          {/* Batch */}
          <div>
            <label className="block text-[11px] font-semibold text-slate-400 mb-1.5 flex items-center gap-1.5">
              <Filter className="w-3.5 h-3.5 text-emerald-400" />
              Select Batch
            </label>
            <select
              value={batch}
              onChange={(e) => setBatch(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white font-medium focus:outline-none focus:border-purple-500 cursor-pointer"
            >
              <option value="all">All Batches</option>
              {availableBatches.map((b) => (
                <option key={b} value={b}>
                  {b.startsWith('B') ? `Batch ${b}` : `${b} Batch`}
                </option>
              ))}
            </select>
          </div>

          {/* Search */}
          <form onSubmit={handleSearchSubmit}>
            <label className="block text-[11px] font-semibold text-slate-400 mb-1.5 flex items-center gap-1.5">
              <Search className="w-3.5 h-3.5 text-slate-400" />
              Filter by Name / USN
            </label>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search USN or Name..."
                className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-purple-500"
              />
              <button
                type="submit"
                className="px-3 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-semibold cursor-pointer"
              >
                Go
              </button>
            </div>
          </form>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-800/80 text-xs">
          <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3 flex items-center justify-between">
            <div>
              <span className="text-[10px] text-slate-400 uppercase block">Matching Students</span>
              <strong className="text-lg font-mono text-white">{students.length}</strong>
            </div>
            <Users className="w-4 h-4 text-blue-400" />
          </div>

          <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3 flex items-center justify-between">
            <div>
              <span className="text-[10px] text-slate-400 uppercase block">Avg Overall Score</span>
              <strong className="text-lg font-mono text-purple-300">{avgOverall}%</strong>
            </div>
            <Award className="w-4 h-4 text-purple-400" />
          </div>

          <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3 flex items-center justify-between">
            <div>
              <span className="text-[10px] text-slate-400 uppercase block">Labs Submitted</span>
              <strong className="text-lg font-mono text-emerald-300">{totalSubmitted}</strong>
            </div>
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
          </div>

          <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3 flex items-center justify-between">
            <div>
              <span className="text-[10px] text-slate-400 uppercase block">Quiz Attempts</span>
              <strong className="text-lg font-mono text-amber-300">{totalQuizAttempts}</strong>
            </div>
            <FileSpreadsheet className="w-4 h-4 text-amber-400" />
          </div>
        </div>
      </div>

      {/* Preview Table */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
        <div className="px-5 py-3.5 border-b border-slate-800 bg-slate-950/60 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold text-white uppercase tracking-wider">
            Score Sheet Preview ({students.length} Students)
          </span>
          <span className="text-[11px] font-mono text-slate-400">
            {branch === 'all' ? 'All Branches' : branch} • {semester === 'all' ? 'All Semesters' : `Sem ${semester}`} • {batch === 'all' ? 'All Batches' : `Batch ${batch}`}
          </span>
        </div>

        {isLoading ? (
          <div className="p-12 text-center text-slate-400 text-xs">
            Calculating student scores...
          </div>
        ) : students.length === 0 ? (
          <div className="p-12 text-center text-slate-500 text-xs space-y-1">
            <p className="text-slate-300 font-semibold">No students match the selected Branch, Semester, and Batch.</p>
            <p>Try selecting a different filter combination or register students in this batch.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-300">
              <thead className="bg-slate-950 text-[11px] uppercase tracking-wider text-slate-400 font-mono border-b border-slate-800">
                <tr>
                  <th className="py-3 px-4">USN</th>
                  <th className="py-3 px-4">Student Name</th>
                  <th className="py-3 px-4">Branch &amp; Sem</th>
                  <th className="py-3 px-4">Batch</th>
                  <th className="py-3 px-4">Hands-on Exec (60-70%)</th>
                  <th className="py-3 px-4">Viva/Quiz (15-20%)</th>
                  <th className="py-3 px-4">Lab Journal (10-15%)</th>
                  <th className="py-3 px-4">Allocated Pool</th>
                  <th className="py-3 px-4">Runs / Penalty</th>
                  <th className="py-3 px-4 text-right">Total (/100)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {students.map((st) => {
                  const execWeight = st.executionWeight ?? 65;
                  const vivaWeight = st.vivaWeight ?? 20;
                  const journalWeight = st.journalWeight ?? 15;
                  return (
                  <tr key={st.usn} className="hover:bg-slate-800/40 transition">
                    <td className="py-3 px-4 font-mono font-bold text-blue-400">{st.usn}</td>
                    <td className="py-3 px-4 font-semibold text-white">{st.name}</td>
                    <td className="py-3 px-4 text-slate-300">{st.branch} • Sem {st.semester}</td>
                    <td className="py-3 px-4">
                      <span className="px-2 py-0.5 rounded bg-purple-500/15 border border-purple-500/30 text-purple-300 font-mono text-[11px] font-bold">
                        {st.batch}
                      </span>
                    </td>
                    <td className="py-3 px-4 font-mono text-purple-300">
                      {st.conductionMarks ?? 0} <span className="text-[10px] text-slate-500">/ {execWeight}%</span>
                    </td>
                    <td className="py-3 px-4 font-mono text-amber-300">
                      {st.quizMarks ?? 0} <span className="text-[10px] text-slate-500">/ {vivaWeight}%</span>
                    </td>
                    <td className="py-3 px-4 font-mono text-emerald-300">
                      {st.recordMarks ?? 0} <span className="text-[10px] text-slate-500">/ {journalWeight}%</span>
                    </td>
                    <td className="py-3 px-4 font-mono text-cyan-300">
                      {st.allocatedEarnedMarks ?? 0} / {st.allocatedTotalMarks ?? 0}
                    </td>
                    <td className="py-3 px-4 font-mono text-[11px]">
                      <span className="text-slate-200">{st.totalExecutions}</span>
                      {(st.copyPasteViolations || 0) > 0 && (
                        <span className="text-rose-400 ml-1">(-{execWeight} C/P)</span>
                      )}
                      {st.totalPenaltyDeducted > 0 && (
                        <span className="text-rose-400 ml-1">(-{st.totalPenaltyDeducted})</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-mono font-extrabold text-purple-300 text-sm">
                      {st.overallScore}
                    </td>
                  </tr>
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
