import * as XLSX from 'xlsx';
import { RecordMarkStudent, ScoreExportStudent } from '../types.ts';

export const QUIZ_TEMPLATE_HEADERS = [
  'question_text',
  'option_a',
  'option_b',
  'option_c',
  'option_d',
  'correct_answer',
  'question_link'
] as const;

export const QUIZ_TEMPLATE_SAMPLE_ROWS: Array<{
  questionText: string;
  options: [string, string, string, string];
  correctLetter: 'A' | 'B' | 'C' | 'D';
  questionLink?: string;
}> = [
  {
    questionText: 'Which data structure follows the Last-In, First-Out (LIFO) principle?',
    options: ['Queue', 'Stack', 'Linked List', 'Binary Tree'],
    correctLetter: 'B',
    questionLink: ''
  },
  {
    questionText: 'What is the worst-case time complexity of binary search on a sorted array of size n?',
    options: ['O(1)', 'O(n)', 'O(log n)', 'O(n log n)'],
    correctLetter: 'C',
    questionLink: ''
  },
  {
    questionText: 'In C programming, which operator is used to get the memory address of a variable?',
    options: ['*', '&', '->', '%'],
    correctLetter: 'B',
    questionLink: ''
  },
  {
    questionText: 'Which SQL command is used to remove all rows from a table without logging individual row deletions?',
    options: ['DELETE', 'DROP', 'TRUNCATE', 'REMOVE'],
    correctLetter: 'C',
    questionLink: ''
  },
  {
    questionText: 'Which keyword is used in Java to inherit properties from a superclass?',
    options: ['implements', 'extends', 'inherits', 'super'],
    correctLetter: 'B',
    questionLink: ''
  },
  {
    questionText: 'What is the output of typeof [] in JavaScript?',
    options: ['array', 'list', 'object', 'undefined'],
    correctLetter: 'C',
    questionLink: ''
  },
  {
    questionText: 'Which traversal of a Binary Search Tree produces elements in ascending sorted order?',
    options: ['Preorder', 'Inorder', 'Postorder', 'Level Order'],
    correctLetter: 'B',
    questionLink: ''
  },
  {
    questionText: 'Which HTTP status code indicates that a resource was successfully created?',
    options: ['200', '201', '204', '400'],
    correctLetter: 'B',
    questionLink: ''
  },
  {
    questionText: 'In Python, which data type is immutable?',
    options: ['list', 'dict', 'set', 'tuple'],
    correctLetter: 'D',
    questionLink: ''
  },
  {
    questionText: 'Which scheduling algorithm gives every process a fixed time quantum in cyclic order?',
    options: ['First-Come First-Served', 'Shortest Job First', 'Round Robin', 'Priority Scheduling'],
    correctLetter: 'C',
    questionLink: ''
  }
];

