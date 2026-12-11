import React, { useState, useEffect } from 'react';
import {
  LabAbsenceRequest,
  LabAbsenceSubjectOption,
  AbsenceAssignedWorkItem,
  Assignment
} from '../../types.ts';
import { api } from '../../services/api.ts';
import { AbsenceRequestDetailModal } from '../common/AbsenceRequestDetailModal.tsx';
import {
  CalendarPlus,
  ClipboardList,
  CheckCircle2,
  XCircle,
  Clock,
  FileText,
  Upload,
  AlertCircle,
  Edit3,
  Eye,
  Loader2,
  Trash2,
  Lock,
  FileCode2,
  HelpCircle,
  PlayCircle,
  ArrowRight,
  ExternalLink,
  Award,
  RefreshCw,
  ChevronDown,
  ChevronUp
} from 'lucide-react';

interface LabAbsenceTabProps {
  mode: 'apply' | 'list';
  requests: LabAbsenceRequest[];
  onRefreshRequests: () => Promise<void> | void;
  assignedWork?: AbsenceAssignedWorkItem[];
  onRefreshAssignedWork?: () => Promise<void> | void;
  onStartAssignment?: (assignment: Assignment) => void;
  onOpenQuiz?: (quizId: string) => void;
  onSwitchMode?: (mode: 'apply' | 'list') => void;
}

