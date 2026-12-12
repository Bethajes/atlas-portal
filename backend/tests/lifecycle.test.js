/**
 * Lifecycle rules: year/level mapping, graduation eligibility, and academic
 * progression. Prisma is mocked at the model level; no records are written.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const prisma = require('../src/services/prisma');
const {
  yearToLevel,
  checkGraduationEligibility,
  progressStudent,
  graduateStudent,
} = require('../src/services/lifecycle.service');

/** Patch Prisma proxy methods directly; restore after each test. */
function patch(t, object, method, implementation) {
  const original = object[method];
  object[method] = implementation;
  t.after(() => {
    object[method] = original;
  });
}

const SETTINGS = {
  'academic.progressionMinCredits': { 1: 24, 2: 56, 3: 88 },
  'academic.progressionMinCGPA': 2.0,
  'academic.graduationMinCGPA': 2.0,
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

function gradeRow({ courseId, credits = 3, letterGrade = 'A', score = 95 }) {
  return {
    status: letterGrade === 'F' ? 'FAILED' : 'COMPLETED',
    grade: score,
    letterGrade,
    section: {
      courseId,
      course: { id: courseId, code: courseId.toUpperCase(), title: courseId, credits },
      semester: { id: 'sem1', name: 'Fall 2026', year: 2026, type: 'FALL' },
    },
  };
}

function makeStudent(overrides = {}) {
  return {
    id: 'student-1',
    userId: 'user-1',
    programId: 'program-1',
    status: 'ACTIVE',
    currentYear: 1,
    currentSemester: 'FALL',
    academicLevel: 'FRESHMAN',
    program: { id: 'program-1', durationYears: 4, totalCredits: 6, minGPA: 2.0 },
    ...overrides,
  };
}

test('yearToLevel maps years to academic levels with a senior fallback', () => {
  assert.equal(yearToLevel(0), 'ADMITTED');
  assert.equal(yearToLevel(1), 'FRESHMAN');
  assert.equal(yearToLevel(2), 'SOPHOMORE');
  assert.equal(yearToLevel(3), 'JUNIOR');
  assert.equal(yearToLevel(4), 'SENIOR');
  assert.equal(yearToLevel(9), 'SENIOR');
});

test('graduation is eligible when credits, required courses, and CGPA are satisfied', async (t) => {
  mockSettings(t);
  patch(t, prisma.student, 'findUnique', async () => makeStudent());
  patch(t, prisma.programCourse, 'findMany', async () => []);
  patch(t, prisma.sectionEnrollment, 'findMany', async () => [
    gradeRow({ courseId: 'cs101', credits: 3, letterGrade: 'A' }),
    gradeRow({ courseId: 'cs102', credits: 3, letterGrade: 'B', score: 72 }),
  ]);
  patch(t, prisma.enrollment, 'findMany', async () => []);

  const result = await checkGraduationEligibility('student-1');

  assert.equal(result.eligible, true);
  assert.equal(result.completedCredits, 6);
  assert.equal(result.cgpa, 3.5);
  assert.equal(result.requiredCoursesCompleted, 0);
});

test('graduation is blocked by a missing required course', async (t) => {
  mockSettings(t);
  patch(t, prisma.student, 'findUnique', async () => makeStudent());
  patch(t, prisma.programCourse, 'findMany', async () => [
    { courseId: 'cs999', course: { code: 'CS999' } },
  ]);
  patch(t, prisma.sectionEnrollment, 'findMany', async () => [
    gradeRow({ courseId: 'cs101', credits: 3, letterGrade: 'A' }),
    gradeRow({ courseId: 'cs102', credits: 3, letterGrade: 'B', score: 72 }),
  ]);
  patch(t, prisma.enrollment, 'findMany', async () => []);

  const result = await checkGraduationEligibility('student-1');

  assert.equal(result.eligible, false);
  assert.equal(result.missingRequiredCount, 1);
  assert.match(result.reason, /CS999/);
});

test('graduation is blocked by insufficient credits', async (t) => {
  mockSettings(t);
  patch(t, prisma.student, 'findUnique', async () => makeStudent({
    program: { id: 'program-1', durationYears: 4, totalCredits: 12, minGPA: 2.0 },
  }));
  patch(t, prisma.programCourse, 'findMany', async () => []);
  patch(t, prisma.sectionEnrollment, 'findMany', async () => [
    gradeRow({ courseId: 'cs101', credits: 3, letterGrade: 'A' }),
    gradeRow({ courseId: 'cs102', credits: 3, letterGrade: 'B', score: 72 }),
  ]);
  patch(t, prisma.enrollment, 'findMany', async () => []);

  const result = await checkGraduationEligibility('student-1');

  assert.equal(result.eligible, false);
  assert.match(result.reason, /Insufficient credits/);
});

test('graduation is blocked by a CGPA below the program minimum', async (t) => {
  mockSettings(t);
  patch(t, prisma.student, 'findUnique', async () => makeStudent({
    program: { id: 'program-1', durationYears: 4, totalCredits: 3, minGPA: 2.0 },
  }));
  patch(t, prisma.programCourse, 'findMany', async () => []);
  patch(t, prisma.sectionEnrollment, 'findMany', async () => [
    gradeRow({ courseId: 'cs101', credits: 3, letterGrade: 'D', score: 40 }),
  ]);
  patch(t, prisma.enrollment, 'findMany', async () => []);

  const result = await checkGraduationEligibility('student-1');

  assert.equal(result.eligible, false);
  assert.match(result.reason, /CGPA/);
});

test('progressStudent promotes an eligible student and writes an audit entry', async (t) => {
  mockSettings(t);
  patch(t, prisma.student, 'findUnique', async () => makeStudent());
  patch(t, prisma.sectionEnrollment, 'findMany', async () => (
    Array.from({ length: 8 }, (_, index) => gradeRow({
      courseId: `cs${101 + index}`,
      credits: 3,
      letterGrade: 'A',
    }))
  ));
  patch(t, prisma.enrollment, 'findMany', async () => []);
  patch(t, prisma.academicSemester, 'findFirst', async () => ({
    id: 'sem-spring',
    type: 'SPRING',
  }));

  let auditEntry = null;
  let studentUpdate = null;
  patch(t, prisma, '$transaction', async (callback) => callback({
    student: {
      update: async (args) => {
        studentUpdate = args;
        return { ...makeStudent({ currentYear: 2, academicLevel: 'SOPHOMORE' }), user: { id: 'user-1' } };
      },
    },
    auditLog: {
      create: async (args) => { auditEntry = args.data; return args.data; },
    },
  }));
  patch(t, prisma.notification, 'create', async () => ({}));

  const result = await progressStudent('student-1', 'registrar-1');

  assert.equal(result.promoted, true);
  assert.equal(result.newYear, 2);
  assert.equal(result.newLevel, 'SOPHOMORE');
  assert.equal(result.completedCredits, 24);
  assert.equal(studentUpdate.data.currentYear, 2);
  assert.equal(studentUpdate.data.currentSemesterId, 'sem-spring');
  assert.equal(auditEntry.action, 'PROGRESS_STUDENT');
});

test('progressStudent blocks progression when credits are insufficient', async (t) => {
  mockSettings(t);
  patch(t, prisma.student, 'findUnique', async () => makeStudent());
  patch(t, prisma.sectionEnrollment, 'findMany', async () => [
    gradeRow({ courseId: 'cs101', credits: 3, letterGrade: 'A' }),
  ]);
  patch(t, prisma.enrollment, 'findMany', async () => []);
  patch(t, prisma.academicSemester, 'findFirst', async () => ({ id: 'sem1', type: 'FALL' }));

  const result = await progressStudent('student-1', 'registrar-1');

  assert.equal(result.promoted, false);
  assert.match(result.reason, /Insufficient credits/);
  assert.equal(result.completedCredits, 3);
  assert.equal(result.minCredits, 24);
});

test('progressStudent sets probation when credits and CGPA are both below policy', async (t) => {
  mockSettings(t);
  patch(t, prisma.student, 'findUnique', async () => makeStudent());
  patch(t, prisma.sectionEnrollment, 'findMany', async () => [
    gradeRow({ courseId: 'cs101', credits: 3, letterGrade: 'D', score: 40 }),
  ]);
  patch(t, prisma.enrollment, 'findMany', async () => []);
  patch(t, prisma.academicSemester, 'findFirst', async () => ({ id: 'sem1', type: 'FALL' }));

  let updateData = null;
  let notificationData = null;
  patch(t, prisma.student, 'update', async ({ data }) => {
    updateData = data;
    return makeStudent({ status: 'PROBATION' });
  });
  patch(t, prisma.notification, 'create', async ({ data }) => {
    notificationData = data;
    return data;
  });

  const result = await progressStudent('student-1', 'registrar-1');

  assert.equal(result.promoted, false);
  assert.equal(updateData.status, 'PROBATION');
  assert.equal(notificationData.userId, 'user-1');
  assert.equal(notificationData.type, 'WARNING');
  assert.match(notificationData.title, /Probation/);
  assert.match(result.reason, /Insufficient credits/);
});

test('graduateStudent transitions an eligible student and writes an audit entry', async (t) => {
  mockSettings(t);
  patch(t, prisma.student, 'findUnique', async () => makeStudent());
  patch(t, prisma.programCourse, 'findMany', async () => []);
  patch(t, prisma.sectionEnrollment, 'findMany', async () => [
    gradeRow({ courseId: 'cs101', credits: 3, letterGrade: 'A' }),
    gradeRow({ courseId: 'cs102', credits: 3, letterGrade: 'B', score: 72 }),
  ]);
  patch(t, prisma.enrollment, 'findMany', async () => []);

  let auditEntry = null;
  patch(t, prisma, '$transaction', async (callback) => callback({
    student: {
      update: async () => ({
        ...makeStudent({ status: 'GRADUATED', academicLevel: 'GRADUATED' }),
        user: { id: 'user-1', name: 'Test Student' },
      }),
    },
    auditLog: {
      create: async (args) => { auditEntry = args.data; return args.data; },
    },
  }));
  patch(t, prisma.notification, 'create', async () => ({}));

  const result = await graduateStudent('student-1', 'registrar-1');

  assert.equal(result.eligible, true);
  assert.equal(result.cgpa, 3.5);
  assert.equal(result.completedCredits, 6);
  assert.equal(result.student.status, 'GRADUATED');
  assert.equal(auditEntry.action, 'GRADUATE_STUDENT');
});

test('graduateStudent throws when eligibility requirements are not met', async (t) => {
  mockSettings(t);
  patch(t, prisma.student, 'findUnique', async () => makeStudent({
    program: { id: 'program-1', durationYears: 4, totalCredits: 12, minGPA: 2.0 },
  }));
  patch(t, prisma.programCourse, 'findMany', async () => []);
  patch(t, prisma.sectionEnrollment, 'findMany', async () => [
    gradeRow({ courseId: 'cs101', credits: 3, letterGrade: 'A' }),
    gradeRow({ courseId: 'cs102', credits: 3, letterGrade: 'B', score: 72 }),
  ]);
  patch(t, prisma.enrollment, 'findMany', async () => []);

  await assert.rejects(
    graduateStudent('student-1', 'registrar-1'),
    /Insufficient credits/
  );
});

test('graduated students cannot progress again', async (t) => {
  mockSettings(t);
  patch(t, prisma.student, 'findUnique', async () => makeStudent({ status: 'GRADUATED' }));

  const result = await progressStudent('student-1', 'registrar-1');
  assert.equal(result.promoted, false);
  assert.match(result.reason, /already graduated/);
});
