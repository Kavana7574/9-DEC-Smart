import React, { useState, useEffect } from 'react';
import { LabAbsenceRequest } from '../../types.ts';
import { api } from '../../services/api.ts';
import {
  X,
  Calendar,
  Clock,
  FileText,
  Download,
  Eye,
  CheckCircle2,
  XCircle,
  MessageSquare,
  User as UserIcon,
  AlertCircle,
  Loader2,
  Building2,
  BookOpen,
  BookPlus
} from 'lucide-react';
import { AssignAbsenceWorkModal } from '../faculty/AssignAbsenceWorkModal.tsx';

interface AbsenceRequestDetailModalProps {
  request: LabAbsenceRequest | null;
  canDecide: boolean;
  onClose: () => void;
  onUpdated?: (updated: LabAbsenceRequest) => void;
}

export const AbsenceRequestDetailModal: React.FC<AbsenceRequestDetailModalProps> = ({
  request,
  canDecide,
  onClose,
  onUpdated,
}) => {
  const [comment, setComment] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState<'Approved' | 'Rejected' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [docLoading, setDocLoading] = useState<boolean>(false);
  const [docError, setDocError] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewType, setPreviewType] = useState<string>('');
  const [showAssignModal, setShowAssignModal] = useState<boolean>(false);

  useEffect(() => {
    setComment(request?.faculty_comment || '');
    setError(null);
    setDocError(null);
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
    }
    setPreviewType('');
  }, [request?.id]);

  useEffect(() => {
    return () => {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  if (!request) return null;

  const handlePreviewDocument = async () => {
    if (!request.supporting_document_url) return;
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
      return;
    }
    setDocLoading(true);
    setDocError(null);
    try {
      const { blobUrl, contentType } = await api.fetchAbsenceDocumentBlob(request.supporting_document_url);
      setPreviewUrl(blobUrl);
      setPreviewType(contentType);
    } catch (err: any) {
      setDocError(err.message || 'Could not load supporting document.');
    } finally {
      setDocLoading(false);
    }
  };

  const handleDownloadDocument = async () => {
    if (!request.supporting_document_url) return;
    setDocLoading(true);
    setDocError(null);
    try {
      const { blobUrl } = await api.fetchAbsenceDocumentBlob(request.supporting_document_url);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = request.supporting_document_name || 'supporting_document';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 2_000);
    } catch (err: any) {
      setDocError(err.message || 'Could not download supporting document.');
    } finally {
      setDocLoading(false);
    }
  };

  const handleDecision = async (decision: 'Approved' | 'Rejected') => {
    setIsSubmitting(decision);
    setError(null);
    try {
      const res = await api.decideLabAbsenceRequest(request.id, decision, comment.trim());
      if (onUpdated) {
        onUpdated(res.request);
      }
      onClose();
    } catch (err: any) {
      setError(err.message || `Failed to ${decision.toLowerCase()} request.`);
    } finally {
      setIsSubmitting(null);
    }
  };

  const statusBadge =
    request.status === 'Approved'
      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      : request.status === 'Rejected'
      ? 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      : 'bg-amber-500/20 text-amber-300 border-amber-500/30';

  const statusLabel =
    request.status === 'Approved'
      ? 'Approved – Permission granted.'
      : request.status === 'Rejected'
      ? 'Rejected – Permission not granted.'
      : 'Pending – Waiting for faculty approval.';

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl bg-slate-900 border border-slate-700/80 rounded-2xl shadow-2xl overflow-hidden my-6"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 bg-slate-950/80 border-b border-slate-800 flex items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h3 className="text-base font-bold text-white">Lab Absence Permission Request</h3>
              <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${statusBadge}`}>
                {request.status}
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">{statusLabel}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close details modal"
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-5 max-h-[75vh] overflow-y-auto text-xs">
          {/* Student Metadata Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-950/60 border border-slate-800 rounded-xl p-4">
            <div className="flex items-start gap-2.5">
              <UserIcon className="w-4 h-4 text-blue-400 mt-0.5 shrink-0" />
              <div>
                <span className="text-[11px] text-slate-400 block">Student &amp; USN</span>
                <span className="font-bold text-white">{request.student_name}</span>
                <span className="font-mono text-blue-300 block">{request.student_usn}</span>
              </div>
            </div>

            <div className="flex items-start gap-2.5">
              <Building2 className="w-4 h-4 text-purple-400 mt-0.5 shrink-0" />
              <div>
                <span className="text-[11px] text-slate-400 block">Department / Branch • Sem &amp; Batch</span>
                <span className="font-semibold text-white">
                  {request.department} / {request.branch}
                </span>
                <span className="text-slate-300 block tabular-nums">
                  Semester {request.semester} • Batch {request.batch}
                </span>
              </div>
            </div>

            <div className="flex items-start gap-2.5">
              <BookOpen className="w-4 h-4 text-emerald-400 mt-0.5 shrink-0" />
              <div>
                <span className="text-[11px] text-slate-400 block">Subject Name</span>
                <span className="font-bold text-white">{request.subject_name}</span>
              </div>
            </div>

            <div className="flex items-start gap-2.5">
              <Calendar className="w-4 h-4 text-cyan-400 mt-0.5 shrink-0" />
              <div>
                <span className="text-[11px] text-slate-400 block">Lab Session Date &amp; Time</span>
                <span className="font-semibold text-white font-mono tabular-nums">
                  {request.lab_session_date}
                </span>
                <span className="text-cyan-300 font-mono flex items-center gap-1 tabular-nums">
                  <Clock className="w-3 h-3" />
                  {request.lab_start_time} – {request.lab_end_time}
                </span>
              </div>
            </div>
          </div>

          {/* Reason */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Reason for Absence
            </label>
            <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-3.5 text-slate-200 leading-relaxed whitespace-pre-wrap">
              {request.reason}
            </div>
          </div>

          {/* Supporting Document */}
          <div className="space-y-2">
            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Supporting Document
            </label>
            {request.supporting_document_url ? (
              <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-slate-200 min-w-0">
                    <FileText className="w-4 h-4 text-blue-400 shrink-0" />
                    <span className="font-medium truncate">
                      {request.supporting_document_name || 'Attached Document'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handlePreviewDocument}
                      disabled={docLoading}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-semibold transition cursor-pointer"
                    >
                      {docLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Eye className="w-3.5 h-3.5" />}
                      <span>{previewUrl ? 'Hide Preview' : 'Preview'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadDocument}
                      disabled={docLoading}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 text-blue-300 border border-blue-500/30 font-semibold transition cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download</span>
                    </button>
                  </div>
                </div>

                {docError && (
                  <p className="text-rose-400 text-[11px] flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{docError}</span>
                  </p>
                )}

                {previewUrl && (
                  <div className="border border-slate-800 rounded-lg overflow-hidden bg-slate-900">
                    {previewType.startsWith('image/') ? (
                      <img
                        src={previewUrl}
                        alt={request.supporting_document_name || 'Supporting Document'}
                        className="max-h-72 w-full object-contain mx-auto"
                      />
                    ) : (
                      <iframe
                        src={previewUrl}
                        title={request.supporting_document_name || 'Supporting Document Preview'}
                        className="w-full h-72 bg-white"
                      />
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="bg-slate-950/50 border border-slate-800/80 rounded-xl p-3 text-slate-400">
                No supporting document attached.
              </div>
            )}
          </div>

          {/* Existing Faculty Decision Comment (for decided requests or student view) */}
          {(request.status !== 'Pending' || !canDecide) && request.faculty_comment && (
            <div className="space-y-1.5">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <MessageSquare className="w-3.5 h-3.5 text-purple-400" />
                <span>Faculty Comment {request.faculty_name ? `(${request.faculty_name})` : ''}</span>
              </label>
              <div className="bg-purple-950/20 border border-purple-500/30 rounded-xl p-3.5 text-slate-200 whitespace-pre-wrap">
                {request.faculty_comment}
              </div>
            </div>
          )}

          {/* Faculty Assign Lab / Quiz for Absence */}
          {canDecide && request.status !== 'Rejected' && (
            <div className="pt-2 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-blue-950/20 border rounded-xl p-3.5">
              <div>
                <p className="font-bold text-blue-200">Assign Makeup Lab Program or Quiz</p>
                <p className="text-[11px] text-slate-400">
                  Any lab or quiz you assign here will appear in {request.student_name}&apos;s Student Dashboard under Absence Labs &amp; Quizzes.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAssignModal(true)}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold shadow-md shadow-blue-600/25 transition cursor-pointer shrink-0"
              >
                <BookPlus className="w-3.5 h-3.5" />
                <span>Assign Lab / Quiz</span>
              </button>
            </div>
          )}

          {/* Faculty Approve / Reject Controls */}
          {canDecide && request.status === 'Pending' && (
            <div className="space-y-3 pt-2 border-t border-slate-800">
              <div className="space-y-1.5">
                <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                  <MessageSquare className="w-3.5 h-3.5 text-slate-400" />
                  <span>Faculty Comment (Optional)</span>
                </label>
                <textarea
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  rows={2}
                  placeholder="Add an optional explanation or note for the student..."
                  className="w-full bg-slate-950 border border-slate-700 focus:border-purple-500 rounded-xl px-3.5 py-2.5 text-xs text-white placeholder-slate-500 outline-none resize-y"
                />
              </div>

              {error && (
                <div className="bg-rose-950/40 border border-rose-500/40 rounded-xl px-3.5 py-2.5 text-rose-300 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2.5">
                <button
                  type="button"
                  disabled={isSubmitting !== null}
                  onClick={() => handleDecision('Rejected')}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600/20 hover:bg-rose-600 text-rose-200 hover:text-white border border-rose-500/40 font-bold transition cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting === 'Rejected' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <XCircle className="w-3.5 h-3.5" />
                  )}
                  <span>Reject Request</span>
                </button>
                <button
                  type="button"
                  disabled={isSubmitting !== null}
                  onClick={() => handleDecision('Approved')}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold shadow-lg shadow-emerald-600/25 transition cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting === 'Approved' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  )}
                  <span>Approve Permission</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {canDecide && (
        <AssignAbsenceWorkModal
          isOpen={showAssignModal}
          studentName={request.student_name}
          studentUsn={request.student_usn}
          absenceDate={request.lab_session_date}
          subjectName={request.subject_name}
          absenceRequestId={request.id}
          onClose={() => setShowAssignModal(false)}
          onAssigned={() => {
            if (onUpdated) onUpdated(request);
          }}
        />
      )}
    </div>
  );
};
