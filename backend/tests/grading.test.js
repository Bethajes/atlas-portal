/**
 * Grading rules: score bands, pass/fail boundaries, weighted GPA, and
 * dual-enrollment grade application. These tests use an in-memory Prisma
 * double so they never touch the development database.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const prisma = require('../src/services/prisma');
const {
  scoreToGrade,
  isValidLetterGrade,
  computeAcademicRecord,
  applyFinalGrade,
} = require('../src/services/grading.service');
const { letterToPoints } = require('../src/utils/gpa');

/**
 * Prisma model delegates are proxies whose method descriptors are empty, so
 * Node's t.mock.method cannot read them. Patch the method directly and restore
 * it when the test finishes.
 */
function patch(t, object, method, implementation) {
  const original = object[method];
  object[method] = implementation;
  t.after(() => {
    object[method] = original;
  });
}

const SETTINGS = {
  'academic.passingGradePoints': 1.0,
  'academic.passingScore': 50,
};

function mockSettings(t) {
  patch(t, prisma.systemSetting, 'findUnique', async ({ where }) => {
    if (Object.prototype.hasOwnProperty.call(SETTINGS, where.key)) {
      return { key: where.key, value: SETTINGS[where.key] };
    }
    return null;
  });
}

function completedRow({ courseId = 'c1', code = 'CS101', credits = 3, letterGrade, grade = null, semesterId = 'sem1' }) {
  return {
    status: letterGrade === 'F' ? 'FAILED' : 'COMPLETED',
    grade,
    letterGrade,
    section: {
      courseId,
      course: { id: courseId, code, title: `${code} title`, credits },
      semester: { id: semesterId, name: 'Fall 2026', year: 2026, type: 'FALL' },
    },
  };
}

test('scoreToGrade maps every band boundary on the 4.0 scale', () => {
  const cases = [
    [100, 'A+', 4.0], [90, 'A+', 4.0], [89.99, 'A', 4.0],
    [85, 'A', 4.0], [84.99, 'A-', 3.7], [80, 'A-', 3.7],
    [79.99, 'B+', 3.3], [75, 'B+', 3.3], [74.99, 'B', 3.0],
    [70, 'B', 3.0], [69.99, 'B-', 2.7], [65, 'B-', 2.7],
    [64.99, 'C+', 2.3], [60, 'C+', 2.3], [59.99, 'C', 2.0],
    [55, 'C', 2.0], [54.99, 'C-', 1.7], [50, 'C-', 1.7],
    [49.99, 'D+', 1.3], [45, 'D+', 1.3], [44.99, 'D', 1.0],
    [40, 'D', 1.0], [39.99, 'D-', 0.7], [35, 'D-', 0.7],
    [34.99, 'F', 0.0], [0, 'F', 0.0],
  ];

  for (const [score, letterGrade, gradePoint] of cases) {
    const result = scoreToGrade(score);
    assert.equal(result.letterGrade, letterGrade, `score ${score}`);
    assert.equal(result.gradePoint, gradePoint, `score ${score}`);
  }
});

test('scoreToGrade rejects missing or non-numeric scores', () => {
  assert.equal(scoreToGrade(null), null);
  assert.equal(scoreToGrade(undefined), null);
  assert.equal(scoreToGrade('not-a-number'), null);
});

test('letter grade validation is case-insensitive and rejects unknown grades', () => {
  assert.equal(isValidLetterGrade('a'), true);
  assert.equal(isValidLetterGrade('b+'), true);
  assert.equal(isValidLetterGrade('F'), true);
  assert.equal(isValidLetterGrade('E'), false);
  assert.equal(isValidLetterGrade(''), false);
  assert.equal(isValidLetterGrade(null), false);
  assert.equal(letterToPoints('A'), 4.0);
  assert.equal(letterToPoints('D'), 1.0);
  assert.equal(letterToPoints('D-'), 0.7);
});

test('computeAcademicRecord weights GPA by credits and excludes failed courses from earned credits', async (t) => {
  mockSettings(t);
  const client = {
    sectionEnrollment: {
      findMany: async () => [
        completedRow({ courseId: 'c1', code: 'CS101', credits: 3, letterGrade: 'A', grade: 92 }),
        completedRow({ courseId: 'c2', code: 'CS102', credits: 3, letterGrade: 'B', grade: 72 }),
        completedRow({ courseId: 'c3', code: 'CS103', credits: 3, letterGrade: 'F', grade: 20 }),
      ],
    },
    enrollment: { findMany: async () => [] },
  };

  const record = await computeAcademicRecord('student-1', client);

  assert.equal(record.cgpa, 2.33);
  assert.equal(record.attemptedCredits, 9);
  assert.equal(record.earnedCredits, 6);
  assert.equal(record.entries.length, 3);
  assert.equal(record.entries.find(e => e.courseId === 'c3').passed, false);
});

