import { executeCode, ExecutionResponse } from './codeRunner.js';

export type CodeVerdict = 'Correct' | 'Partial' | 'Wrong';

export interface CodeValidationResult {
  verdict: CodeVerdict;
  isCorrect: boolean;
  suitabilityScore: number; // 0 to 100
  reason: string;
}

interface AssignmentLike {
  id?: string;
  title?: string;
  subject?: string;
  problem_statement?: string;
  instructions?: string | null;
  sample_input?: string | null;
  expected_output?: string | null;
}

interface ProblemRule {
  id: string;
  label: string;
  problemKeywords: RegExp;
  // Returns failure reason string if code clearly doesn't implement this problem, or null if valid
  verifyCode: (code: string, lowerCode: string, output: string, lowerOutput: string, language: string) => string | null;
  // Detects if unrelated student code belongs to THIS family when the assignment did NOT ask for it
  codeSignature?: (lowerCode: string, lowerOutput: string) => boolean;
}

const stripCommentsAndStrings = (code: string): string => {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/.*$/gm, ' ')
    .replace(/#(?![\s]*include).*$/gm, ' ')
    .replace(/--.*$/gm, ' ');
};

const normalizeOutputText = (text: string): string => {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && line !== '(Program executed successfully with no output)' && line !== '(Program completed successfully with no output)')
    .join('\n')
    .trim();
};

const isStarterBoilerplate = (code: string, output: string, problemText: string): boolean => {
  const lowerCode = code.toLowerCase();
  const lowerProblem = problemText.toLowerCase();
  const normOut = normalizeOutputText(output).toLowerCase();

  // Explicitly asks for Hello World / Hello SmartLab
  if (lowerProblem.includes('hello world') || lowerProblem.includes('hello smartlab')) {
    return false;
  }

  if (lowerCode.includes('hello smartlab') || normOut === 'hello smartlab!' || normOut === 'hello world!' || normOut === 'hello world') {
    const nonComment = stripCommentsAndStrings(code);
    const hasLoopOrBranch = /\b(for|while|if|switch|SELECT|INSERT|UPDATE|DELETE|CREATE)\b/i.test(nonComment);
    if (!hasLoopOrBranch) {
      return true;
    }
  }
  return false;
};