function triggerWorkbookDownload(workbook: XLSX.WorkBook, filename: string) {
  const safeName = filename.toLowerCase().endsWith('.xlsx') ? filename : `${filename}.xlsx`;
  const arrayBuffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([arrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', safeName);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function downloadQuizTemplateXlsx(filename = 'SMARTLAB_Quiz_Template.xlsx') {
  const sheetRows: (string | number)[][] = [
    [...QUIZ_TEMPLATE_HEADERS],
    ...QUIZ_TEMPLATE_SAMPLE_ROWS.map((row) => [
      row.questionText,
      row.options[0],
      row.options[1],
      row.options[2],
      row.options[3],
      row.correctLetter,
      row.questionLink || ''
    ])
  ];

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(sheetRows);
  ws['!cols'] = [
    { wch: 56 }, // question_text
    { wch: 22 }, // option_a
    { wch: 22 }, // option_b
    { wch: 22 }, // option_c
    { wch: 22 }, // option_d
    { wch: 16 }, // correct_answer
    { wch: 32 }  // question_link
  ];
  ws['!autofilter'] = { ref: `A1:G${sheetRows.length}` };

  const instructionsRows = [
    ['SMARTLAB Quiz Template — Instructions'],
    [''],
    ['Column Name', 'Description', 'Required?'],
    ['question_text', 'The multiple-choice question prompt shown to students.', 'Yes'],
    ['option_a', 'First answer choice (Option A).', 'Yes'],
    ['option_b', 'Second answer choice (Option B).', 'Yes'],
    ['option_c', 'Third answer choice (Option C).', 'Yes'],
    ['option_d', 'Fourth answer choice (Option D).', 'Yes'],
    ['correct_answer', 'Enter A, B, C, or D (or type the exact text of the correct option).', 'Yes'],
    ['question_link', 'Optional URL for reference material or coding question link.', 'No'],
    [''],
    ['Tip:', 'Keep 10 questions to automatically set 2 marks per question (20 total marks).', ''],
    ['Upload:', 'Save this .xlsx file and upload it inside the Create Multiple Choice Quiz modal.', '']
  ];
  const wsInfo = XLSX.utils.aoa_to_sheet(instructionsRows);
  wsInfo['!cols'] = [{ wch: 20 }, { wch: 68 }, { wch: 14 }];

  XLSX.utils.book_append_sheet(wb, ws, 'Quiz Questions');
  XLSX.utils.book_append_sheet(wb, wsInfo, 'Instructions');
  triggerWorkbookDownload(wb, filename);
}

export function downloadScoresXlsx(
  filename: string,
  students: ScoreExportStudent[],
  filterSummary: { branch: string; semester: string; batch: string }
) {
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

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  ws['!cols'] = [
    { wch: 16 }, // USN
    { wch: 24 }, // Name
    { wch: 28 }, // Email
    { wch: 10 }, // Branch
    { wch: 10 }, // Semester
    { wch: 10 }, // Batch
    { wch: 14 }, // Assigned
    { wch: 14 }, // Submitted
    { wch: 14 }, // Evaluated
    { wch: 16 }, // Code Runs
    { wch: 22 }, // Exec Penalty
    { wch: 20 }, // Copy Paste
    { wch: 22 }, // Hands-on Exec
    { wch: 18 }, // Viva/Quiz
    { wch: 20 }, // Lab Journal
    { wch: 16 }, // Allocated Earned
    { wch: 16 }, // Allocated Total
    { wch: 18 }  // Final Score
  ];
  if (rows.length > 0) {
    ws['!autofilter'] = { ref: `A1:R${rows.length + 1}` };
  }

  const avgScore =
    students.length > 0
      ? Math.round((students.reduce((sum, s) => sum + s.overallScore, 0) / students.length) * 100) / 100
      : 0;
  const totalSubmitted = students.reduce((sum, s) => sum + s.submittedLabs, 0);
  const totalQuizAttempts = students.reduce((sum, s) => sum + s.quizzesAttempted, 0);

  const summaryRows = [
    ['SMARTLAB Student Score Report'],
    ['Generated On', new Date().toLocaleString()],
    ['Branch Filter', filterSummary.branch === 'all' ? 'All Branches' : filterSummary.branch],
    ['Semester Filter', filterSummary.semester === 'all' ? 'All Semesters' : `Semester ${filterSummary.semester}`],
    ['Batch Filter', filterSummary.batch === 'all' ? 'All Batches' : `Batch ${filterSummary.batch}`],
    ['Total Students', students.length],
    ['Average Final Score (/100)', avgScore],
    ['Total Labs Submitted', totalSubmitted],
    ['Total Quiz Attempts', totalQuizAttempts]
  ];
  const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
  wsSummary['!cols'] = [{ wch: 28 }, { wch: 36 }];

  XLSX.utils.book_append_sheet(wb, ws, 'Student Scores');
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Summary');
  triggerWorkbookDownload(wb, filename);
}

export function downloadJournalMarksTemplateXlsx(
  labLabel: string,
  maxMarks: number,
  students: RecordMarkStudent[]
) {
  const headers = ['USN', 'Student Name', 'Branch', 'Semester', 'Batch', `Journal Marks (0-${maxMarks})`, 'Remarks'];
  const rows = students.map((st) => [
    st.usn,
    st.name,
    st.branch,
    st.semester,
    st.batch,
    st.hasUploadedRecord ? st.recordMarks : '',
    st.remarks || ''
  ]);

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  ws['!cols'] = [
    { wch: 16 },
    { wch: 24 },
    { wch: 10 },
    { wch: 10 },
    { wch: 10 },
    { wch: 22 },
    { wch: 34 }
  ];

  const safeSlug = labLabel.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'Lab';
  XLSX.utils.book_append_sheet(wb, ws, 'Journal Marks');
  triggerWorkbookDownload(wb, `SMARTLAB_${safeSlug}_Journal_Template.xlsx`);
}

export async function parseExcelFileToRows(file: File): Promise<string[][]> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  const preferredSheetName =
    workbook.SheetNames.find((name) => name.toLowerCase().includes('question')) ||
    workbook.SheetNames.find((name) => name.toLowerCase().includes('journal')) ||
    workbook.SheetNames[0];

  if (!preferredSheetName) return [];
  const sheet = workbook.Sheets[preferredSheetName];
  const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    defval: '',
    blankrows: false
  });

  return rawRows
    .map((row) => row.map((cell) => String(cell ?? '').trim()))
    .filter((row) => row.some((cell) => cell.length > 0));
}