export const LabAbsenceTab: React.FC<LabAbsenceTabProps> = ({
  mode,
  requests,
  onRefreshRequests,
  assignedWork = [],
  onRefreshAssignedWork,
  onStartAssignment,
  onOpenQuiz,
  onSwitchMode,
}) => {
  const [studentProfile, setStudentProfile] = useState<{
    name: string;
    usn: string;
    department: string;
    branch: string;
    semester: number;
    batch: string;
  } | null>(null);
  const [subjectOptions, setSubjectOptions] = useState<LabAbsenceSubjectOption[]>([]);
  const [loadingOptions, setLoadingOptions] = useState<boolean>(true);

  // Form fields (used for both new application and editing a Pending request)
  const [editingId, setEditingId] = useState<string | null>(null);
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>('');
  const [subjectName, setSubjectName] = useState<string>('');
  const [labSessionDate, setLabSessionDate] = useState<string>('');
  const [labStartTime, setLabStartTime] = useState<string>('09:00');
  const [labEndTime, setLabEndTime] = useState<string>('11:00');
  const [reason, setReason] = useState<string>('');
  const [docPayload, setDocPayload] = useState<{ fileName: string; base64Data: string } | null>(null);
  const [removeExistingDoc, setRemoveExistingDoc] = useState<boolean>(false);

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);

  const [viewingRequest, setViewingRequest] = useState<LabAbsenceRequest | null>(null);
  const [showRequestHistory, setShowRequestHistory] = useState<boolean>(false);
  const [refreshingWork, setRefreshingWork] = useState<boolean>(false);

  const todayIso = new Date().toISOString().split('T')[0];

  useEffect(() => {
    let active = true;
    async function loadOptions() {
      setLoadingOptions(true);
      try {
        const res = await api.getLabAbsenceOptions();
        if (!active) return;
        setStudentProfile(res.student);
        setSubjectOptions(res.subjects || []);
      } catch (err) {
        console.error('Failed to load lab absence options:', err);
      } finally {
        if (active) setLoadingOptions(false);
      }
    }
    loadOptions();
    return () => {
      active = false;
    };
  }, []);

  const resetForm = () => {
    setEditingId(null);
    setSelectedSubjectId('');
    setSubjectName('');
    setLabSessionDate('');
    setLabStartTime('09:00');
    setLabEndTime('11:00');
    setReason('');
    setDocPayload(null);
    setRemoveExistingDoc(false);
    setFormError(null);
  };

  const handleSelectAllocatedLab = (labId: string) => {
    setSelectedSubjectId(labId);
    const found = subjectOptions.find((s) => s.id === labId);
    if (found) {
      setSubjectName(found.subject || found.title);
      if (found.assigned_date && found.assigned_date >= todayIso) {
        setLabSessionDate(found.assigned_date);
      }
      if (found.slot_start_time) setLabStartTime(found.slot_start_time);
      if (found.slot_end_time) setLabEndTime(found.slot_end_time);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    setFormError(null);
    if (!file) {
      setDocPayload(null);
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      setFormError('Supporting document must be smaller than 5 MB.');
      e.target.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (result) {
        setDocPayload({ fileName: file.name, base64Data: result });
        setRemoveExistingDoc(false);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFormSuccess(null);

    const cleanSubject = subjectName.trim();
    const cleanReason = reason.trim();

    if (!cleanSubject || !labSessionDate || !labStartTime || !labEndTime || !cleanReason) {
      setFormError('Please fill in Subject Name, Lab Session Date, Lab Time, and Reason.');
      return;
    }
    if (labEndTime <= labStartTime) {
      setFormError('Lab End Time must be later than Lab Start Time.');
      return;
    }

    const selectedDateTime = new Date(`${labSessionDate}T${labStartTime}:00`);
    if (Number.isNaN(selectedDateTime.getTime()) || selectedDateTime.getTime() <= Date.now()) {
      setFormError('Permission can only be requested for upcoming future lab sessions.');
      return;
    }

    setSubmitting(true);
    try {
      const timezoneOffset = new Date().getTimezoneOffset();

      if (editingId) {
        await api.updateLabAbsenceRequest(editingId, {
          subjectName: cleanSubject,
          labSessionDate,
          labStartTime,
          labEndTime,
          reason: cleanReason,
          timezoneOffset,
          removeDocument: removeExistingDoc,
          supportingDocument: docPayload,
        });
        setFormSuccess('Lab absence permission request updated successfully. Status remains Pending.');
      } else {
        const res = await api.createLabAbsenceRequest({
          department: studentProfile?.department,
          subjectId: selectedSubjectId || null,
          subjectName: cleanSubject,
          labSessionDate,
          labStartTime,
          labEndTime,
          reason: cleanReason,
          timezoneOffset,
          supportingDocument: docPayload,
        });
        setFormSuccess(
          res.message ||
            'Lab absence permission request submitted successfully. Status set to Pending and your faculty has been notified.'
        );
      }

      resetForm();
      await onRefreshRequests();
    } catch (err: any) {
      setFormError(err.message || 'Failed to submit lab absence permission request.');
    } finally {
      setSubmitting(false);
    }
  };

  const startEditingPending = (req: LabAbsenceRequest) => {
    if (req.status !== 'Pending') return;
    setEditingId(req.id);
    setSelectedSubjectId(req.subject_id || '');
    setSubjectName(req.subject_name);
    setLabSessionDate(req.lab_session_date);
    setLabStartTime(req.lab_start_time);
    setLabEndTime(req.lab_end_time);
    setReason(req.reason);
    setDocPayload(null);
    setRemoveExistingDoc(false);
    setFormError(null);
    setFormSuccess(null);
    if (onSwitchMode) {
      onSwitchMode('apply');
    }
  };

  if (mode === 'apply') {
    return (
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-xl space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
            <div>
              <h2 className="text-lg font-extrabold text-white flex items-center gap-2">
                <CalendarPlus className="w-5 h-5 text-blue-400" />
                <span>
                  {editingId
                    ? 'Edit Pending Lab Absence Request'
                    : 'Apply for Lab Absence Permission'}
                </span>
              </h2>
              <p className="text-xs text-slate-400 mt-1">
                Request prior approval before an upcoming lab session. Your assigned faculty will receive an instant notification.
              </p>
            </div>
            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
              >
                Cancel Edit
              </button>
            )}
          </div>

          {formSuccess && (
            <div className="bg-emerald-950/40 border border-emerald-500/40 rounded-xl p-4 text-xs text-emerald-200 flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold text-emerald-300">Request Submitted (Pending)</p>
                  <p className="mt-0.5">{formSuccess}</p>
                </div>
              </div>
              {onSwitchMode && (
                <button
                  type="button"
                  onClick={() => onSwitchMode('list')}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold shrink-0 cursor-pointer"
                >
                  Absence Labs &amp; Quizzes &rarr;
                </button>
              )}
            </div>
          )}

          {formError && (
            <div className="bg-rose-950/40 border border-rose-500/40 rounded-xl p-3.5 text-xs text-rose-200 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4 text-xs">
            {/* Auto-fetched Student Info */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 bg-slate-950/70 border border-slate-800 rounded-xl p-4">
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                  Student Name
                </label>
                <div className="font-bold text-white mt-0.5">
                  {loadingOptions ? 'Loading...' : studentProfile?.name || '—'}
                </div>
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                  USN / Student ID
                </label>
                <div className="font-mono font-bold text-blue-300 mt-0.5">
                  {loadingOptions ? 'Loading...' : studentProfile?.usn || '—'}
                </div>
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                  Department / Branch
                </label>
                <div className="font-semibold text-slate-200 mt-0.5">
                  {loadingOptions ? 'Loading...' : studentProfile?.branch || '—'}
                </div>
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                  Semester &amp; Batch
                </label>
                <div className="font-semibold text-slate-200 mt-0.5 tabular-nums">
                  {loadingOptions
                    ? 'Loading...'
                    : `Sem ${studentProfile?.semester ?? '—'} • Batch ${studentProfile?.batch || 'A'}`}
                </div>
              </div>
            </div>

            {/* Optional quick-fill from assigned labs */}
            {subjectOptions.length > 0 && (
              <div className="space-y-1.5">
                <label className="text-[11px] font-semibold text-slate-300 block">
                  Select From Allocated Labs (Optional Quick-Fill)
                </label>
                <select
                  value={selectedSubjectId}
                  onChange={(e) => handleSelectAllocatedLab(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 focus:border-blue-500 rounded-xl px-3.5 py-2.5 text-slate-200 outline-none"
                >
                  <option value="">-- Choose an allocated lab or type Subject Name below --</option>
                  {subjectOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.subject} — Lab {opt.lab_number}: {opt.title}
                      {opt.assigned_date ? ` (${opt.assigned_date})` : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Subject Name */}
            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold text-slate-300 block">
                Subject Name <span className="text-rose-400">*</span>
              </label>
              <input
                type="text"
                required
                value={subjectName}
                onChange={(e) => setSubjectName(e.target.value)}
                placeholder="e.g. Data Structures & Algorithms Lab"
                className="w-full bg-slate-950 border border-slate-700 focus:border-blue-500 rounded-xl px-3.5 py-2.5 text-white placeholder-slate-500 outline-none"
              />
            </div>

            {/* Lab Date & Time */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <label className="text-[11px] font-semibold text-slate-300 block">
                  Lab Session Date <span className="text-rose-400">*</span>
                </label>
                <input
                  type="date"
                  required
                  min={todayIso}
                  value={labSessionDate}
                  onChange={(e) => setLabSessionDate(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 focus:border-blue-500 rounded-xl px-3.5 py-2.5 text-white outline-none font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-[11px] font-semibold text-slate-300 block">
                  Lab Start Time <span className="text-rose-400">*</span>
                </label>
                <input
                  type="time"
                  required
                  value={labStartTime}
                  onChange={(e) => setLabStartTime(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 focus:border-blue-500 rounded-xl px-3.5 py-2.5 text-white outline-none font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-[11px] font-semibold text-slate-300 block">
                  Lab End Time <span className="text-rose-400">*</span>
                </label>
                <input
                  type="time"
                  required
                  value={labEndTime}
                  onChange={(e) => setLabEndTime(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 focus:border-blue-500 rounded-xl px-3.5 py-2.5 text-white outline-none font-mono"
                />
              </div>
            </div>

            {/* Reason */}
            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold text-slate-300 block">
                Reason for Not Attending the Lab <span className="text-rose-400">*</span>
              </label>
              <textarea
                required
                rows={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Explain why you need prior permission to be absent from this upcoming lab session..."
                className="w-full bg-slate-950 border border-slate-700 focus:border-blue-500 rounded-xl px-3.5 py-2.5 text-white placeholder-slate-500 outline-none resize-y"
              />
            </div>

            {/* Supporting Document */}
            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold text-slate-300 block">
                Supporting Document (Optional — PDF, PNG, JPG, WEBP, TXT up to 5 MB)
              </label>
              <div className="flex flex-wrap items-center gap-3 bg-slate-950 border border-dashed border-slate-700 rounded-xl p-3.5">
                <label className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold cursor-pointer transition">
                  <Upload className="w-3.5 h-3.5 text-blue-400" />
                  <span>{docPayload ? 'Replace File' : 'Choose Document'}</span>
                  <input
                    type="file"
                    accept=".pdf,.png,.jpg,.jpeg,.webp,.txt"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                </label>
                {docPayload ? (
                  <div className="flex items-center gap-2 text-emerald-300">
                    <FileText className="w-4 h-4" />
                    <span className="font-medium">{docPayload.fileName}</span>
                    <button
                      type="button"
                      onClick={() => setDocPayload(null)}
                      className="text-slate-400 hover:text-rose-400 cursor-pointer"
                      title="Remove selected file"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : editingId && !removeExistingDoc ? (
                  <button
                    type="button"
                    onClick={() => setRemoveExistingDoc(true)}
                    className="text-rose-300 hover:text-rose-200 text-[11px] underline cursor-pointer"
                  >
                    Remove existing attachment (if any)
                  </button>
                ) : (
                  <span className="text-slate-400 text-[11px]">
                    Medical certificate, event OD letter, or parent note (optional).
                  </span>
                )}
              </div>
            </div>

            <div className="pt-2 flex items-center justify-end gap-3">
              <button
                type="submit"
                disabled={submitting}
                className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold shadow-lg shadow-blue-600/25 transition cursor-pointer disabled:opacity-50"
              >
                {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>
                  {editingId ? 'Save Updated Request' : 'Submit Absence Permission Request'}
                </span>
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  // mode === 'list' -> Absence Assigned Labs & Quizzes
  const handleManualRefreshWork = async () => {
    setRefreshingWork(true);
    try {
      await Promise.all([
        Promise.resolve(onRefreshAssignedWork?.()),
        Promise.resolve(onRefreshRequests()),
      ]);
    } finally {
      setRefreshingWork(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-extrabold text-white flex items-center gap-2">
            <ClipboardList className="w-5 h-5 text-blue-400" />
            <span>Absence Assigned Labs &amp; Quizzes</span>
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Labs and quizzes assigned by your faculty for your absences appear here for completion.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onRefreshAssignedWork && (
            <button
              type="button"
              onClick={handleManualRefreshWork}
              disabled={refreshingWork}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold transition cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshingWork ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowRequestHistory((prev) => !prev)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 text-xs font-semibold transition cursor-pointer"
          >
            {showRequestHistory ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
            <span>Submitted Requests ({requests.length})</span>
          </button>
          {onSwitchMode && (
            <button
              type="button"
              onClick={() => {
                resetForm();
                onSwitchMode('apply');
              }}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold shadow-md shadow-blue-600/25 transition cursor-pointer"
            >
              <CalendarPlus className="w-4 h-4" />
              <span>Apply for Permission</span>
            </button>
          )}
        </div>
      </div>

      {/* Primary Section: Faculty-Assigned Labs & Quizzes for Absence */}
      {assignedWork.length === 0 ? (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-8 text-center space-y-2">
          <ClipboardList className="w-10 h-10 text-slate-600 mx-auto" />
          <p className="text-sm font-bold text-white">No Absence Labs or Quizzes Assigned Yet</p>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            Whenever your faculty assigns a makeup lab program or quiz for an absence or approved permission request, it will appear here automatically.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {assignedWork.map((item) => {
            if (item.item_type === 'lab' && item.assignment) {
              const a = item.assignment;
              const isLocked = Boolean(a.attendance_status === 'Absent' && a.is_student_lab_locked);
              const subStatus = a.submission_status || 'Pending';

              return (
                <div
                  key={item.id}
                  className="bg-slate-900 border border-slate-800 hover:border-blue-500/40 rounded-2xl p-5 shadow-lg flex flex-col justify-between space-y-4 transition text-xs"
                >
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-blue-500/15 text-blue-300 border border-blue-500/30 font-bold text-[11px]">
                          <FileCode2 className="w-3.5 h-3.5" />
                          <span>Absence Lab {a.lab_number}</span>
                        </span>
                        <span className="text-[11px] font-semibold text-slate-400">{a.subject}</span>
                      </div>

                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                          subStatus === 'Evaluated'
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                            : subStatus === 'Submitted'
                            ? 'bg-blue-500/15 text-blue-300 border-blue-500/30'
                            : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                        }`}
                      >
                        {subStatus}
                      </span>
                    </div>

                    <div>
                      <h3 className="text-sm font-bold text-white">{a.title}</h3>
                      <p className="text-slate-300 mt-1.5 line-clamp-3 leading-relaxed bg-slate-950/60 border border-slate-800 rounded-xl p-3">
                        {a.problem_statement}
                      </p>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-400 bg-slate-950/50 border border-slate-800/80 rounded-xl p-2.5">
                      <div className="flex items-center gap-1.5">
                        <Award className="w-3.5 h-3.5 text-amber-400" />
                        <span>Max Marks: <strong className="text-slate-200">{a.max_marks}</strong></span>
                      </div>
                      <div>
                        Due: <strong className="text-slate-200 font-mono">{a.due_date}</strong>
                      </div>
                      <div className="col-span-2 truncate">
                        Languages: <strong className="text-slate-200 font-mono">{a.permitted_languages.join(', ')}</strong>
                      </div>
                      {(item.absence_date || item.absence_request?.lab_session_date) && (
                        <div className="col-span-2 text-cyan-300 font-mono">
                          For Absence Date: {item.absence_date || item.absence_request?.lab_session_date}
                          {item.absence_request?.status ? ` (${item.absence_request.status})` : ''}
                        </div>
                      )}
                    </div>

                    {item.note && (
                      <div className="bg-blue-950/30 border border-blue-500/30 rounded-xl p-2.5 text-[11px] text-blue-200">
                        <span className="font-bold text-blue-300">Faculty Note: </span>
                        <span>{item.note}</span>
                      </div>
                    )}

                    {subStatus === 'Evaluated' && a.marks_obtained !== null && a.marks_obtained !== undefined && (
                      <div className="bg-emerald-950/30 border border-emerald-500/30 rounded-xl p-2.5 text-[11px] text-emerald-300 font-bold flex items-center justify-between">
                        <span>Awarded Marks</span>
                        <span>{a.marks_obtained} / {a.max_marks}</span>
                      </div>
                    )}

                    {isLocked && (
                      <div className="bg-rose-950/40 border border-rose-500/40 rounded-xl p-2.5 text-[11px] text-rose-200 flex items-start gap-2">
                        <Lock className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
                        <span>{a.lock_reason || 'Lab access is locked by your faculty.'}</span>
                      </div>
                    )}
                  </div>

                  <div className="pt-3 border-t border-slate-800 flex items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-500">
                      Assigned by: {item.faculty_name || a.faculty_name}
                    </span>

                    {isLocked ? (
                      <button
                        type="button"
                        disabled
                        className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-400 font-bold cursor-not-allowed opacity-75"
                      >
                        <Lock className="w-3.5 h-3.5 text-rose-400" />
                        <span>Locked</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onStartAssignment?.(a)}
                        className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold shadow-md shadow-blue-600/25 transition cursor-pointer"
                      >
                        <PlayCircle className="w-4 h-4" />
                        <span>
                          {subStatus === 'Evaluated'
                            ? 'Review Code'
                            : subStatus === 'Submitted'
                            ? 'Open Workspace'
                            : 'Start Lab in Workspace'}
                        </span>
                      </button>
                    )}
                  </div>
                </div>
              );
            }

            if (item.item_type === 'quiz' && item.quiz) {
              const q = item.quiz;
              const isAttempted =
                Boolean(q.attempt_id) || (q.score !== undefined && q.score !== null);
              const isStarted = Boolean(q.is_started);
              const isAccessible = isAttempted || isStarted;
              const isLinkOnly = (q.question_count ?? 1) === 0 && Boolean(q.question_link);

              return (
                <div
                  key={item.id}
                  className="bg-slate-900 border border-slate-800 hover:border-purple-500/40 rounded-2xl p-5 shadow-lg flex flex-col justify-between space-y-4 transition text-xs"
                >
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-purple-500/20 text-purple-300 border border-purple-500/30 font-bold text-[11px]">
                        <HelpCircle className="w-3.5 h-3.5" />
                        <span>Absence Quiz</span>
                      </span>

                      {isAttempted ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                          <CheckCircle2 className="w-3 h-3" />
                          <span>Submitted ({q.score}/{q.total_marks})</span>
                        </span>
                      ) : isStarted ? (
                        <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                          Started • Open
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                          <Lock className="w-3 h-3 text-amber-400" />
                          <span>Waiting for Faculty Start</span>
                        </span>
                      )}
                    </div>

                    <div>
                      <h3 className="text-sm font-bold text-white">{q.title}</h3>
                      {q.instructions && (
                        <p className="text-slate-400 mt-1 line-clamp-2 leading-relaxed">
                          {q.instructions}
                        </p>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-400 bg-slate-950/50 border border-slate-800/80 rounded-xl p-2.5">
                      <div>
                        Total Marks: <strong className="text-slate-200">{q.total_marks}</strong>
                      </div>
                      <div>
                        Duration: <strong className="text-slate-200">{q.duration_minutes} Mins</strong>
                      </div>
                      <div>
                        Questions: <strong className="text-slate-200">{q.question_count ?? 0}</strong>
                      </div>
                      <div>
                        Batch: <strong className="text-slate-200">{q.batch && q.batch !== 'all' ? q.batch : 'All'}</strong>
                      </div>
                      {(item.absence_date || item.absence_request?.lab_session_date) && (
                        <div className="col-span-2 text-cyan-300 font-mono">
                          For Absence Date: {item.absence_date || item.absence_request?.lab_session_date}
                          {item.absence_request?.status ? ` (${item.absence_request.status})` : ''}
                        </div>
                      )}
                    </div>

                    {item.note && (
                      <div className="bg-purple-950/30 border border-purple-500/30 rounded-xl p-2.5 text-[11px] text-purple-200">
                        <span className="font-bold text-purple-300">Faculty Note: </span>
                        <span>{item.note}</span>
                      </div>
                    )}

                    {!isAccessible && (
                      <div className="bg-amber-950/30 border border-amber-500/30 rounded-xl p-2.5 text-[11px] text-amber-200 flex items-start gap-2">
                        <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                        <span>
                          Waiting for faculty to click Start Quiz. Access opens automatically once started.
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="pt-3 border-t border-slate-800 flex items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-500">
                      Assigned by: {item.faculty_name || q.faculty_name}
                    </span>

                    {!isAccessible ? (
                      <button
                        type="button"
                        disabled
                        className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-400 font-bold cursor-not-allowed opacity-75"
                      >
                        <Lock className="w-3.5 h-3.5 text-amber-400" />
                        <span>Waiting for Start</span>
                      </button>
                    ) : isLinkOnly && q.question_link ? (
                      <a
                        href={q.question_link}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold shadow-md shadow-blue-600/25 transition"
                      >
                        <span>Open Question Link</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onOpenQuiz?.(q.id)}
                        className={`flex items-center gap-1.5 px-4 py-2 rounded-xl font-bold transition cursor-pointer ${
                          isAttempted
                            ? 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
                            : 'bg-purple-600 hover:bg-purple-500 text-white shadow-md shadow-purple-600/25'
                        }`}
                      >
                        <span>{isAttempted ? 'Review Quiz' : 'Start Quiz'}</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            }

            return null;
          })}
        </div>
      )}

      {/* Collapsible Request Status History */}
      {showRequestHistory && (
        <div className="pt-4 border-t border-slate-800 space-y-4">
          <h3 className="text-sm font-bold text-slate-200">
            Submitted Lab Absence Permission Requests ({requests.length})
          </h3>

          {requests.length === 0 ? (
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 text-center text-xs text-slate-400">
              No prior absence permission requests submitted yet.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {requests.map((req) => {
                const statusText =
                  req.status === 'Approved'
                    ? 'Approved – Permission granted.'
                    : req.status === 'Rejected'
                    ? 'Rejected – Permission not granted.'
                    : 'Pending – Waiting for faculty approval.';

                const badgeClass =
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
                  <div
                    key={req.id}
                    className="bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-lg flex flex-col justify-between space-y-4 text-xs"
                  >
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h4 className="text-sm font-bold text-white">{req.subject_name}</h4>
                          <p className="text-[11px] text-slate-400 mt-0.5 font-mono tabular-nums">
                            {req.lab_session_date} • {req.lab_start_time} – {req.lab_end_time}
                          </p>
                        </div>
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border shrink-0 ${badgeClass}`}
                        >
                          <StatusIcon className="w-3 h-3" />
                          <span>{req.status}</span>
                        </span>
                      </div>

                      <div className={`rounded-xl px-3 py-2 border text-[11px] font-semibold ${badgeClass}`}>
                        {statusText}
                      </div>

                      <p className="text-slate-300 line-clamp-2 leading-relaxed">{req.reason}</p>

                      {req.faculty_comment && (
                        <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-2.5 text-[11px] text-slate-300">
                          <span className="font-bold text-purple-300">Faculty Comment: </span>
                          <span>{req.faculty_comment}</span>
                        </div>
                      )}
                    </div>

                    <div className="pt-3 border-t border-slate-800 flex items-center justify-between gap-2">
                      <span className="text-[11px] text-slate-400">
                        {req.supporting_document_url ? 'Document attached' : 'No document'}
                      </span>

                      <div className="flex items-center gap-2">
                        {req.status === 'Pending' ? (
                          <button
                            type="button"
                            onClick={() => startEditingPending(req)}
                            className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-semibold cursor-pointer transition"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>Edit</span>
                          </button>
                        ) : (
                          <span
                            title="Approved or rejected requests cannot be edited"
                            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-500 text-[11px]"
                          >
                            <Lock className="w-3 h-3" />
                            <span>Locked</span>
                          </span>
                        )}

                        <button
                          type="button"
                          onClick={() => setViewingRequest(req)}
                          className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/30 text-blue-300 font-semibold cursor-pointer transition"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Details</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      <AbsenceRequestDetailModal
        request={viewingRequest}
        canDecide={false}
        onClose={() => setViewingRequest(null)}
      />
    </div>
  );
};