const hasLoop = (nonCommentCode: string): boolean =>
  /\b(for|while|do)\b/i.test(nonCommentCode) || /def\s+([a-zA-Z_]\w*)\s*\([^)]*\)[\s\S]*\1\s*\(/.test(nonCommentCode);

const hasRecursion = (nonCommentCode: string): boolean => {
  const fnNames = [
    ...Array.from(nonCommentCode.matchAll(/\bdef\s+([a-zA-Z_]\w*)\s*\(/g)).map((m) => m[1]),
    ...Array.from(nonCommentCode.matchAll(/\b(?:int|long|void|bool|boolean|double|float|String)\s+([a-zA-Z_]\w*)\s*\(/g)).map((m) => m[1])
  ].filter((name) => name && name !== 'main');

  return fnNames.some((fn) => {
    const matches = nonCommentCode.match(new RegExp(`\\b${fn}\\s*\\(`, 'g'));
    return matches && matches.length >= 2;
  });
};

const hasLoopOrRecursion = (nonCommentCode: string): boolean =>
  hasLoop(nonCommentCode) || hasRecursion(nonCommentCode);

const PROBLEM_RULES: ProblemRule[] = [
  {
    id: 'prime',
    label: 'Prime Number Check',
    problemKeywords: /\bprime\b/i,
    verifyCode: (code, lowerCode, _out, lowerOut) => {
      const clean = stripCommentsAndStrings(code);
      const hasMod = clean.includes('%');
      const hasCondition = /\bif\b/i.test(clean);
      if (!hasMod || (!hasLoopOrRecursion(clean) && !lowerCode.includes('isprime')) || !hasCondition) {
        return 'Missing prime-checking logic (loop/recursion with modulo "%" divisibility check and conditional branch).';
      }
      if (lowerOut.includes('palindrome') || lowerOut.includes('fibonacci') || lowerOut.includes('factorial')) {
        return 'Program output belongs to a different problem instead of Prime Number checking.';
      }
      return null;
    },
    codeSignature: (lc, lo) => /\bis_?prime\b/.test(lc) || /\bnot a prime\b|\bprime number\b/.test(lo)
  },
  {
    id: 'palindrome',
    label: 'Palindrome Check',
    problemKeywords: /\bpalindrome\b/i,
    verifyCode: (code, lowerCode) => {
      const clean = stripCommentsAndStrings(code);
      const hasStrRev =
        lowerCode.includes('[::-1]') ||
        lowerCode.includes('reverse(') ||
        lowerCode.includes('strrev') ||
        lowerCode.includes('stringbuilder') ||
        lowerCode.includes('charat') ||
        /\bwhile\b|\bfor\b/i.test(clean);
      const hasNumRev = clean.includes('%') && (clean.includes('/') || clean.includes('//'));
      const hasCond = /\bif\b/i.test(clean);
      if ((!hasStrRev && !hasNumRev) || !hasCond) {
        return 'Missing palindrome reversal/two-pointer comparison logic and equality check.';
      }
      return null;
    },
    codeSignature: (lc, lo) => /\bpalindrome\b/.test(lc) || /\bpalindrome\b/.test(lo)
  },
  {
    id: 'fibonacci',
    label: 'Fibonacci Series',
    problemKeywords: /\bfibonacci\b/i,
    verifyCode: (code) => {
      const clean = stripCommentsAndStrings(code);
      if (!hasLoopOrRecursion(clean) || !clean.includes('+')) {
        return 'Missing Fibonacci sequence generation logic (loop/recursion summing previous terms).';
      }
      return null;
    },
    codeSignature: (lc, lo) => /\bfibonacci\b|\bfib\s*\(/.test(lc) || /\bfibonacci\b/.test(lo)
  },
  {
    id: 'factorial',
    label: 'Factorial Calculation',
    problemKeywords: /\bfactorial\b/i,
    verifyCode: (code) => {
      const clean = stripCommentsAndStrings(code);
      if (!hasLoopOrRecursion(clean) || !clean.includes('*')) {
        return 'Missing factorial computation logic (loop/recursion with multiplication "*").';
      }
      return null;
    },
    codeSignature: (lc, lo) => /\bfactorial\b/.test(lc) || /\bfactorial\b/.test(lo)
  },
  {
    id: 'armstrong',
    label: 'Armstrong Number Check',
    problemKeywords: /\barmstrong\b/i,
    verifyCode: (code) => {
      const clean = stripCommentsAndStrings(code);
      if (!hasLoop(clean) || !clean.includes('%') || !/\bif\b/i.test(clean)) {
        return 'Missing Armstrong number digit-extraction loop ("% 10") and sum comparison.';
      }
      return null;
    },
    codeSignature: (lc, lo) => /\barmstrong\b/.test(lc) || /\barmstrong\b/.test(lo)
  },
  {
    id: 'binary_search',
    label: 'Binary Search',
    problemKeywords: /\bbinary\s+search\b/i,
    verifyCode: (code, lowerCode) => {
      const clean = stripCommentsAndStrings(code);
      const hasMidCalc =
        /\bmid\b/.test(lowerCode) ||
        /\/\s*2\b/.test(clean) ||
        /\/\/\s*2\b/.test(clean) ||
        />>\s*1\b/.test(clean) ||
        /\bbisect\b/.test(lowerCode);
      if (!hasLoopOrRecursion(clean) || !hasMidCalc || !/\bif\b/i.test(clean)) {
        return 'Missing Binary Search midpoint halving logic (low/high/mid calculation with loop or recursion).';
      }
      return null;
    },
    codeSignature: (lc) => /\bbinary_?search\b/.test(lc)
  },
  {
    id: 'linear_search',
    label: 'Linear Search',
    problemKeywords: /\blinear\s+search\b|\bsequential\s+search\b/i,
    verifyCode: (code) => {
      const clean = stripCommentsAndStrings(code);
      if (!hasLoop(clean) || !/\bif\b/i.test(clean) || !(clean.includes('==') || clean.includes('equals'))) {
        return 'Missing Linear Search array traversal loop and element comparison.';
      }
      return null;
    }
  },
  {
    id: 'sorting',
    label: 'Sorting Algorithm',
    problemKeywords: /\b(bubble\s+sort|selection\s+sort|insertion\s+sort|merge\s+sort|quick\s+sort|heap\s+sort|sort\s+(?:an\s+)?array|sorting)\b/i,
    verifyCode: (code, lowerCode) => {
      const clean = stripCommentsAndStrings(code);
      const usesBuiltInSort = /\.\s*sort\s*\(|\bsorted\s*\(|\bqsort\s*\(|\bArrays\.sort\b/.test(clean);
      if (!hasLoopOrRecursion(clean) && !usesBuiltInSort) {
        return 'Missing sorting loop/recursion logic to arrange array elements.';
      }
      if (!clean.includes('[') && !lowerCode.includes('list') && !lowerCode.includes('vector') && !usesBuiltInSort) {
        return 'Missing array/list collection required for sorting.';
      }
      return null;
    }
  },
  {
    id: 'stack',
    label: 'Stack Operations',
    problemKeywords: /\bstack\b/i,
    verifyCode: (code, lowerCode) => {
      const clean = stripCommentsAndStrings(code);
      const hasStackOps =
        /\bpush\b|\bpop\b|\bpeek\b|\btop\b|\bappend\b/.test(lowerCode) ||
        (clean.includes('[') && /\bif\b|\bswitch\b|\bwhile\b/i.test(clean));
      if (!hasStackOps) {
        return 'Missing Stack data structure operations (push/pop/top/overflow-underflow handling).';
      }
      return null;
    }
  },
  {
    id: 'queue',
    label: 'Queue Operations',
    problemKeywords: /\b(circular\s+queue|priority\s+queue|double[- ]ended\s+queue|deque|queue)\b/i,
    verifyCode: (code, lowerCode) => {
      const clean = stripCommentsAndStrings(code);
      const hasQueueOps =
        /\benqueue\b|\bdequeue\b|\bfront\b|\brear\b|\bpopleft\b|\bappend\b|\bpoll\b|\boffer\b/.test(lowerCode) ||
        (clean.includes('[') && /\bif\b|\bswitch\b|\bwhile\b/i.test(clean));
      if (!hasQueueOps) {
        return 'Missing Queue operations (enqueue/dequeue/front/rear handling).';
      }
      return null;
    }
  },
  {
    id: 'linked_list',
    label: 'Linked List',
    problemKeywords: /\blinked\s+list\b/i,
    verifyCode: (code, lowerCode) => {
      const hasNodeStruct = /\b(struct|class)\b/.test(lowerCode) && /\b(next|head|node|prev|link)\b/.test(lowerCode);
      const hasListObj = /\bLinkedList\b/.test(code);
      if (!hasNodeStruct && !hasListObj) {
        return 'Missing Linked List node structure (next/head pointers or Node class).';
      }
      return null;
    }
  },
  {
    id: 'matrix',
    label: 'Matrix Operations',
    problemKeywords: /\bmatrix|matrices\b/i,
    verifyCode: (code) => {
      const clean = stripCommentsAndStrings(code);
      const loopMatches = clean.match(/\b(for|while)\b/gi) || [];
      if (loopMatches.length < 2) {
        return 'Missing nested loops required for 2D matrix traversal/computation.';
      }
      return null;
    }
  },
  {
    id: 'gcd_lcm',
    label: 'GCD / LCM Computation',
    problemKeywords: /\b(gcd|hcf|lcm|greatest common divisor)\b/i,
    verifyCode: (code, lowerCode) => {
      const clean = stripCommentsAndStrings(code);
      if (!hasLoopOrRecursion(clean) && !/\bmath\.gcd\b|\b__gcd\b/.test(lowerCode)) {
        return 'Missing iterative or recursive logic to compute GCD/LCM.';
      }
      return null;
    }
  },
  {
    id: 'even_odd',
    label: 'Even / Odd Check',
    problemKeywords: /\beven\s+(?:or|and)\s+odd\b|\beven\/odd\b/i,
    verifyCode: (code) => {
      const clean = stripCommentsAndStrings(code);
      if (!(clean.includes('%') || clean.includes('&')) || !/\bif\b/i.test(clean)) {
        return 'Missing modulo "% 2" or bitwise "& 1" conditional check for Even/Odd.';
      }
      return null;
    }
  },
  {
    id: 'reverse_digits',
    label: 'Reverse Number / String',
    problemKeywords: /\breverse\s+(?:a\s+|an\s+)?(?:number|integer|string|array)\b/i,
    verifyCode: (code, lowerCode) => {
      const clean = stripCommentsAndStrings(code);
      const hasRevLogic =
        hasLoopOrRecursion(clean) ||
        lowerCode.includes('[::-1]') ||
        lowerCode.includes('reverse(') ||
        lowerCode.includes('strrev');
      if (!hasRevLogic) {
        return 'Missing reversal loop or built-in reverse logic.';
      }
      return null;
    }
  },
  {
    id: 'calculator',
    label: 'Arithmetic Calculator',
    problemKeywords: /\bcalculator\b/i,
    verifyCode: (code) => {
      const clean = stripCommentsAndStrings(code);
      const hasOps = clean.includes('+') && clean.includes('-');
      const hasBranch = /\b(switch|if|elif|else if)\b/i.test(clean);
      if (!hasOps || !hasBranch) {
        return 'Missing arithmetic operator branching (switch/if-else for +, -, *, /) required for a Calculator.';
      }
      return null;
    }
  }
];

function validateSqlAgainstAssignment(
  code: string,
  problemText: string,
  output: string
): CodeValidationResult | null {
  const lowerCode = code.toLowerCase();
  const lowerProb = problemText.toLowerCase();
  const normOut = normalizeOutputText(output);

  if (!normOut) {
    return {
      verdict: 'Wrong',
      isCorrect: false,
      suitabilityScore: 0,
      reason: 'SQL query produced no output.'
    };
  }

  // Check if assignment names a specific seeded table (students, courses, enrollments, faculty)
  const knownTables = ['students', 'courses', 'enrollments', 'faculty'];
  const mentionedTables = knownTables.filter((t) => new RegExp(`\\b${t}\\b`, 'i').test(lowerProb));
  if (mentionedTables.length > 0) {
    const missingTables = mentionedTables.filter((t) => !new RegExp(`\\b${t}\\b`, 'i').test(lowerCode));
    if (missingTables.length === mentionedTables.length) {
      return {
        verdict: 'Wrong',
        isCorrect: false,
        suitabilityScore: 0,
        reason: `SQL query does not reference the required table (${mentionedTables.join(', ')}) specified in the assignment.`
      };
    }
  }

  // Check required SQL operation keywords if clearly specified
  if (/\binsert\b/i.test(lowerProb) && !/\binsert\b/i.test(lowerCode)) {
    return { verdict: 'Wrong', isCorrect: false, suitabilityScore: 0, reason: 'Assignment requires an INSERT SQL statement.' };
  }
  if (/\bupdate\b/i.test(lowerProb) && !/\bupdate\b/i.test(lowerCode)) {
    return { verdict: 'Wrong', isCorrect: false, suitabilityScore: 0, reason: 'Assignment requires an UPDATE SQL statement.' };
  }
  if (/\bdelete\b/i.test(lowerProb) && !/\bdelete\b/i.test(lowerCode)) {
    return { verdict: 'Wrong', isCorrect: false, suitabilityScore: 0, reason: 'Assignment requires a DELETE SQL statement.' };
  }
  if (/\bjoin\b/i.test(lowerProb) && !/\bjoin\b/i.test(lowerCode)) {
    return { verdict: 'Wrong', isCorrect: false, suitabilityScore: 0, reason: 'Assignment requires a SQL JOIN query.' };
  }
  if (/\bgroup\s+by\b/i.test(lowerProb) && !/\bgroup\s+by\b/i.test(lowerCode)) {
    return { verdict: 'Wrong', isCorrect: false, suitabilityScore: 0, reason: 'Assignment requires GROUP BY aggregation.' };
  }
  if (/\bwhere\b|\bgpa\b|\bsemester\b|\bbranch\b/i.test(lowerProb) && /\b(>=|<=|>|<|=)\b/.test(lowerProb) && !/\bwhere\b/i.test(lowerCode)) {
    return { verdict: 'Wrong', isCorrect: false, suitabilityScore: 0, reason: 'Assignment requires filtering with a WHERE clause.' };
  }

  return null;
}

export async function evaluateCodeSuitability(params: {
  assignment?: AssignmentLike | null;
  language: string;
  code: string;
  executionResult: ExecutionResponse;
  stdin?: string;
}): Promise<CodeValidationResult> {
  const { assignment, language, code, executionResult, stdin = '' } = params;
  const trimmedCode = String(code || '').trim();

  if (!trimmedCode) {
    return {
      verdict: 'Wrong',
      isCorrect: false,
      suitabilityScore: 0,
      reason: 'No source code provided.'
    };
  }

  // Layer 1: Compilation / Runtime / Timeout failures are ALWAYS Wrong
  if (executionResult.status !== 'success') {
    const errSnippet = String(executionResult.error || '').split('\n')[0]?.trim();
    return {
      verdict: 'Wrong',
      isCorrect: false,
      suitabilityScore: 0,
      reason:
        executionResult.status === 'compilation_error'
          ? `Compilation error — code failed to build${errSnippet ? `: ${errSnippet}` : '.'}`
          : executionResult.status === 'timeout'
          ? 'Execution timed out (possible infinite loop or missing exit condition).'
          : `Runtime error during execution${errSnippet ? `: ${errSnippet}` : '.'}`
    };
  }

  const problemText = `${assignment?.title || ''} ${assignment?.problem_statement || ''} ${assignment?.instructions || ''}`.trim();
  const normOut = normalizeOutputText(executionResult.output);

  // Layer 2: Starter boilerplate / dummy print check
  if (isStarterBoilerplate(trimmedCode, executionResult.output, problemText)) {
    return {
      verdict: 'Wrong',
      isCorrect: false,
      suitabilityScore: 0,
      reason: 'Default starter template ("Hello SmartLab!" / "Hello World") submitted instead of the assigned program.'
    };
  }

  // Layer 3: Faculty Expected Output / Sample Input Verification
  const expectedOutRaw = String(assignment?.expected_output || '').trim();
  const sampleInRaw = String(assignment?.sample_input || '').trim();

  if (expectedOutRaw) {
    let actualToCompare = executionResult.output;
    let checkRes = executionResult;

    // If faculty specified sample_input and student ran with different/empty stdin, run internal check with sample_input
    if (sampleInRaw && sampleInRaw !== String(stdin || '').trim()) {
      try {
        checkRes = await executeCode({
          language: language as any,
          code: trimmedCode,
          stdin: sampleInRaw
          // omit studentUsn so internal test-case check never penalizes run counter
        });
        actualToCompare = checkRes.output;
      } catch {}
    }

    if (checkRes.status !== 'success') {
      return {
        verdict: 'Wrong',
        isCorrect: false,
        suitabilityScore: 0,
        reason: `Program failed when tested against faculty sample input ("${sampleInRaw}"): ${checkRes.error || checkRes.status}.`
      };
    }

    const normActual = normalizeOutputText(actualToCompare).toLowerCase();
    const normExpected = normalizeOutputText(expectedOutRaw).toLowerCase();

    if (!normActual) {
      return {
        verdict: 'Wrong',
        isCorrect: false,
        suitabilityScore: 0,
        reason: `Program produced no output; expected "${expectedOutRaw}".`
      };
    }

    const expectedLines = normExpected.split('\n').filter(Boolean);
    const allLinesPresent = expectedLines.every((line) => normActual.includes(line));

    if (!allLinesPresent) {
      return {
        verdict: 'Wrong',
        isCorrect: false,
        suitabilityScore: 0,
        reason: `Output mismatch for test case — expected "${expectedOutRaw}", got "${normalizeOutputText(actualToCompare).slice(0, 120)}".`
      };
    }
  }

  // Layer 4: SQL-specific suitability validation
  if (String(language).toUpperCase() === 'SQL') {
    const sqlErr = validateSqlAgainstAssignment(trimmedCode, problemText, executionResult.output);
    if (sqlErr) return sqlErr;
    return {
      verdict: 'Correct',
      isCorrect: true,
      suitabilityScore: 100,
      reason: 'SQL query executed cleanly and matches the assigned database requirements.'
    };
  }

  // Layer 5: Program Suitability & Cross-Program Mismatch Check
  const lowerCode = trimmedCode.toLowerCase();
  const lowerOut = normOut.toLowerCase();
  const cleanCode = stripCommentsAndStrings(trimmedCode);

  const matchedRules = PROBLEM_RULES.filter((rule) => rule.problemKeywords.test(problemText));

  // Verify all matched rules for this assignment
  for (const rule of matchedRules) {
    const failure = rule.verifyCode(trimmedCode, lowerCode, normOut, lowerOut, language);
    if (failure) {
      return {
        verdict: 'Wrong',
        isCorrect: false,
        suitabilityScore: 0,
        reason: `Not suitable for "${assignment?.title || rule.label}": ${failure}`
      };
    }
  }

  // If assignment matched NO built-in preset rule, still check if student wrote a completely DIFFERENT classic program!
  if (matchedRules.length === 0 && problemText.length > 0) {
    const conflictingRule = PROBLEM_RULES.find(
      (rule) => rule.codeSignature && rule.codeSignature(lowerCode, lowerOut) && !rule.problemKeywords.test(problemText)
    );
    if (conflictingRule) {
      return {
        verdict: 'Wrong',
        isCorrect: false,
        suitabilityScore: 0,
        reason: `Code appears to implement "${conflictingRule.label}", which does not match the assigned program ("${assignment?.title || 'Lab Assignment'}").`
      };
    }
  }

  // Check if assignment requires computation/input/algorithm and student wrote a trivial single print statement
  const requiresComputation = /\b(input|read|accept|calculate|compute|check|find|display\s+all|series|pattern|sort|search|convert|count|sum|average|matrix|array|table|loop|recursion|function|class)\b/i.test(
    problemText
  );
  if (requiresComputation && matchedRules.length === 0) {
    const hasBasicLogic =
      hasLoopOrRecursion(cleanCode) ||
      /\bif\b|\bswitch\b|\bScanner\b|\binput\s*\(|\bscanf\b|\bcin\b|[+\-*/%]=?/.test(cleanCode);
    if (!hasBasicLogic) {
      return {
        verdict: 'Wrong',
        isCorrect: false,
        suitabilityScore: 0,
        reason: 'Code only prints static text without implementing the input/computation logic required by the assignment.'
      };
    }
  }

  // Layer 6: Check if problem statement explicitly quotes required output strings (e.g., display 'Prime Number')
  if (!expectedOutRaw && problemText) {
    const quotedStrings = Array.from(problemText.matchAll(/['"]([^'"\n]{3,40})['"]/g))
      .map((m) => m[1].trim())
      .filter((s) => !s.includes('http') && /[a-zA-Z]/.test(s));

    if (quotedStrings.length >= 2) {
      // Problem gives specific output labels like 'Prime Number' / 'Not a Prime Number' or 'Valid' / 'Invalid'
      const matchesAnyQuotedInOutputOrCode = quotedStrings.some(
        (qs) => lowerOut.includes(qs.toLowerCase()) || lowerCode.includes(qs.toLowerCase())
      );
      if (!matchesAnyQuotedInOutputOrCode) {
        return {
          verdict: 'Wrong',
          isCorrect: false,
          suitabilityScore: 0,
          reason: `Output/code does not produce any of the expected labels specified in the problem (${quotedStrings.map((s) => `"${s}"`).join(' / ')}).`
        };
      }
    }
  }

  // Layer 7: Check if output is completely empty when problem expects output
  if (!normOut && /\b(print|display|output|show|find|check)\b/i.test(problemText)) {
    return {
      verdict: 'Partial',
      isCorrect: false,
      suitabilityScore: 40,
      reason: 'Program compiled and ran without errors, but produced no output.'
    };
  }

  return {
    verdict: 'Correct',
    isCorrect: true,
    suitabilityScore: 100,
    reason: expectedOutRaw
      ? 'Code compiled cleanly, passed expected output test case, and matches the assigned program.'
      : 'Code compiled cleanly and matches the assigned program requirements.'
  };
}