test('computeAcademicRecord groups semesters and de-duplicates across enrollment models', async (t) => {
  mockSettings(t);
  const client = {
    sectionEnrollment: {
      findMany: async () => [
        completedRow({ courseId: 'c1', credits: 3, letterGrade: 'A', semesterId: 'sem1' }),
        completedRow({ courseId: 'c2', credits: 3, letterGrade: 'B', semesterId: 'sem2' }),
      ],
    },
    enrollment: {
      // Same course/semester as a section row: must not be double counted.
      findMany: async () => [
        {
          courseId: 'c1',
          semesterId: 'sem1',
          grade: 92,
          letterGrade: 'A',
          status: 'COMPLETED',
          course: { id: 'c1', code: 'CS101', title: 'Intro', credits: 3 },
          academicSemester: { id: 'sem1', name: 'Fall 2026', year: 2026, type: 'FALL' },
        },
      ],
    },
  };

  const record = await computeAcademicRecord('student-1', client);
  assert.equal(record.entries.length, 2);
  assert.equal(record.semesters.length, 2);
  assert.equal(record.cgpa, 3.5);
});

test('applyFinalGrade passes a numeric score and persists the recalculated record', async (t) => {
  mockSettings(t);
  let savedStudent = null;
  let sectionUpdate = null;
  let legacyUpdate = null;

  const client = {
    sectionEnrollment: {
      updateMany: async (args) => { sectionUpdate = args; return { count: 1 }; },
      findMany: async () => [
        completedRow({ courseId: 'c1', credits: 3, letterGrade: 'A', grade: 85 }),
      ],
    },
    enrollment: {
      updateMany: async (args) => { legacyUpdate = args; return { count: 1 }; },
      findMany: async () => [],
    },
    student: {
      update: async ({ data }) => { savedStudent = data; return data; },
    },
  };

  const result = await applyFinalGrade({
    studentId: 'student-1',
    courseId: 'c1',
    semesterId: 'sem1',
    score: 85,
    client,
  });

  assert.equal(result.letterGrade, 'A');
  assert.equal(result.gradePoint, 4.0);
  assert.equal(result.passed, true);
  assert.equal(result.status, 'COMPLETED');
  assert.equal(result.cgpa, 4.0);
  assert.equal(result.earnedCredits, 3);
  assert.equal(sectionUpdate.data.status, 'COMPLETED');
  assert.equal(legacyUpdate.data.status, 'COMPLETED');
  assert.equal(legacyUpdate.where.semesterId, 'sem1');
  assert.equal(savedStudent.cumulativeGPA, 4.0);
  assert.equal(savedStudent.totalCredits, 3);
});

test('applyFinalGrade marks a failing score as FAILED and earns no credits', async (t) => {
  mockSettings(t);
  const client = {
    sectionEnrollment: {
      updateMany: async () => ({ count: 1 }),
      findMany: async () => [
        completedRow({ courseId: 'c1', credits: 3, letterGrade: 'F', grade: 30 }),
      ],
    },
    enrollment: {
      updateMany: async () => ({ count: 1 }),
      findMany: async () => [],
    },
    student: { update: async ({ data }) => data },
  };

  const result = await applyFinalGrade({
    studentId: 'student-1',
    courseId: 'c1',
    semesterId: 'sem1',
    score: 30,
    client,
  });

  assert.equal(result.letterGrade, 'F');
  assert.equal(result.passed, false);
  assert.equal(result.status, 'FAILED');
  assert.equal(result.earnedCredits, 0);
  assert.equal(result.cgpa, 0);
});

test('applyFinalGrade accepts a letter grade without inventing a numeric score', async (t) => {
  mockSettings(t);
  const client = {
    sectionEnrollment: {
      updateMany: async () => ({ count: 1 }),
      findMany: async () => [
        completedRow({ courseId: 'c1', credits: 3, letterGrade: 'B+', grade: null }),
      ],
    },
    enrollment: {
      updateMany: async () => ({ count: 1 }),
      findMany: async () => [],
    },
    student: { update: async ({ data }) => data },
  };

  const result = await applyFinalGrade({
    studentId: 'student-1',
    courseId: 'c1',
    semesterId: 'sem1',
    letterGrade: 'b+',
    client,
  });

  assert.equal(result.letterGrade, 'B+');
  assert.equal(result.gradePoint, 3.3);
  assert.equal(result.score, null);
  assert.equal(result.passed, true);
});
