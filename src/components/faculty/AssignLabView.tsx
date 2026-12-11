import React, { useState, useEffect } from 'react';
import { Assignment, ALL_BRANCHES, ALL_SEMESTERS, ALL_BATCHES, ALL_LANGUAGES, Branch, ProgrammingLanguage } from '../../types.ts';
import { api } from '../../services/api.ts';
import { 
  FileCode2, 
  Plus, 
  Trash2, 
  Edit3, 
  Send, 
  CheckCircle2, 
  AlertCircle, 
  Users, 
  Calendar, 
  Clock,
  Award,
  Layers,
  Sparkles,
  BookOpen,
  Code,
  Lock,
  Unlock
} from 'lucide-react';

const HOURS_24 = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const MINUTES_24 = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

interface AssignLabViewProps {
  onAssignmentCreated?: () => void;
}

export const AssignLabView: React.FC<AssignLabViewProps> = ({ onAssignmentCreated }) => {
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [students, setStudents] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [showCreateModal, setShowCreateModal] = useState<boolean>(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  // Form State
  const [title, setTitle] = useState('');
  const [subject, setSubject] = useState('');
  const [labNumber, setLabNumber] = useState<number>(1);
  const [problemStatement, setProblemStatement] = useState('');
  const [instructions, setInstructions] = useState('');
  const [sampleInput, setSampleInput] = useState('');
  const [expectedOutput, setExpectedOutput] = useState('');
  const [languageMode, setLanguageMode] = useState<'single' | 'multiple'>('multiple');
  const [singleRequiredLang, setSingleRequiredLang] = useState<ProgrammingLanguage>('Java');
  const [permittedLanguages, setPermittedLanguages] = useState<ProgrammingLanguage[]>(['Java', 'Python', 'C', 'C++']);
  const [maxMarks, setMaxMarks] = useState<number>(20);
  const [executionWeight, setExecutionWeight] = useState<number>(65);
  const [vivaWeight, setVivaWeight] = useState<number>(20);
  const [journalWeight, setJournalWeight] = useState<number>(15);
  const [assignedDate, setAssignedDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [dueDate, setDueDate] = useState<string>(new Date(Date.now() + 86400000 * 7).toISOString().split('T')[0]);
  const [branch, setBranch] = useState<Branch>('ISE');
  const [semester, setSemester] = useState<number>(5);
  const [batch, setBatch] = useState<string>('A');
  const [slotStartTime, setSlotStartTime] = useState<string>('00:00');
  const [slotEndTime, setSlotEndTime] = useState<string>('23:59');
  const [allocationType, setAllocationType] = useState<'all' | 'batch' | 'specific'>('all');
  const [selectedStudents, setSelectedStudents] = useState<string[]>([]);
  const [studentSearch, setStudentSearch] = useState('');
  const [forAbsence, setForAbsence] = useState<boolean>(false);
  const [absenceNote, setAbsenceNote] = useState<string>('');

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; title: string } | null>(null);

  const loadAssignments = async () => {
    try {
      setIsLoading(true);
      const res = await api.getAssignments();
      setAssignments(res.assignments || []);
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to load assignments');
    } finally {
      setIsLoading(false);
    }
  };

  const loadStudentsForBranch = async (b: Branch, s: number) => {
    try {
      const res = await api.getStudents({
        branch: b,
        semester: s
      });
      setStudents(res.students || []);
    } catch {}
  };

  useEffect(() => {
    loadAssignments();
  }, []);

  useEffect(() => {
    if (allocationType === 'specific') {
      loadStudentsForBranch(branch, semester);
    }
  }, [branch, semester, allocationType]);

  const toggleLanguage = (lang: ProgrammingLanguage) => {
    if (permittedLanguages.includes(lang)) {
      if (permittedLanguages.length === 1) return; // Keep at least one
      setPermittedLanguages(permittedLanguages.filter(l => l !== lang));
    } else {
      setPermittedLanguages([...permittedLanguages, lang]);
    }
  };

  const toggleStudentSelection = (usn: string) => {
    if (selectedStudents.includes(usn)) {
      setSelectedStudents(selectedStudents.filter(u => u !== usn));
    } else {
      setSelectedStudents([...selectedStudents, usn]);
    }
  };

  const handleSave = async (status: 'draft' | 'published') => {
    setErrorMsg(null);
    setSuccessMsg(null);

    if (!title || !subject || !problemStatement) {
      setErrorMsg('Please fill in all required fields (Title, Subject, Question).');
      return;
    }

    if (allocationType === 'specific' && selectedStudents.length === 0) {
      setErrorMsg('Please select at least one student for specific allocation.');
      return;
    }

    const totalWeight = Number(executionWeight) + Number(vivaWeight) + Number(journalWeight);
    if (
      executionWeight < 60 || executionWeight > 70 ||
      vivaWeight < 15 || vivaWeight > 20 ||
      journalWeight < 10 || journalWeight > 15 ||
      totalWeight !== 100
    ) {
      setErrorMsg('Marks distribution must stay within ranges (Execution 60–70%, Viva/Quiz 15–20%, Lab Journal 10–15%) and total 100%.');
      return;
    }

    const finalPermittedLanguages = languageMode === 'single'
      ? [singleRequiredLang]
      : (permittedLanguages.length > 0 ? permittedLanguages : ['Java']);

    setIsSubmitting(true);

    try {
      const slotTimezoneOffset = new Date().getTimezoneOffset();
      const effectiveBatch = allocationType === 'batch' ? batch : 'all';
      if (editingId) {
        await api.updateAssignment(editingId, {
          title,
          subject,
          labNumber,
          problemStatement,
          instructions,
          sampleInput,
          expectedOutput,
          permittedLanguages: finalPermittedLanguages,
          maxMarks,
          executionWeight,
          vivaWeight,
          journalWeight,
          assignedDate,
          dueDate,
          branch,
          semester,
          batch: effectiveBatch,
          slotStartTime,
          slotEndTime,
          slotTimezoneOffset,
          allocationType,
          selectedStudents,
          status
        });
        setSuccessMsg('Lab assignment updated successfully.');
      } else {
        await api.createAssignment({
          title,
          subject,
          labNumber,
          problemStatement,
          instructions,
          sampleInput,
          expectedOutput,
          permittedLanguages: finalPermittedLanguages,
          maxMarks,
          executionWeight,
          vivaWeight,
          journalWeight,
          assignedDate,
          dueDate,
          branch,
          semester,
          batch: effectiveBatch,
          slotStartTime,
          slotEndTime,
          slotTimezoneOffset,
          allocationType,
          selectedStudents,
          status,
          forAbsence,
          absenceDate: assignedDate,
          absenceNote: absenceNote.trim() || undefined
        });
        setSuccessMsg(`Lab assignment ${status === 'published' ? 'published and assigned' : 'saved as draft'}!`);
      }

      setShowCreateModal(false);
      resetForm();
      loadAssignments();
      if (onAssignmentCreated) onAssignmentCreated();
    } catch (err: any) {
      setErrorMsg(err.message || 'Operation failed');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = (id: string, assignTitle: string) => {
    setDeleteTarget({ id, title: assignTitle });
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      await api.deleteAssignment(deleteTarget.id);
      loadAssignments();
      if (onAssignmentCreated) onAssignmentCreated();
      setDeleteTarget(null);
      setSuccessMsg('Assignment deleted successfully.');
      setTimeout(() => setSuccessMsg(null), 3000);
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to delete assignment.');
      setDeleteTarget(null);
    }
  };

  const handleToggleLabLock = async (a: Assignment) => {
    const nextLocked = !Boolean(a.is_locked);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await api.toggleAssignmentLock(a.id, nextLocked);
      setAssignments((prev) =>
        prev.map((item) => (item.id === a.id ? { ...item, is_locked: res.isLocked } : item))
      );
      setSuccessMsg(res.message);
      setTimeout(() => setSuccessMsg(null), 3500);
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to update lab lock status.');
    }
  };

  const handleEdit = (a: Assignment) => {
    setEditingId(a.id);
    setTitle(a.title);
    setSubject(a.subject);
    setLabNumber(a.lab_number);
    setProblemStatement(a.problem_statement);
    setInstructions(a.instructions || '');
    setSampleInput(a.sample_input || '');
    setExpectedOutput(a.expected_output || '');
    if (a.permitted_languages && a.permitted_languages.length === 1) {
      setLanguageMode('single');
      setSingleRequiredLang(a.permitted_languages[0]);
      setPermittedLanguages(a.permitted_languages);
    } else {
      setLanguageMode('multiple');
      setPermittedLanguages(a.permitted_languages && a.permitted_languages.length > 0 ? a.permitted_languages : ['Java', 'Python', 'C', 'C++']);
      if (a.permitted_languages && a.permitted_languages.length > 0) {
        setSingleRequiredLang(a.permitted_languages[0]);
      }
    }
    setMaxMarks(a.max_marks);
    setExecutionWeight(a.execution_weight ?? 65);
    setVivaWeight(a.viva_weight ?? 20);
    setJournalWeight(a.journal_weight ?? 15);
    setAssignedDate(a.assigned_date);
    setDueDate(a.due_date);
    setBranch(a.branch);
    setSemester(a.semester);
    const hasSpecificBatch = Boolean(a.batch && a.batch !== 'all');
    const resolvedMode: 'all' | 'batch' | 'specific' =
      a.allocation_type === 'specific'
        ? 'specific'
        : (a.allocation_type === 'batch' || hasSpecificBatch)
        ? 'batch'
        : 'all';
    setBatch(hasSpecificBatch ? a.batch! : 'A');
    setSlotStartTime(a.slot_start_time || '00:00');
    setSlotEndTime(a.slot_end_time || '23:59');
    setAllocationType(resolvedMode);
    setSelectedStudents([]);
    if (resolvedMode === 'specific') {
      api.getAssignment(a.id)
        .then((res) => {
          setSelectedStudents((res.allocations || []).map((al: any) => al.student_usn));
        })
        .catch(() => {});
    }
    setShowCreateModal(true);
  };

  const resetForm = () => {
    setEditingId(null);
    setTitle('');
    setSubject('');
    setLabNumber(assignments.length + 1);
    setProblemStatement('');
    setInstructions('');
    setSampleInput('');
    setExpectedOutput('');
    setLanguageMode('multiple');
    setSingleRequiredLang('Java');
    setPermittedLanguages(['Java', 'Python', 'C', 'C++']);
    setMaxMarks(20);
    setExecutionWeight(65);
    setVivaWeight(20);
    setJournalWeight(15);
    setBranch('ISE');
    setSemester(5);
    setBatch('A');
    setSlotStartTime('00:00');
    setSlotEndTime('23:59');
    setAllocationType('all');
    setSelectedStudents([]);
    setForAbsence(false);
    setAbsenceNote('');
  };

  const filteredStudents = students.filter(s => 
    s.name.toLowerCase().includes(studentSearch.toLowerCase()) || 
    s.usn.toUpperCase().includes(studentSearch.toUpperCase())
  );

  return (
    <div className="space-y-6">
      
      {/* Top Header & Create Button */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <FileCode2 className="w-5 h-5 text-blue-400" />
            Assign Laboratory Programs
          </h2>
          <p className="text-xs text-slate-400">
            Create, configure, allocate, and publish programming laboratory problems for engineering branches.
          </p>
        </div>

        <button
          onClick={() => { resetForm(); setShowCreateModal(true); }}
          className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs tracking-wide shadow-md shadow-blue-600/30 transition cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Create New Lab Program</span>
        </button>
      </div>

      {successMsg && (
        <div className="flex items-center gap-2 p-3 bg-emerald-500/10 border border-emerald-500/30 rounded-xl text-xs text-emerald-300">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Assignment List */}
      {isLoading ? (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-12 text-center text-slate-400 text-xs">
          Loading laboratory programs...
        </div>
      ) : assignments.length === 0 ? (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-12 text-center text-slate-400 text-xs space-y-2">
          <FileCode2 className="w-8 h-8 mx-auto text-slate-600" />
          <p className="text-slate-300 font-semibold">No laboratory programs assigned yet.</p>
          <p className="text-slate-500">Click &quot;Create New Lab Program&quot; above to create and assign a lab problem to students.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {assignments.map((a) => (
          <div
            key={a.id}
            className="bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-lg flex flex-col justify-between space-y-4"
          >
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="px-2.5 py-1 rounded-lg bg-blue-600/20 text-blue-400 border border-blue-500/30 font-mono text-xs font-bold">
                    Lab {a.lab_number}
                  </span>
                  <span className="text-xs font-semibold text-slate-300">{a.subject}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  {a.is_locked && (
                    <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-rose-500/20 text-rose-300 border border-rose-500/30 flex items-center gap-1">
                      <Lock className="w-2.5 h-2.5" /> Locked
                    </span>
                  )}
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                    a.status === 'published'
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                      : 'bg-slate-800 text-slate-400 border border-slate-700'
                  }`}>
                    {a.status}
                  </span>
                </div>
              </div>

              <div>
                <h3 className="text-sm font-bold text-white">{a.title}</h3>
                <p className="text-xs text-slate-300 line-clamp-3 mt-1.5 leading-relaxed bg-slate-950/60 p-3 rounded-xl border border-slate-800/80">
                  {a.problem_statement}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-400">
                <div className="flex items-center gap-1.5">
                  <Code className="w-3.5 h-3.5 text-blue-400" />
                  <span>Languages:</span>
                  <span className="text-white font-mono font-semibold">
                    {a.permitted_languages.join(', ')}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <Award className="w-3.5 h-3.5 text-amber-400" />
                  <span>Max Marks:</span>
                  <span className="text-white font-semibold">{a.max_marks} pts</span>
                </div>

                <div className="flex items-center gap-1.5">
                  <BookOpen className="w-3.5 h-3.5 text-purple-400" />
                  <span>Target:</span>
                  <span className="text-white font-semibold">
                    {a.branch} Sem {a.semester} • {a.batch && a.batch !== 'all' ? `Batch ${a.batch}` : 'All Batches'}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Allocated:</span>
                  <span className="text-white font-semibold">
                    {a.allocated_count || 0} Students
                  </span>
                </div>

                <div className="col-span-2 flex items-center gap-1.5 bg-slate-950/60 border border-slate-800/80 px-2.5 py-1.5 rounded-lg">
                  <Clock className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                  <span>Time Slot (24h):</span>
                  <span className="text-cyan-300 font-mono font-semibold">
                    {a.slot_start_time || '00:00'} – {a.slot_end_time || '23:59'}
                  </span>
                  <span className="text-slate-500 ml-auto">Date: {a.assigned_date}</span>
                </div>

                <div className="col-span-2 flex flex-wrap items-center gap-1.5 bg-purple-950/30 border border-purple-500/20 px-2.5 py-1.5 rounded-lg">
                  <Sparkles className="w-3.5 h-3.5 text-purple-400 shrink-0" />
                  <span className="text-slate-300">Weightage:</span>
                  <span className="text-purple-300 font-mono font-semibold">
                    Exec {a.execution_weight ?? 65}% • Viva {a.viva_weight ?? 20}% • Journal {a.journal_weight ?? 15}%
                  </span>
                </div>
              </div>

              {/* Submission Statistics Bar */}
              <div className="bg-slate-950/80 border border-slate-800 p-2.5 rounded-xl flex items-center justify-between text-xs">
                <span className="text-slate-400">Submissions:</span>
                <div className="flex items-center gap-3 font-mono font-semibold">
                  <span className="text-blue-400">{a.submitted_count || 0} Submitted</span>
                  <span>•</span>
                  <span className="text-emerald-400">{a.evaluated_count || 0} Evaluated</span>
                </div>
              </div>
            </div>

            {/* Actions */}
            <div className="pt-3 border-t border-slate-800 flex items-center justify-between">
              <span className="text-[11px] text-slate-500">
                Deadline: {a.due_date}
              </span>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleToggleLabLock(a)}
                  className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                    a.is_locked
                      ? 'bg-emerald-600/90 hover:bg-emerald-500 text-white'
                      : 'bg-rose-600/20 hover:bg-rose-600/40 text-rose-300 border border-rose-500/30'
                  }`}
                  title={a.is_locked ? 'Unlock Scheduled Lab' : 'Lock Scheduled Lab'}
                >
                  {a.is_locked ? <Unlock className="w-3 h-3" /> : <Lock className="w-3 h-3" />}
                  <span>{a.is_locked ? 'Unlock' : 'Lock'}</span>
                </button>
                <button
                  onClick={() => handleEdit(a)}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition cursor-pointer"
                  title="Edit Assignment"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => handleDelete(a.id, a.title)}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-900/50 text-slate-400 hover:text-rose-300 transition cursor-pointer"
                  title="Delete Assignment"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
          ))}
        </div>
      )}

      {/* Create / Edit Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-md">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-2xl overflow-hidden shadow-2xl flex flex-col max-h-[92vh]">
            
            <div className="px-6 py-4 border-b border-slate-800 bg-slate-950/60 flex items-center justify-between">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <FileCode2 className="w-5 h-5 text-blue-400" />
                <span>{editingId ? 'Edit Laboratory Program' : 'Create & Assign Laboratory Program'}</span>
              </h3>
              <button
                onClick={() => setShowCreateModal(false)}
                className="text-slate-400 hover:text-white text-xs px-2.5 py-1 rounded-lg bg-slate-800"
              >
                Close
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4 flex-1 text-xs">
              {errorMsg && (
                <div className="p-3 bg-rose-500/10 border border-rose-500/30 rounded-xl text-rose-300 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-300 mb-1">Lab / Program Title *</label>
                  <input
                    type="text"
                    required
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g. Lab 1 – Check Whether a Number Is Prime"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-300 mb-1">Lab Number *</label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={labNumber}
                    onChange={(e) => setLabNumber(Number(e.target.value))}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-blue-500 font-mono"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-300 mb-1">Subject Name *</label>
                  <input
                    type="text"
                    required
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    placeholder="e.g. Java Programming Laboratory"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-300 mb-1">Allocated Lab Marks *</label>
                  <input
                    type="number"
                    required
                    min={5}
                    max={100}
                    value={maxMarks}
                    onChange={(e) => setMaxMarks(Number(e.target.value))}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-blue-500 font-mono"
                  />
                </div>
              </div>

              {/* Marks Distribution Weightage (%) */}
              <div className="space-y-3 p-3.5 bg-slate-950/70 border border-purple-500/30 rounded-xl">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="font-semibold text-slate-200 text-xs flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-purple-400" />
                    <span>Marks Distribution (%) — Hands-on Execution, Viva/Quiz &amp; Lab Journal *</span>
                  </label>
                  <span className={`text-[11px] font-mono font-bold px-2 py-0.5 rounded-md border ${
                    executionWeight + vivaWeight + journalWeight === 100
                      ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                      : 'bg-rose-500/10 text-rose-300 border-rose-500/30'
                  }`}>
                    Total: {executionWeight + vivaWeight + journalWeight}% / 100%
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  <span className="text-slate-400">Recommended Splits:</span>
                  {[
                    { label: '65% / 20% / 15% (Balanced)', e: 65, v: 20, j: 15 },
                    { label: '70% / 15% / 15%', e: 70, v: 15, j: 15 },
                    { label: '70% / 20% / 10%', e: 70, v: 20, j: 10 }
                  ].map((preset) => {
                    const isActive = executionWeight === preset.e && vivaWeight === preset.v && journalWeight === preset.j;
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => {
                          setExecutionWeight(preset.e);
                          setVivaWeight(preset.v);
                          setJournalWeight(preset.j);
                        }}
                        className={`px-2.5 py-1 rounded-lg border font-mono transition cursor-pointer ${
                          isActive
                            ? 'bg-purple-600 border-purple-500 text-white font-bold'
                            : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-white'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-2.5">
                    <label className="block text-[11px] font-semibold text-purple-300 mb-1">
                      Hands-on Execution (60–70%)
                    </label>
                    <input
                      type="number"
                      min={60}
                      max={70}
                      value={executionWeight}
                      onChange={(e) => setExecutionWeight(Number(e.target.value))}
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-white font-mono font-bold focus:outline-none focus:border-purple-500"
                    />
                  </div>

                  <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-2.5">
                    <label className="block text-[11px] font-semibold text-amber-300 mb-1">
                      Viva-Voce / Quiz (15–20%)
                    </label>
                    <input
                      type="number"
                      min={15}
                      max={20}
                      value={vivaWeight}
                      onChange={(e) => setVivaWeight(Number(e.target.value))}
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-white font-mono font-bold focus:outline-none focus:border-amber-500"
                    />
                  </div>

                  <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-2.5">
                    <label className="block text-[11px] font-semibold text-emerald-300 mb-1">
                      Lab Journal / Record (10–15%)
                    </label>
                    <input
                      type="number"
                      min={10}
                      max={15}
                      value={journalWeight}
                      onChange={(e) => setJournalWeight(Number(e.target.value))}
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-white font-mono font-bold focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>

                <p className="text-[11px] text-slate-400">
                  Final score scales automatically across what you allocate to Lab ({maxMarks} marks) and Viva/Quiz quizzes for the batch.
                </p>
              </div>

              <div>
                <label className="block font-semibold text-slate-300 mb-1">
                  Problem Statement / Question *
                </label>
                <textarea
                  required
                  rows={3}
                  value={problemStatement}
                  onChange={(e) => setProblemStatement(e.target.value)}
                  placeholder="e.g. Write a Java program to check whether a given number is prime. Read an integer and display 'Prime Number' if it is prime; otherwise display 'Not a Prime Number'."
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:outline-none focus:border-blue-500 leading-relaxed font-sans"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-300 mb-1">
                  Instructions / Test Case Guidelines
                </label>
                <textarea
                  rows={2}
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  placeholder="e.g. Use Scanner to read input. Handle edge cases where n <= 1."
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:outline-none focus:border-blue-500 leading-relaxed font-sans"
                />
              </div>

              {/* Optional Automated Test Case Input & Expected Output */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 bg-slate-950/70 border border-slate-800 rounded-xl">
                <div>
                  <label className="block font-semibold text-slate-300 mb-1">
                    Sample Test Input (Optional)
                  </label>
                  <textarea
                    rows={2}
                    value={sampleInput}
                    onChange={(e) => setSampleInput(e.target.value)}
                    placeholder="e.g. 7 (used to verify student code with stdin)"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white font-mono text-xs focus:outline-none focus:border-cyan-500"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-300 mb-1">
                    Expected Output (Optional — Auto-Grader)
                  </label>
                  <textarea
                    rows={2}
                    value={expectedOutput}
                    onChange={(e) => setExpectedOutput(e.target.value)}
                    placeholder="e.g. Prime Number (if blank, program suitability rules auto-check code)"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white font-mono text-xs focus:outline-none focus:border-cyan-500"
                  />
                </div>
              </div>

              {/* Permitted Languages Selector */}
              <div className="space-y-2 p-3 bg-slate-950/70 border border-slate-800 rounded-xl">
                <label className="block font-semibold text-slate-200 text-xs">
                  Programming Language Configuration *
                </label>
                
                {/* Mode Selector */}
                <div className="flex items-center gap-4 text-xs">
                  <label className="flex items-center gap-1.5 cursor-pointer text-slate-300">
                    <input
                      type="radio"
                      name="langMode"
                      checked={languageMode === 'single'}
                      onChange={() => setLanguageMode('single')}
                      className="accent-blue-600"
                    />
                    <span>Single Required Language</span>
                  </label>

                  <label className="flex items-center gap-1.5 cursor-pointer text-slate-300">
                    <input
                      type="radio"
                      name="langMode"
                      checked={languageMode === 'multiple'}
                      onChange={() => setLanguageMode('multiple')}
                      className="accent-blue-600"
                    />
                    <span>Multiple Permitted Languages</span>
                  </label>
                </div>

                {languageMode === 'single' ? (
                  <div className="pt-2">
                    <span className="text-[11px] text-slate-400 block mb-1.5">
                      Enforce this specific language for all students allocated to this lab:
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {ALL_LANGUAGES.map((lang) => (
                        <button
                          key={lang}
                          type="button"
                          onClick={() => setSingleRequiredLang(lang)}
                          className={`px-3.5 py-1.5 rounded-lg border font-mono text-xs font-bold transition cursor-pointer ${
                            singleRequiredLang === lang
                              ? 'bg-blue-600 border-blue-500 text-white shadow-md shadow-blue-600/30'
                              : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                          }`}
                        >
                          {lang}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="pt-2 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-slate-400">
                        Select which languages students are allowed to choose from:
                      </span>
                      <div className="flex items-center gap-2 text-[10px]">
                        <button
                          type="button"
                          onClick={() => setPermittedLanguages([...ALL_LANGUAGES])}
                          className="text-blue-400 hover:text-blue-300 cursor-pointer font-semibold underline"
                        >
                          Select All (5)
                        </button>
                        <span>•</span>
                        <button
                          type="button"
                          onClick={() => setPermittedLanguages(['Java'])}
                          className="text-slate-400 hover:text-white cursor-pointer"
                        >
                          Reset
                        </button>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {ALL_LANGUAGES.map((lang) => {
                        const isSelected = permittedLanguages.includes(lang);
                        return (
                          <button
                            key={lang}
                            type="button"
                            onClick={() => toggleLanguage(lang)}
                            className={`px-3 py-1.5 rounded-lg border font-mono text-xs font-bold transition cursor-pointer ${
                              isSelected
                                ? 'bg-blue-600 border-blue-500 text-white shadow-sm shadow-blue-600/30'
                                : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                            }`}
                          >
                            {isSelected ? '✓ ' : ''}{lang}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Dates & Target Branch / Semester */}
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block font-semibold text-slate-300 mb-1">Branch *</label>
                  <select
                    value={branch}
                    onChange={(e) => setBranch(e.target.value as Branch)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-2 text-white focus:outline-none focus:border-blue-500"
                  >
                    {ALL_BRANCHES.map(b => (
                      <option key={b.id} value={b.id}>{b.id}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-300 mb-1">Semester *</label>
                  <select
                    value={semester}
                    onChange={(e) => setSemester(Number(e.target.value))}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-2 text-white focus:outline-none focus:border-blue-500"
                  >
                    {ALL_SEMESTERS.map(s => (
                      <option key={s} value={s}>Sem {s}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-300 mb-1">Assigned Date</label>
                  <input
                    type="date"
                    value={assignedDate}
                    onChange={(e) => setAssignedDate(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-2 py-2 text-white focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-300 mb-1">Deadline Date</label>
                  <input
                    type="date"
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-2 py-2 text-white focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              {/* 24-Hour Lab Time Slot Selector */}
              <div className="space-y-2.5 p-3.5 bg-slate-950/70 border border-slate-800 rounded-xl">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="font-semibold text-slate-200 text-xs flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-cyan-400" />
                    <span>Lab Time Slot (24-Hour Format: 00:00 – 23:59) *</span>
                  </label>
                  <span className="text-[11px] font-mono text-cyan-300 bg-cyan-500/10 border border-cyan-500/30 px-2 py-0.5 rounded-md">
                    Active Slot: {slotStartTime} – {slotEndTime}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-2.5">
                    <span className="block text-[11px] font-semibold text-slate-400 mb-1.5">Start Time (24h HH:mm)</span>
                    <div className="flex items-center gap-2">
                      <select
                        aria-label="Start Hour"
                        value={slotStartTime.split(':')[0] || '00'}
                        onChange={(e) => setSlotStartTime(`${e.target.value}:${slotStartTime.split(':')[1] || '00'}`)}
                        className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-white font-mono focus:outline-none focus:border-cyan-500"
                      >
                        {HOURS_24.map(h => (
                          <option key={h} value={h}>{h} hr</option>
                        ))}
                      </select>
                      <span className="text-slate-400 font-bold">:</span>
                      <select
                        aria-label="Start Minute"
                        value={slotStartTime.split(':')[1] || '00'}
                        onChange={(e) => setSlotStartTime(`${slotStartTime.split(':')[0] || '00'}:${e.target.value}`)}
                        className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-white font-mono focus:outline-none focus:border-cyan-500"
                      >
                        {MINUTES_24.map(m => (
                          <option key={m} value={m}>{m} min</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-2.5">
                    <span className="block text-[11px] font-semibold text-slate-400 mb-1.5">End Time (24h HH:mm)</span>
                    <div className="flex items-center gap-2">
                      <select
                        aria-label="End Hour"
                        value={slotEndTime.split(':')[0] || '23'}
                        onChange={(e) => setSlotEndTime(`${e.target.value}:${slotEndTime.split(':')[1] || '59'}`)}
                        className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-white font-mono focus:outline-none focus:border-cyan-500"
                      >
                        {HOURS_24.map(h => (
                          <option key={h} value={h}>{h} hr</option>
                        ))}
                      </select>
                      <span className="text-slate-400 font-bold">:</span>
                      <select
                        aria-label="End Minute"
                        value={slotEndTime.split(':')[1] || '59'}
                        onChange={(e) => setSlotEndTime(`${slotEndTime.split(':')[0] || '23'}:${e.target.value}`)}
                        className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-white font-mono focus:outline-none focus:border-cyan-500"
                      >
                        {MINUTES_24.map(m => (
                          <option key={m} value={m}>{m} min</option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                <p className="text-[11px] text-slate-400">
                  Students can write, compile, and submit code only during this 24-hour laboratory time slot.
                </p>
              </div>

              {/* Student Allocation Type */}
              <div className="space-y-2.5 pt-2 border-t border-slate-800">
                <label className="block font-semibold text-slate-300">
                  Student Allocation Strategy *
                </label>
                <div className="flex flex-wrap items-center gap-4">
                  <label className="flex items-center gap-2 cursor-pointer text-slate-200">
                    <input
                      type="radio"
                      name="allocation"
                      checked={allocationType === 'all'}
                      onChange={() => setAllocationType('all')}
                      className="accent-blue-600"
                    />
                    <span>Entire Branch & Semester ({branch} Sem {semester})</span>
                  </label>

                  <label className="flex items-center gap-2 cursor-pointer text-slate-200">
                    <input
                      type="radio"
                      name="allocation"
                      checked={allocationType === 'batch'}
                      onChange={() => setAllocationType('batch')}
                      className="accent-blue-600"
                    />
                    <span>Specific Batch (A / B / C)</span>
                  </label>

                  <label className="flex items-center gap-2 cursor-pointer text-slate-200">
                    <input
                      type="radio"
                      name="allocation"
                      checked={allocationType === 'specific'}
                      onChange={() => setAllocationType('specific')}
                      className="accent-blue-600"
                    />
                    <span>Selected Individual Students</span>
                  </label>
                </div>

                {allocationType === 'batch' && (
                  <div className="bg-slate-950 border border-slate-800 p-3 rounded-xl space-y-2 mt-2">
                    <span className="block text-[11px] font-semibold text-slate-400">
                      Select Batch for {branch} Sem {semester}:
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {ALL_BATCHES.map((bt) => (
                        <button
                          key={bt}
                          type="button"
                          onClick={() => setBatch(bt)}
                          className={`px-4 py-1.5 rounded-lg border font-mono text-xs font-bold transition cursor-pointer ${
                            batch === bt
                              ? 'bg-blue-600 border-blue-500 text-white shadow-sm shadow-blue-600/30'
                              : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                          }`}
                        >
                          Batch {bt}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {allocationType === 'specific' && (
                  <div className="bg-slate-950 border border-slate-800 p-3 rounded-xl space-y-2 mt-2">
                    <input
                      type="text"
                      placeholder="Search student by name or USN..."
                      value={studentSearch}
                      onChange={(e) => setStudentSearch(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-slate-500"
                    />
                    <div className="max-h-36 overflow-y-auto space-y-1">
                      {filteredStudents.length === 0 ? (
                        <p className="text-slate-500 italic p-1">
                          No registered students found for {branch} Sem {semester}.
                        </p>
                      ) : (
                        filteredStudents.map((st) => (
                          <label key={st.usn} className="flex items-center gap-2 p-1 hover:bg-slate-900 rounded cursor-pointer text-xs">
                            <input
                              type="checkbox"
                              checked={selectedStudents.includes(st.usn)}
                              onChange={() => toggleStudentSelection(st.usn)}
                              className="accent-blue-600"
                            />
                            <span className="font-mono text-blue-400 font-semibold">{st.usn}</span>
                            <span className="text-white">{st.name}</span>
                            {st.batch && (
                              <span className="ml-auto text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                                Batch {st.batch}
                              </span>
                            )}
                          </label>
                        ))
                      )}
                    </div>
                  </div>
                )}

                {!editingId && (
                  <div className="bg-blue-950/20 border border-blue-500/30 rounded-xl p-3 space-y-2 mt-2">
                    <label className="flex items-center gap-2 cursor-pointer text-xs font-semibold text-blue-200">
                      <input
                        type="checkbox"
                        checked={forAbsence}
                        onChange={(e) => setForAbsence(e.target.checked)}
                        className="accent-blue-500"
                      />
                      <span>Assign as Makeup Lab for Absence (Appears in Student&apos;s Absence Labs &amp; Quizzes tab)</span>
                    </label>
                    {forAbsence && (
                      <input
                        type="text"
                        value={absenceNote}
                        onChange={(e) => setAbsenceNote(e.target.value)}
                        placeholder="Optional note for absent student(s), e.g. Makeup lab for missed session"
                        className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-slate-500"
                      />
                    )}
                  </div>
                )}
              </div>

            </div>

            {/* Footer Actions */}
            <div className="px-6 py-4 border-t border-slate-800 bg-slate-950/60 flex items-center justify-between">
              <button
                type="button"
                onClick={() => handleSave('draft')}
                disabled={isSubmitting}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
              >
                Save as Draft
              </button>

              <button
                type="button"
                onClick={() => handleSave('published')}
                disabled={isSubmitting}
                className="flex items-center gap-2 px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-bold text-xs shadow-lg shadow-blue-600/30 transition cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{editingId ? 'Update & Publish' : 'Publish & Assign to Students'}</span>
              </button>
            </div>

          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-in fade-in">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 max-w-md w-full shadow-2xl space-y-4">
            <div className="flex items-center gap-3 text-rose-400">
              <Trash2 className="w-6 h-6" />
              <h3 className="text-base font-bold text-white">Delete Laboratory Program</h3>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Are you sure you want to delete <strong className="text-white">&quot;{deleteTarget.title}&quot;</strong>? All student allocations and submission records associated with this lab will be removed.
            </p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleConfirmDelete}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold shadow-lg shadow-rose-600/30 transition cursor-pointer"
              >
                Yes, Delete Assignment
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
};
