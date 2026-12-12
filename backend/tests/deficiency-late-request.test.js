const test = require('node:test');
const assert = require('node:assert/strict');

const { getStudentDeficiencyReport } = require('../src/services/deficiency.service');
const { validateRegistration } = require('../src/services/registration.service');

test('deficiency report identifies missing compulsory courses and credit gap', async () => {
  const student = {
    id: 's1',
    studentId: 'NGU-001',
    status: 'ACTIVE',
    academicLevel: 'FRESHMAN',
    currentYear: 1,
    currentSemester: 'FALL',
    cumulativeGPA: 2.5,
    totalCredits: 10,
    programId: 'p1',
    user: { name: 'Test Student', institutionalEmail: 'test@ngu.edu.et' },
    department: { id: 'd1', name: 'CS' },
    program: { id: 'p1', name: 'CS', totalCredits: 30 },
  };

  const client = {
    student: { findUnique: async () => student },
    sectionEnrollment: { findMany: async () => [] },
    enrollment: { findMany: async () => [] },
    programCourse: {
      findMany: async ({ where }) => {
        if (where?.isRequired) {
          return [
            { year: 1, semester: 1, course: { id: 'c1', code: 'CS101', title: 'Intro', credits: 3 } },
            { year: 1, semester: 2, course: { id: 'c2', code: 'CS102', title: 'Data', credits: 3 } },
          ];
        }
        return [{ courseId: 'c1' }];
      },
    },
    systemSetting: { findUnique: async () => null, findMany: async () => [] },
    coursePrerequisites: { findMany: async () => [] },
  };

  const report = await getStudentDeficiencyReport('s1', client);
  assert.equal(report.student.studentId, 'NGU-001');
  assert.ok(report.summary.total >= 2);
  assert.ok(report.deficiencies.some((d) => d.type === 'MISSING_COMPULSORY_COURSE' && d.courseCode === 'CS101'));
  assert.ok(report.deficiencies.some((d) => d.type === 'OUTSTANDING_CREDIT_REQUIREMENT'));
});

test('approved late registration allows validation when window is closed', async () => {
  const now = Date.now();
  const semester = { id: 'sem1', registrationStart: new Date(now - 10_000), registrationEnd: new Date(now - 5_000) };
  const client = {
    student: {
      findUnique: async () => ({
        id: 's1', programId: 'p1', currentYear: 1, currentSemester: 'FALL', status: 'ACTIVE', academicLevel: 'FRESHMAN',
        program: { id: 'p1', name: 'CS', totalCredits: 120 },
      }),
    },
    academicSemester: { findUnique: async () => semester, findFirst: async () => semester },
    course: { findMany: async () => [] },
    programCourse: { findMany: async () => [] },
    sectionEnrollment: { findMany: async () => [] },
    enrollment: { findMany: async () => [] },
    invoice: { findMany: async () => [] },
    systemSetting: { findUnique: async () => null, findMany: async () => [] },
    coursePrerequisites: { findMany: async () => [] },
    lateRegistrationRequest: { findFirst: async () => ({ id: 'late-1' }) },
  };

  await assert.rejects(
    () => validateRegistration({ studentId: 's1', semesterId: 'sem1', selections: [], client, enforceWindow: true }),
    (err) => err.statusCode === 400 && /Select at least one course/.test(err.message)
  );
});
