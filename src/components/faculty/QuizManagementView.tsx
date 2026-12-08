import React, { useState, useEffect } from 'react';
import { Quiz, QuizQuestion, ALL_BRANCHES, ALL_SEMESTERS, ALL_BATCHES, Branch } from '../../types.ts';
import { api } from '../../services/api.ts';
import { 
  HelpCircle, 
  Plus, 
  Trash2, 
  Clock, 
  Award, 
  Send, 
  CheckCircle2, 
  AlertCircle, 
  Users, 
  Check, 
  Eye,
  X,
  Link2,
  ExternalLink
} from 'lucide-react';

export const QuizManagementView: React.FC = () => {
  const [quizzes, setQuizzes] = useState<Quiz[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [showCreateModal, setShowCreateModal] = useState<boolean>(false);
  const [inspectQuizId, setInspectQuizId] = useState<string | null>(null);
  const [inspectData, setInspectData] = useState<any | null>(null);

  // Form State
  const [title, setTitle] = useState('');
  const [instructions, setInstructions] = useState('');
  const [questionLink, setQuestionLink] = useState('');
  const [branch, setBranch] = useState<Branch>('ISE');
  const [semester, setSemester] = useState<number>(5);
  const [batch, setBatch] = useState<string>('A');
  const [totalMarks, setTotalMarks] = useState<10 | 15 | 20>(20);
  const [durationMinutes, setDurationMinutes] = useState<number>(20);
  const [allocationType, setAllocationType] = useState<'all' | 'batch' | 'specific'>('all');
  const [students, setStudents] = useState<any[]>([]);
  const [selectedStudents, setSelectedStudents] = useState<string[]>([]);
  const [studentSearch, setStudentSearch] = useState('');
  
  // Dynamic Questions list
  const [questions, setQuestions] = useState<Array<{
    questionText: string;
    questionLink?: string;
    options: string[];
    correctAnswer: string;
    marks: number;
  }>>([
    {
      questionText: '',
      questionLink: '',
      options: ['', '', '', ''],
      correctAnswer: '',
      marks: 20
    }
  ]);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  const loadQuizzes = async () => {
    setIsLoading(true);
    try {
      const res = await api.getQuizzes();
      setQuizzes(res.quizzes || []);
    } catch (err) {
      console.error('Failed to load quizzes:', err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadQuizzes();
  }, []);

  useEffect(() => {
    if (allocationType === 'specific') {
      api.getStudents({ branch, semester })
        .then((res) => setStudents(res.students || []))
        .catch(() => {});
    }
  }, [branch, semester, allocationType]);

  const syncQuestionMarks = (list: typeof questions, targetTotal: 10 | 15 | 20) => {
    if (list.length === 0) return list;
    const perQ = list.length === 10
      ? 2
      : Math.round((targetTotal / list.length) * 100) / 100 || 1;
    return list.map((q) => ({ ...q, marks: perQ }));
  };

  const handleTotalMarksChange = (nextTotal: 10 | 15 | 20) => {
    setTotalMarks(nextTotal);
    setQuestions((prev) => syncQuestionMarks(prev, nextTotal));
  };

  const handleAddQuestion = () => {
    const nextCount = questions.length + 1;
    const effectiveTotal: 10 | 15 | 20 = nextCount === 10 ? 20 : totalMarks;
    if (nextCount === 10 && totalMarks !== 20) {
      setTotalMarks(20);
    }
    const updated = [
      ...questions,
      {
        questionText: '',
        questionLink: '',
        options: ['', '', '', ''],
        correctAnswer: '',
        marks: 2
      }
    ];
    setQuestions(syncQuestionMarks(updated, effectiveTotal));
  };

  const handleRemoveQuestion = (idx: number) => {
    if (questions.length === 1 && !questionLink.trim()) return;
    const filtered = questions.filter((_, i) => i !== idx);
    const effectiveTotal: 10 | 15 | 20 = filtered.length === 10 ? 20 : totalMarks;
    if (filtered.length === 10 && totalMarks !== 20) {
      setTotalMarks(20);
    }
    setQuestions(syncQuestionMarks(filtered, effectiveTotal));
  };

  const toggleStudentSelection = (usn: string) => {
    setSelectedStudents((prev) =>
      prev.includes(usn) ? prev.filter((u) => u !== usn) : [...prev, usn]
    );
  };

  const updateQuestionText = (idx: number, text: string) => {
    const updated = [...questions];
    updated[idx].questionText = text;
    setQuestions(updated);
  };

  const updateQuestionLink = (idx: number, link: string) => {
    const updated = [...questions];
    updated[idx].questionLink = link;
    setQuestions(updated);
  };

  const updateOptionText = (qIdx: number, optIdx: number, val: string) => {
    const updated = [...questions];
    updated[qIdx].options[optIdx] = val;
    setQuestions(updated);
  };

  const updateCorrectAnswer = (qIdx: number, val: string) => {
    const updated = [...questions];
    updated[qIdx].correctAnswer = val;
    setQuestions(updated);
  };

  const handleCreateQuiz = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (questions.length === 0 && !questionLink.trim()) {
      setErrorMsg('Please add at least one MCQ question or provide a Question Link for students.');
      return;
    }

    if (allocationType === 'specific' && selectedStudents.length === 0) {
      setErrorMsg('Please select at least one student for individual allocation.');
      return;
    }

    // Validate questions
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      if (!q.questionText.trim()) {
        setErrorMsg(`Question ${i + 1} text cannot be empty.`);
        return;
      }
      if (q.options.some(opt => !opt.trim())) {
        setErrorMsg(`All 4 options for Question ${i + 1} must be provided.`);
        return;
      }
      if (!q.correctAnswer.trim()) {
        setErrorMsg(`Please select the correct answer for Question ${i + 1}.`);
        return;
      }
    }

    setIsSubmitting(true);

    try {
      const effectiveBatch = allocationType === 'batch' ? batch : 'all';
      const effectiveTotalMarks: 10 | 15 | 20 = questions.length === 10 ? 20 : totalMarks;
      await api.createQuiz({
        title,
        instructions,
        questionLink: questionLink.trim() || undefined,
        branch,
        semester,
        batch: effectiveBatch,
        allocationType,
        selectedStudents,
        totalMarks: effectiveTotalMarks,
        durationMinutes,
        questions: syncQuestionMarks(questions, effectiveTotalMarks)
      });

      const targetDesc =
        allocationType === 'batch'
          ? `${branch} Sem ${semester} • Batch ${batch}`
          : allocationType === 'specific'
          ? `${selectedStudents.length} selected students (${branch} Sem ${semester})`
          : `${branch} Sem ${semester} • All Batches`;

      setSuccessMsg(`Quiz "${title}" published and allocated to ${targetDesc} successfully!`);
      setShowCreateModal(false);
      resetForm();
      loadQuizzes();
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to create quiz');
    } finally {
      setIsSubmitting(false);
    }
  };

  const resetForm = () => {
    setTitle('');
    setInstructions('');
    setQuestionLink('');
    setBranch('ISE');
    setSemester(5);
    setBatch('A');
    setAllocationType('all');
    setSelectedStudents([]);
    setStudentSearch('');
    setTotalMarks(20);
    setDurationMinutes(20);
    setQuestions([
      {
        questionText: '',
        questionLink: '',
        options: ['', '', '', ''],
        correctAnswer: '',
        marks: 20
      }
    ]);
  };

  const filteredStudents = students.filter(
    (s) =>
      s.name.toLowerCase().includes(studentSearch.toLowerCase()) ||
      s.usn.toUpperCase().includes(studentSearch.toUpperCase())
  );

  const effectiveTotalDisplay = questions.length === 10 ? 20 : totalMarks;
  const marksPerQDisplay = questions.length === 10
    ? 2
    : questions.length > 0
    ? Math.round((effectiveTotalDisplay / questions.length) * 100) / 100
    : effectiveTotalDisplay;

  const handleInspectQuiz = async (id: string) => {
    setInspectQuizId(id);
    try {
      const res = await api.getQuiz(id);
      setInspectData(res);
    } catch (err) {
      console.error(err);
    }
  };

  return (
    <div className="space-y-6">
      
      {/* Top Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <HelpCircle className="w-5 h-5 text-purple-400" />
            Quiz Management System
          </h2>
          <p className="text-xs text-slate-400">
            Create structured multiple-choice question quizzes with automatic evaluation and immediate score computation.
          </p>
        </div>

        <button
          onClick={() => { resetForm(); setShowCreateModal(true); }}
          className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-bold text-xs tracking-wide shadow-md shadow-purple-600/30 transition cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Create New Quiz</span>
        </button>
      </div>

      {successMsg && (
        <div className="flex items-center gap-2 p-3 bg-emerald-500/10 border border-emerald-500/30 rounded-xl text-xs text-emerald-300">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Quizzes List */}
      {isLoading ? (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-12 text-center text-slate-400 text-xs">
          Loading quizzes...
        </div>
      ) : quizzes.length === 0 ? (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-12 text-center text-slate-400 text-xs space-y-2">
          <HelpCircle className="w-8 h-8 mx-auto text-slate-600" />
          <p className="text-slate-300 font-semibold">No quizzes created yet.</p>
          <p className="text-slate-500">Click &quot;Create New Quiz&quot; above to publish a quiz for students.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {quizzes.map((quiz) => (
          <div
            key={quiz.id}
            className="bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-lg flex flex-col justify-between space-y-4"
          >
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <span className="px-2.5 py-1 rounded-lg bg-purple-600/20 text-purple-400 border border-purple-500/30 font-mono text-xs font-bold">
                  {quiz.total_marks} Total Marks
                </span>
                <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                  Published
                </span>
              </div>

              <div>
                <h3 className="text-sm font-bold text-white">{quiz.title}</h3>
                <p className="text-xs text-slate-400 line-clamp-2 mt-1">
                  {quiz.instructions || 'Answer all questions in the allotted time.'}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-400">
                <div className="flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-blue-400" />
                  <span>Duration: {quiz.duration_minutes} mins</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Award className="w-3.5 h-3.5 text-amber-400" />
                  <span>Marks/Q: {quiz.marks_per_question} pts</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-emerald-400" />
                  <span>
                    Target: {quiz.branch} Sem {quiz.semester} • {quiz.batch && quiz.batch !== 'all' ? `Batch ${quiz.batch}` : 'All Batches'}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <HelpCircle className="w-3.5 h-3.5 text-purple-400" />
                  <span>Questions: {quiz.question_count ?? 0}</span>
                </div>
              </div>

              {quiz.question_link && (
                <a
                  href={quiz.question_link}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/30 text-xs text-blue-300 transition"
                >
                  <span className="flex items-center gap-1.5 font-semibold truncate">
                    <Link2 className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{quiz.question_link}</span>
                  </span>
                  <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                </a>
              )}

              {/* Attempts Counter */}
              <div className="bg-slate-950/80 border border-slate-800 p-2.5 rounded-xl flex items-center justify-between text-xs">
                <span className="text-slate-400">Student Attempts:</span>
                <span className="font-mono font-bold text-emerald-400">
                  {quiz.attempt_count || 0} Submitted
                </span>
              </div>
            </div>

            <div className="pt-3 border-t border-slate-800 flex items-center justify-between">
              <span className="text-[11px] text-slate-500">
                Created: {new Date(quiz.created_at).toLocaleDateString()}
              </span>

              <button
                onClick={() => handleInspectQuiz(quiz.id)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>View Results & Questions</span>
              </button>
            </div>
          </div>
          ))}
        </div>
      )}

      {/* Create Quiz Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-md">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-3xl overflow-hidden shadow-2xl flex flex-col max-h-[92vh]">
            
            <div className="px-6 py-4 border-b border-slate-800 bg-slate-950/60 flex items-center justify-between">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <HelpCircle className="w-5 h-5 text-purple-400" />
                <span>Create Multiple Choice Quiz</span>
              </h3>
              <button
                onClick={() => setShowCreateModal(false)}
                className="text-slate-400 hover:text-white text-xs px-2.5 py-1 rounded-lg bg-slate-800"
              >
                Close
              </button>
            </div>

            <form onSubmit={handleCreateQuiz} className="p-6 overflow-y-auto space-y-4 flex-1 text-xs">
              
              {errorMsg && (
                <div className="p-3 bg-rose-500/10 border border-rose-500/30 rounded-xl text-rose-300 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-300 mb-1">Quiz Title *</label>
                  <input
                    type="text"
                    required
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g. Java Programming Basics"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-purple-500"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-300 mb-1">
                    Total Quiz Marks * (10, 15, or 20)
                  </label>
                  <select
                    value={effectiveTotalDisplay}
                    onChange={(e) => handleTotalMarksChange(Number(e.target.value) as 10 | 15 | 20)}
                    disabled={questions.length === 10}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-purple-500 font-mono disabled:opacity-80"
                  >
                    <option value={10}>10 Marks</option>
                    <option value={15}>15 Marks</option>
                    <option value={20}>20 Marks</option>
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-300 mb-1">Branch *</label>
                  <select
                    value={branch}
                    onChange={(e) => setBranch(e.target.value as Branch)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-2 text-white focus:outline-none focus:border-purple-500"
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
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-2 text-white focus:outline-none focus:border-purple-500"
                  >
                    {ALL_SEMESTERS.map(s => (
                      <option key={s} value={s}>Sem {s}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-300 mb-1">Duration (Minutes) *</label>
                  <input
                    type="number"
                    min={5}
                    max={120}
                    value={durationMinutes}
                    onChange={(e) => setDurationMinutes(Number(e.target.value))}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-purple-500 font-mono"
                  />
                </div>
              </div>

              {/* Student Allocation Strategy (Branch / Sem / Batch) */}
              <div className="space-y-2.5 p-3.5 bg-slate-950/70 border border-slate-800 rounded-xl">
                <label className="block font-semibold text-slate-200">
                  Target Batch &amp; Student Allocation ({branch} Sem {semester}) *
                </label>
                <div className="flex flex-wrap items-center gap-4">
                  <label className="flex items-center gap-2 cursor-pointer text-slate-200">
                    <input
                      type="radio"
                      name="quizAllocation"
                      checked={allocationType === 'all'}
                      onChange={() => setAllocationType('all')}
                      className="accent-purple-600"
                    />
                    <span>Entire Branch &amp; Semester ({branch} Sem {semester})</span>
                  </label>

                  <label className="flex items-center gap-2 cursor-pointer text-slate-200">
                    <input
                      type="radio"
                      name="quizAllocation"
                      checked={allocationType === 'batch'}
                      onChange={() => setAllocationType('batch')}
                      className="accent-purple-600"
                    />
                    <span>Specific Batch (A / B / C)</span>
                  </label>

                  <label className="flex items-center gap-2 cursor-pointer text-slate-200">
                    <input
                      type="radio"
                      name="quizAllocation"
                      checked={allocationType === 'specific'}
                      onChange={() => setAllocationType('specific')}
                      className="accent-purple-600"
                    />
                    <span>Selected Individual Students</span>
                  </label>
                </div>

                {allocationType === 'batch' && (
                  <div className="bg-slate-900/70 border border-slate-800 p-3 rounded-xl space-y-2">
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
                              ? 'bg-purple-600 border-purple-500 text-white shadow-sm shadow-purple-600/30'
                              : 'bg-slate-950 border-slate-700 text-slate-400 hover:text-white'
                          }`}
                        >
                          Batch {bt}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {allocationType === 'specific' && (
                  <div className="bg-slate-900/70 border border-slate-800 p-3 rounded-xl space-y-2">
                    <input
                      type="text"
                      placeholder="Search student by name or USN..."
                      value={studentSearch}
                      onChange={(e) => setStudentSearch(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-slate-500"
                    />
                    <div className="max-h-36 overflow-y-auto space-y-1">
                      {filteredStudents.length === 0 ? (
                        <p className="text-slate-500 italic p-1">
                          No registered students found for {branch} Sem {semester}.
                        </p>
                      ) : (
                        filteredStudents.map((st) => (
                          <label key={st.usn} className="flex items-center gap-2 p-1 hover:bg-slate-950 rounded cursor-pointer text-xs">
                            <input
                              type="checkbox"
                              checked={selectedStudents.includes(st.usn)}
                              onChange={() => toggleStudentSelection(st.usn)}
                              className="accent-purple-600"
                            />
                            <span className="font-mono text-purple-400 font-semibold">{st.usn}</span>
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
              </div>

              <div>
                <label className="block font-semibold text-slate-300 mb-1">Quiz Instructions</label>
                <textarea
                  rows={2}
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  placeholder="e.g. Answer all multiple choice questions. Negative marking is not applicable."
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white focus:outline-none focus:border-purple-500"
                />
              </div>

              {/* Quiz-level External Question Link */}
              <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-3.5 space-y-2">
                <label className="block font-semibold text-slate-200 flex items-center gap-1.5">
                  <Link2 className="w-4 h-4 text-blue-400" />
                  <span>Question Link for Students (Optional URL)</span>
                </label>
                <input
                  type="url"
                  value={questionLink}
                  onChange={(e) => setQuestionLink(e.target.value)}
                  placeholder="https://forms.gle/... or external question paper / coding quiz link"
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                />
                <p className="text-[11px] text-slate-400">
                  Share an external question link with students. You can publish a link-only quiz (by removing MCQs below) or include both the link and MCQ questions.
                </p>
              </div>

              {/* Dynamic Questions Builder */}
              <div className="space-y-4 pt-2 border-t border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <h4 className="text-xs font-bold text-slate-200 uppercase tracking-wider">
                      MCQ Questions ({questions.length})
                    </h4>
                    <p className="text-[11px] text-purple-300 font-mono">
                      {questions.length === 10
                        ? '10 Questions × 2 Marks each = 20 Total Marks'
                        : questions.length > 0
                        ? `${questions.length} Question${questions.length === 1 ? '' : 's'} • ${marksPerQDisplay} Marks/Question (${effectiveTotalDisplay} Total Marks)`
                        : `External Question Link • ${effectiveTotalDisplay} Total Marks`}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {questionLink.trim() && questions.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setQuestions([])}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-semibold cursor-pointer"
                      >
                        Use Question Link Only
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleAddQuestion}
                      className="flex items-center gap-1.5 px-3 py-1 rounded-lg bg-purple-600/30 hover:bg-purple-600/50 text-purple-300 border border-purple-500/40 text-xs font-semibold cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Question</span>
                    </button>
                  </div>
                </div>

                {questions.length === 0 ? (
                  <div className="bg-slate-950 border border-dashed border-slate-800 rounded-xl p-4 text-center text-slate-400 text-[11px]">
                    No MCQ questions added. Students will receive your Question Link above, or click <span className="text-purple-300 font-semibold">+ Add Question</span> to add MCQs.
                  </div>
                ) : questions.map((q, qIdx) => (
                  <div key={qIdx} className="bg-slate-950 border border-slate-800 p-4 rounded-xl space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-purple-400">
                          Question #{qIdx + 1}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 font-mono text-[10px] font-bold">
                          {q.marks} {q.marks === 1 ? 'Mark' : 'Marks'}
                        </span>
                      </div>
                      {(questions.length > 1 || questionLink.trim().length > 0) && (
                        <button
                          type="button"
                          onClick={() => handleRemoveQuestion(qIdx)}
                          className="text-slate-500 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    <input
                      type="text"
                      required
                      placeholder="e.g. Which keyword is used to create a class in Java?"
                      value={q.questionText}
                      onChange={(e) => updateQuestionText(qIdx, e.target.value)}
                      className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-purple-500"
                    />

                    <div className="flex items-center gap-2">
                      <Link2 className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                      <input
                        type="url"
                        placeholder="Optional reference / question link for this question (https://...)"
                        value={q.questionLink || ''}
                        onChange={(e) => updateQuestionLink(qIdx, e.target.value)}
                        className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-200 placeholder-slate-500 focus:outline-none focus:border-blue-500 text-[11px]"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                      {q.options.map((opt, optIdx) => (
                        <div key={optIdx} className="flex items-center gap-2">
                          <input
                            type="radio"
                            name={`correct_${qIdx}`}
                            checked={q.correctAnswer === opt && opt.length > 0}
                            onChange={() => updateCorrectAnswer(qIdx, opt)}
                            className="accent-emerald-500"
                            title="Mark as correct answer"
                          />
                          <input
                            type="text"
                            required
                            placeholder={`Option ${String.fromCharCode(65 + optIdx)}`}
                            value={opt}
                            onChange={(e) => updateOptionText(qIdx, optIdx, e.target.value)}
                            className="flex-1 bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-white focus:outline-none focus:border-purple-500 text-xs"
                          />
                        </div>
                      ))}
                    </div>
                    <span className="text-[10px] text-slate-500 block">
                      * Select radio button next to the option that represents the correct answer.
                    </span>
                  </div>
                ))}
              </div>

              <div className="px-2 py-4 border-t border-slate-800 flex items-center justify-end gap-3">
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="flex items-center gap-2 px-6 py-2.5 rounded-xl bg-purple-600 hover:bg-purple-500 disabled:opacity-50 text-white font-bold text-xs shadow-lg shadow-purple-600/30 transition cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Publish & Assign Quiz to Students</span>
                </button>
              </div>

            </form>
          </div>
        </div>
      )}

      {/* Inspect Quiz Details Modal */}
      {inspectData && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-md">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-3xl overflow-hidden shadow-2xl flex flex-col max-h-[92vh]">
            <div className="px-6 py-4 border-b border-slate-800 bg-slate-950/60 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-white">{inspectData.quiz.title}</h3>
                <p className="text-xs text-slate-400">
                  Target: {inspectData.quiz.branch} Sem {inspectData.quiz.semester} • {inspectData.quiz.batch && inspectData.quiz.batch !== 'all' ? `Batch ${inspectData.quiz.batch}` : 'All Batches'} • Total Marks: {inspectData.quiz.total_marks}
                </p>
              </div>
              <button
                onClick={() => setInspectData(null)}
                className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-6 flex-1 text-xs">
              
              {inspectData.quiz.question_link && (
                <div className="bg-blue-950/30 border border-blue-500/30 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-blue-300 block">
                      Shared Question Link for Students
                    </span>
                    <span className="text-xs font-mono text-slate-200 break-all">
                      {inspectData.quiz.question_link}
                    </span>
                  </div>
                  <a
                    href={inspectData.quiz.question_link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs shrink-0"
                  >
                    <span>Open Link</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
              )}

              {/* Questions Overview */}
              <div className="space-y-3">
                <h4 className="text-xs font-bold text-slate-200 uppercase tracking-wider">
                  Configured Questions ({inspectData.questions?.length || 0})
                </h4>
                {(!inspectData.questions || inspectData.questions.length === 0) ? (
                  <p className="text-slate-400 italic">This quiz uses the external Question Link above.</p>
                ) : (
                  <div className="space-y-2">
                    {inspectData.questions?.map((q: any, i: number) => (
                      <div key={q.id} className="bg-slate-950 border border-slate-800 p-3 rounded-xl space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-white">Q{i + 1}: {q.question_text}</span>
                          <span className="text-amber-400 font-mono">{q.marks} pts</span>
                        </div>
                        {q.question_link && (
                          <a
                            href={q.question_link}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] text-blue-400 hover:text-blue-300 underline"
                          >
                            <Link2 className="w-3 h-3" />
                            <span>{q.question_link}</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                        <div className="grid grid-cols-2 gap-2 text-slate-400 text-[11px]">
                          {q.options.map((opt: string, oi: number) => (
                            <span
                              key={oi}
                              className={`p-1.5 rounded ${
                                opt.trim().toLowerCase() === q.correct_answer.trim().toLowerCase()
                                  ? 'bg-emerald-950/60 border border-emerald-500/40 text-emerald-300 font-bold'
                                  : 'bg-slate-900 text-slate-400'
                              }`}
                            >
                              {String.fromCharCode(65 + oi)}. {opt}
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Student Attempts Table */}
              <div className="space-y-3 pt-3 border-t border-slate-800">
                <h4 className="text-xs font-bold text-slate-200 uppercase tracking-wider">
                  Student Attempts & Results ({inspectData.attempts?.length || 0})
                </h4>
                
                {inspectData.attempts?.length === 0 ? (
                  <p className="text-slate-500 italic">No students have attempted this quiz yet.</p>
                ) : (
                  <div className="overflow-x-auto bg-slate-950 border border-slate-800 rounded-xl">
                    <table className="w-full text-left text-xs">
                      <thead className="text-[11px] font-mono text-slate-400 border-b border-slate-800">
                        <tr>
                          <th className="py-2.5 px-3">Student Name</th>
                          <th className="py-2.5 px-3">USN</th>
                          <th className="py-2.5 px-3">Attempted Date</th>
                          <th className="py-2.5 px-3 font-mono">Score</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800">
                        {inspectData.attempts.map((att: any) => (
                          <tr key={att.id} className="hover:bg-slate-900/50">
                            <td className="py-2.5 px-3 font-semibold text-white">{att.student_name}</td>
                            <td className="py-2.5 px-3 font-mono text-blue-400">{att.student_usn}</td>
                            <td className="py-2.5 px-3 text-slate-400">{new Date(att.submitted_at).toLocaleString()}</td>
                            <td className="py-2.5 px-3 font-mono font-bold text-emerald-300">
                              {att.score} / {att.total_marks}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

            </div>
          </div>
        </div>
      )}

    </div>
  );
};
