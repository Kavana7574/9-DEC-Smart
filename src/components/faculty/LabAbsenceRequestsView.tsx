import React, { useState, useEffect } from 'react';
import { LabAbsenceRequest } from '../../types.ts';
import { api } from '../../services/api.ts';
import { AbsenceRequestDetailModal } from '../common/AbsenceRequestDetailModal.tsx';
import {
  CalendarCheck2,
  Filter,
  CheckCircle2,
  XCircle,
  Clock,
  FileText,
  Eye,
  RotateCcw,
  Loader2,
  AlertCircle,
  BookPlus
} from 'lucide-react';
import { FacultyAbsenceAssignmentItem } from '../../types.ts';
import { AssignAbsenceWorkModal } from './AssignAbsenceWorkModal.tsx';

interface LabAbsenceRequestsViewProps {
  externalRefreshSignal?: number;
  onCountsChanged?: (counts: { total: number; pending: number; approved: number; rejected: number }) => void;
}

export const LabAbsenceRequestsView: React.FC<LabAbsenceRequestsViewProps> = ({
  externalRefreshSignal = 0,
  onCountsChanged,
}) => {
  const [requests, setRequests] = useState<LabAbsenceRequest[]>([]);
  const [counts, setCounts] = useState({ total: 0, pending: 0, approved: 0, rejected: 0 });
  const [filterOptions, setFilterOptions] = useState<{
    departments: string[];
    branches: string[];
    semesters: number[];
    batches: string[];
    subjects: string[];
  }>({ departments: [], branches: [], semesters: [], batches: [], subjects: [] });

  const [deptFilter, setDeptFilter] = useState<string>('all');
  const [branchFilter, setBranchFilter] = useState<string>('all');
  const [semesterFilter, setSemesterFilter] = useState<string>('all');
  const [batchFilter, setBatchFilter] = useState<string>('all');
  const [subjectFilter, setSubjectFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');

  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedRequest, setSelectedRequest] = useState<LabAbsenceRequest | null>(null);
  const [assignModalReq, setAssignModalReq] = useState<LabAbsenceRequest | null>(null);
  const [makeupByUsn, setMakeupByUsn] = useState<Record<string, FacultyAbsenceAssignmentItem[]>>({});

  const loadRequests = async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, makeupRes] = await Promise.all([
        api.getFacultyLabAbsenceRequests({
          department: deptFilter,
          branch: branchFilter,
          semester: semesterFilter,
          batch: batchFilter,
          subject: subjectFilter,
          status: statusFilter,
        }),
        api.getFacultyAbsenceAssignments().catch(() => ({ assignments: [] as FacultyAbsenceAssignmentItem[] })),
      ]);

      const grouped: Record<string, FacultyAbsenceAssignmentItem[]> = {};
      for (const m of makeupRes.assignments || []) {
        const key = m.student_usn.toUpperCase();
        if (!grouped[key]) grouped[key] = [];
        grouped[key].push(m);
      }
      setMakeupByUsn(grouped);

      setRequests(res.requests || []);
      setCounts(res.counts || { total: 0, pending: 0, approved: 0, rejected: 0 });
      setFilterOptions(
        res.filterOptions || {
          departments: [],
          branches: [],
          semesters: [],
          batches: [],
          subjects: [],
        }
      );
      if (onCountsChanged && res.counts) {
        onCountsChanged(res.counts);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load lab absence requests.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadRequests();
  }, [
    deptFilter,
    branchFilter,
    semesterFilter,
    batchFilter,
    subjectFilter,
    statusFilter,
    externalRefreshSignal,
  ]);

  const resetFilters = () => {
    setDeptFilter('all');
    setBranchFilter('all');
    setSemesterFilter('all');
    setBatchFilter('all');
    setSubjectFilter('all');
    setStatusFilter('all');
  };

  return (
    <div className="space-y-5">
      {/* Header & Summary Counts */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-lg flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-extrabold text-white flex items-center gap-2">
            <CalendarCheck2 className="w-5 h-5 text-purple-400" />
            <span>Lab Absence Permission Requests</span>
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Review advance lab absence permissions submitted by students in your assigned departments, branches, semesters, batches, and subjects.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => setStatusFilter('all')}
            className={`px-3 py-1.5 rounded-xl border font-bold tabular-nums cursor-pointer transition ${
              statusFilter === 'all'
                ? 'bg-slate-800 border-slate-600 text-white'
                : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
            }`}
          >
            All ({counts.total})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('Pending')}
            className={`px-3 py-1.5 rounded-xl border font-bold tabular-nums cursor-pointer transition ${
              statusFilter === 'Pending'
                ? 'bg-amber-500/20 border-amber-500/50 text-amber-200'
                : 'bg-slate-950 border-slate-800 text-amber-300/80 hover:border-amber-500/30'
            }`}
          >
            Pending ({counts.pending})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('Approved')}
            className={`px-3 py-1.5 rounded-xl border font-bold tabular-nums cursor-pointer transition ${
              statusFilter === 'Approved'
                ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-200'
                : 'bg-slate-950 border-slate-800 text-emerald-300/80 hover:border-emerald-500/30'
            }`}
          >
            Approved ({counts.approved})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('Rejected')}
            className={`px-3 py-1.5 rounded-xl border font-bold tabular-nums cursor-pointer transition ${
              statusFilter === 'Rejected'
                ? 'bg-rose-500/20 border-rose-500/50 text-rose-200'
                : 'bg-slate-950 border-slate-800 text-rose-300/80 hover:border-rose-500/30'
            }`}
          >
            Rejected ({counts.rejected})
          </button>
        </div>
      </div>

      {/* Filters Bar */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="font-bold text-slate-300 flex items-center gap-1.5">
            <Filter className="w-3.5 h-3.5 text-purple-400" />
            <span>Filter Requests</span>
          </span>
          <button
            type="button"
            onClick={resetFilters}
            className="flex items-center gap-1 text-[11px] font-semibold text-slate-400 hover:text-white cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Reset</span>
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          <select
            value={deptFilter}
            onChange={(e) => setDeptFilter(e.target.value)}
            aria-label="Department filter"
            className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-200 outline-none"
          >
            <option value="all">All Departments</option>
            {filterOptions.departments.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>

          <select
            value={branchFilter}
            onChange={(e) => setBranchFilter(e.target.value)}
            aria-label="Branch filter"
            className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-200 outline-none"
          >
            <option value="all">All Branches</option>
            {filterOptions.branches.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>

          <select
            value={semesterFilter}
            onChange={(e) => setSemesterFilter(e.target.value)}
            aria-label="Semester filter"
            className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-200 outline-none"
          >
            <option value="all">All Semesters</option>
            {filterOptions.semesters.map((s) => (
              <option key={s} value={String(s)}>
                Sem {s}
              </option>
            ))}
          </select>

          <select
            value={batchFilter}
            onChange={(e) => setBatchFilter(e.target.value)}
            aria-label="Batch filter"
            className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-200 outline-none"
          >
            <option value="all">All Batches</option>
            {filterOptions.batches.map((b) => (
              <option key={b} value={b}>
                Batch {b}
              </option>
            ))}
          </select>

          <select
            value={subjectFilter}
            onChange={(e) => setSubjectFilter(e.target.value)}
            aria-label="Subject filter"
            className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-200 outline-none"
          >
            <option value="all">All Subjects</option>
            {filterOptions.subjects.map((sub) => (
              <option key={sub} value={sub}>
                {sub}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Status filter"
            className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-200 outline-none"
          >
            <option value="all">All Statuses</option>
            <option value="Pending">Pending</option>
            <option value="Approved">Approved</option>
            <option value="Rejected">Rejected</option>
          </select>
        </div>
      </div>

      {error && (
        <div className="bg-rose-950/40 border border-rose-500/40 rounded-xl p-4 text-xs text-rose-200 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Requests Table */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-lg">
        {loading ? (
          <div className="p-8 flex items-center justify-center gap-2 text-xs text-slate-400">
            <Loader2 className="w-4 h-4 animate-spin text-purple-400" />
            <span>Loading lab absence requests...</span>
          </div>
        ) : requests.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400">
            No lab absence requests match your current filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-950/80 border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="py-3 px-4 font-bold">Student</th>
                  <th className="py-3 px-4 font-bold">Cohort</th>
                  <th className="py-3 px-4 font-bold">Subject &amp; Session</th>
                  <th className="py-3 px-4 font-bold">Reason &amp; Doc</th>
                  <th className="py-3 px-4 font-bold">Status</th>
                  <th className="py-3 px-4 font-bold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {requests.map((req) => {
                  const statusClass =
                    req.status === 'Approved'
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                      : req.status === 'Rejected'
                      ? 'bg-rose-500/20 text-rose-300 border-rose-500/30'
                      : 'bg-amber-500/20 text-amber-300 border-amber-500/30';

                  const StatusIcon =
                    req.status === 'Approved'
                      ? CheckCircle2
                      : req.status === 'Rejected'
                      ? XCircle
                      : Clock;

                  return (
                    <tr key={req.id} className="hover:bg-slate-800/40 transition">
                      <td className="py-3.5 px-4 align-top">
                        <div className="font-bold text-white">{req.student_name}</div>
                        <div className="font-mono text-[11px] text-blue-300">{req.student_usn}</div>
                      </td>
                      <td className="py-3.5 px-4 align-top text-slate-300 tabular-nums">
                        <div className="font-semibold">{req.branch}</div>
                        <div className="text-[11px] text-slate-400">
                          Sem {req.semester} • Batch {req.batch}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 align-top">
                        <div className="font-semibold text-white">{req.subject_name}</div>
                        <div className="text-[11px] text-cyan-300 font-mono tabular-nums mt-0.5">
                          {req.lab_session_date} ({req.lab_start_time}–{req.lab_end_time})
                        </div>
                      </td>
                      <td className="py-3.5 px-4 align-top max-w-xs">
                        <p className="text-slate-300 line-clamp-2">{req.reason}</p>
                        {req.supporting_document_url && (
                          <span className="inline-flex items-center gap-1 mt-1 text-[10px] text-blue-300 font-semibold">
                            <FileText className="w-3 h-3" />
                            <span>{req.supporting_document_name || 'Document'}</span>
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 align-top">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${statusClass}`}
                        >
                          <StatusIcon className="w-3 h-3" />
                          <span>{req.status}</span>
                        </span>
                        {req.faculty_comment && (
                          <p className="text-[10px] text-slate-400 mt-1 line-clamp-1">
                            &ldquo;{req.faculty_comment}&rdquo;
                          </p>
                        )}
                        {(makeupByUsn[req.student_usn.toUpperCase()] || []).length > 0 && (
                          <div className="flex flex-wrap gap-1 mt-1.5">
                            {(makeupByUsn[req.student_usn.toUpperCase()] || []).map((m) => (
                              <span
                                key={m.id}
                                className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
                                  m.item_type === 'lab'
                                    ? 'bg-blue-500/15 border-blue-500/30 text-blue-300'
                                    : 'bg-purple-500/15 border-purple-500/30 text-purple-300'
                                }`}
                              >
                                {m.item_type === 'lab' ? 'Lab:' : 'Quiz:'} {m.item_title}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 align-top text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {req.status !== 'Rejected' && (
                            <button
                              type="button"
                              onClick={() => setAssignModalReq(req)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-600/20 hover:bg-blue-600 border border-blue-500/40 text-blue-200 hover:text-white font-bold transition cursor-pointer"
                              title="Assign a Lab Program or Quiz for this absence"
                            >
                              <BookPlus className="w-3.5 h-3.5" />
                              <span>Assign Lab / Quiz</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setSelectedRequest(req)}
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold transition cursor-pointer ${
                              req.status === 'Pending'
                                ? 'bg-purple-600 hover:bg-purple-500 text-white shadow-md shadow-purple-600/20'
                                : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
                            }`}
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>{req.status === 'Pending' ? 'Review' : 'View'}</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <AbsenceRequestDetailModal
        request={selectedRequest}
        canDecide={true}
        onClose={() => setSelectedRequest(null)}
        onUpdated={() => {
          loadRequests();
        }}
      />

      <AssignAbsenceWorkModal
        isOpen={Boolean(assignModalReq)}
        studentName={assignModalReq?.student_name || ''}
        studentUsn={assignModalReq?.student_usn || ''}
        absenceDate={assignModalReq?.lab_session_date}
        subjectName={assignModalReq?.subject_name}
        absenceRequestId={assignModalReq?.id || null}
        onClose={() => setAssignModalReq(null)}
        onAssigned={() => {
          loadRequests();
        }}
      />
    </div>
  );
};
