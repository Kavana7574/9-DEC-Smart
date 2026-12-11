import React, { useState, useEffect } from 'react';
import { api } from '../../services/api.ts';
import { FacultyAbsenceAssignmentItem, FacultyAbsenceCatalogResponse } from '../../types.ts';
import {
  X,
  FileCode2,
  HelpCircle,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Trash2,
  Send
} from 'lucide-react';

interface AssignAbsenceWorkModalProps {
  isOpen: boolean;
  studentName: string;
  studentUsn: string;
  absenceDate?: string;
  subjectName?: string;
  absenceRequestId?: string | null;
  attendanceId?: string | null;
  onClose: () => void;
  onAssigned?: (message: string) => void;
}

export const AssignAbsenceWorkModal: React.FC<AssignAbsenceWorkModalProps> = ({
  isOpen,
  studentName,
  studentUsn,
  absenceDate,
  subjectName,
  absenceRequestId = null,
  attendanceId = null,
  onClose,
  onAssigned,
}) => {
  const [catalog, setCatalog] = useState<FacultyAbsenceCatalogResponse>({ labs: [], quizzes: [] });
  const [existingItems, setExistingItems] = useState<FacultyAbsenceAssignmentItem[]>([]);
  const [itemType, setItemType] = useState<'lab' | 'quiz'>('lab');
  const [selectedItemId, setSelectedItemId] = useState<string>('');
  const [note, setNote] = useState<string>('');
  const [startQuizNow, setStartQuizNow] = useState<boolean>(true);
  const [loading, setLoading] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadData = async () => {
    if (!isOpen || !studentUsn) return;
    setLoading(true);
    setError(null);
    try {
      const [catRes, existingRes] = await Promise.all([
        api.getFacultyAbsenceCatalog(),
        api.getFacultyAbsenceAssignments({ studentUsn }),
      ]);
      setCatalog(catRes || { labs: [], quizzes: [] });
      setExistingItems(existingRes.assignments || []);

      if (itemType === 'lab' && catRes.labs.length > 0) {
        setSelectedItemId((curr) => curr || catRes.labs[0].id);
      } else if (itemType === 'quiz' && catRes.quizzes.length > 0) {
        setSelectedItemId((curr) => curr || catRes.quizzes[0].id);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load labs and quizzes.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setSuccess(null);
      setError(null);
      setNote('');
      loadData();
    }
  }, [isOpen, studentUsn]);

  useEffect(() => {
    if (itemType === 'lab') {
      setSelectedItemId(catalog.labs[0]?.id || '');
    } else {
      setSelectedItemId(catalog.quizzes[0]?.id || '');
    }
  }, [itemType, catalog.labs.length, catalog.quizzes.length]);

  if (!isOpen) return null;

  const handleAssign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedItemId) {
      setError(`Please select a ${itemType === 'lab' ? 'Lab Program' : 'Quiz'} to assign.`);
      return;
    }
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await api.assignAbsenceWork({
        studentUsn,
        itemType,
        itemId: selectedItemId,
        absenceRequestId,
        attendanceId,
        absenceDate: absenceDate || new Date().toISOString().split('T')[0],
        subjectName: subjectName || undefined,
        note: note.trim() || undefined,
        startQuizNow: itemType === 'quiz' ? startQuizNow : false,
      });
      setSuccess(res.message);
      setNote('');
      await loadData();
      if (onAssigned) onAssigned(res.message);
    } catch (err: any) {
      setError(err.message || 'Failed to assign work for absence.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRemove = async (id: string) => {
    setRemovingId(id);
    setError(null);
    try {
      await api.deleteAbsenceAssignment(id);
      await loadData();
      if (onAssigned) onAssigned('Removed absence assignment.');
    } catch (err: any) {
      setError(err.message || 'Failed to remove absence assignment.');
    } finally {
      setRemovingId(null);
    }
  };

  const activeList = itemType === 'lab' ? catalog.labs : catalog.quizzes;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl bg-slate-900 border border-slate-700/80 rounded-2xl shadow-2xl overflow-hidden my-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 bg-slate-950/80 border-b border-slate-800 flex items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-bold text-white">Assign Lab or Quiz for Absence</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Student: <strong className="text-white">{studentName}</strong> ({studentUsn})
              {absenceDate ? ` • Absence Date: ${absenceDate}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5 max-h-[75vh] overflow-y-auto text-xs">
          {error && (
            <div className="p-3 bg-rose-500/10 border border-rose-500/30 rounded-xl text-rose-300 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
          {success && (
            <div className="p-3 bg-emerald-500/10 border border-emerald-500/30 rounded-xl text-emerald-300 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{success}</span>
            </div>
          )}

          {/* Type Selector */}
          <form onSubmit={handleAssign} className="space-y-4">
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setItemType('lab')}
                className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border font-bold transition cursor-pointer ${
                  itemType === 'lab'
                    ? 'bg-blue-600/25 border-blue-500 text-blue-200'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                <FileCode2 className="w-4 h-4 text-blue-400" />
                <span>Assign Lab Program ({catalog.labs.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setItemType('quiz')}
                className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border font-bold transition cursor-pointer ${
                  itemType === 'quiz'
                    ? 'bg-purple-600/25 border-purple-500 text-purple-200'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                <HelpCircle className="w-4 h-4 text-purple-400" />
                <span>Assign Quiz ({catalog.quizzes.length})</span>
              </button>
            </div>

            {loading ? (
              <div className="p-4 text-center text-slate-400 flex items-center justify-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
                <span>Loading available labs and quizzes...</span>
              </div>
            ) : activeList.length === 0 ? (
              <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 text-slate-400 text-center">
                No published {itemType === 'lab' ? 'Lab Programs' : 'Quizzes'} available yet. Create and publish one in{' '}
                <strong className="text-slate-200">
                  {itemType === 'lab' ? 'Assign Lab Works' : 'Quiz Management'}
                </strong>{' '}
                first.
              </div>
            ) : (
              <>
                <div>
                  <label className="block font-semibold text-slate-300 mb-1.5">
                    Select {itemType === 'lab' ? 'Published Lab Program' : 'Published Quiz'} *
                  </label>
                  <select
                    value={selectedItemId}
                    onChange={(e) => setSelectedItemId(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-white focus:outline-none focus:border-blue-500"
                  >
                    {itemType === 'lab'
                      ? catalog.labs.map((l) => (
                          <option key={l.id} value={l.id}>
                            Lab {l.lab_number}: {l.title} ({l.subject} • {l.branch} Sem {l.semester} • {l.max_marks}m)
                          </option>
                        ))
                      : catalog.quizzes.map((q) => (
                          <option key={q.id} value={q.id}>
                            {q.title} ({q.branch} Sem {q.semester} • {q.total_marks}m • {q.duration_minutes}m)
                            {q.is_started ? ' [Live]' : ''}
                          </option>
                        ))}
                  </select>
                </div>

                {itemType === 'quiz' && (
                  <label className="flex items-center gap-2 bg-purple-950/25 border border-purple-500/30 rounded-xl p-3 cursor-pointer text-purple-200">
                    <input
                      type="checkbox"
                      checked={startQuizNow}
                      onChange={(e) => setStartQuizNow(e.target.checked)}
                      className="accent-purple-500"
                    />
                    <span>Start this quiz immediately so the student can attempt it right away</span>
                  </label>
                )}

                <div>
                  <label className="block font-semibold text-slate-300 mb-1.5">
                    Note for Student (Optional)
                  </label>
                  <input
                    type="text"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="e.g. Complete this makeup task for your missed lab session"
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={submitting || !selectedItemId}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-bold shadow-md shadow-blue-600/25 transition cursor-pointer"
                  >
                    {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                    <span>Assign to Student&apos;s Absence Tab</span>
                  </button>
                </div>
              </>
            )}
          </form>

          {/* Already Assigned Makeup Work */}
          <div className="pt-4 border-t border-slate-800 space-y-2.5">
            <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Currently Assigned for {studentName}&apos;s Absence ({existingItems.length})
            </h4>
            {existingItems.length === 0 ? (
              <p className="text-slate-500 italic">No labs or quizzes assigned for absence yet.</p>
            ) : (
              <div className="space-y-2">
                {existingItems.map((item) => (
                  <div
                    key={item.id}
                    className="p-3 rounded-xl bg-slate-950/70 border border-slate-800 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                            item.item_type === 'lab'
                              ? 'bg-blue-500/20 text-blue-300 border border-blue-500/30'
                              : 'bg-purple-500/20 text-purple-300 border border-purple-500/30'
                          }`}
                        >
                          {item.item_type === 'lab' ? 'Lab' : 'Quiz'}
                        </span>
                        <span className="font-bold text-white truncate">{item.item_title}</span>
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {item.item_meta}
                        {item.absence_date ? ` • Absence: ${item.absence_date}` : ''}
                        {item.note ? ` • "${item.note}"` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={removingId === item.id}
                      onClick={() => handleRemove(item.id)}
                      className="p-1.5 rounded-lg bg-slate-900 hover:bg-rose-950/70 text-slate-400 hover:text-rose-300 border border-slate-700 hover:border-rose-500/40 transition cursor-pointer shrink-0"
                      title="Remove absence assignment"
                    >
                      {removingId === item.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
