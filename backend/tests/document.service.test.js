/**
 * Official document generation: data builders and HTML rendering.
 * Prisma calls are replaced with in-memory doubles; no database is touched.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const prisma = require('../src/services/prisma');
const {
  escapeHtml,
  buildAcademicRecordData,
  buildTranscriptData,
  buildRegistrationSlipData,
  buildAdmissionLetterData,
  renderAcademicRecordDocument,
  renderTranscriptDocument,
  renderRegistrationSlipDocument,
  renderAdmissionLetterDocument,
  documentFilename,
} = require('../src/services/document.service');

/** Patch Prisma proxy methods directly; restore after each test. */
function patch(t, object, method, implementation) {
  const original = object[method];
  object[method] = implementation;
  t.after(() => {
    object[method] = original;
  });
}

function mockSettings(t) {
  const settings = {
    'academic.passingGradePoints': 1.0,
    'academic.passingScore': 50,
  };
  patch(t, prisma.systemSetting, 'findUnique', async ({ where }) => {
    if (Object.prototype.hasOwnProperty.call(settings, where.key)) {
      return { key: where.key, value: settings[where.key] };
    }
    return null;
  });
}

function makeStudent(overrides = {}) {
  return {
    id: 'student-1',
    userId: 'user-1',
    studentId: 'CS-26-0001',
    firstName: 'Abebe',
    fatherName: 'Kebede',
    email: 'abebe.kebede@ngu.edu.et',
    status: 'ACTIVE',
    academicLevel: 'FRESHMAN',
    currentYear: 1,
    currentSemester: 'FALL',
    enrollmentYear: 2026,
    graduatedAt: null,
    user: { id: 'user-1', name: 'Abebe Kebede', institutionalEmail: 'abebe.kebede@ngu.edu.et' },
    program: { id: 'program-1', name: 'Computer Science', code: 'CS', degreeLevel: 'BSc', totalCredits: 120 },
    department: { id: 'dept-1', name: 'Computing', code: 'CS' },
    ...overrides,
  };
}

function gradeRow({
  courseId = 'c1',
  code = 'CS101',
  title = 'Introduction to Computing',
  credits = 3,
  letterGrade = 'A',
  grade = 92,
  status = 'COMPLETED',
  semesterId = 'sem1',
} = {}) {
  return {
    status,
    grade,
    letterGrade,
    section: {
      courseId,
      course: { id: courseId, code, title, credits },
      semester: { id: semesterId, name: 'Fall 2026', year: 2026, type: 'FALL' },
    },
  };
}

function studentClient(student, rows = []) {
  return {
    student: { findUnique: async () => student },
    sectionEnrollment: { findMany: async () => rows },
    enrollment: { findMany: async () => [] },
  };
}

test('escapeHtml neutralizes markup in document fields', () => {
  assert.equal(
    escapeHtml('<script>alert("x")</script>'),
    '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;',
  );
  assert.equal(escapeHtml("O'Neil & Sons"), 'O&#39;Neil &amp; Sons');
});

test('buildAcademicRecordData uses the shared record and earned credits', async (t) => {
  mockSettings(t);
  const client = studentClient(makeStudent(), [
    gradeRow({ courseId: 'c1', code: 'CS101', credits: 3, letterGrade: 'A' }),
    gradeRow({ courseId: 'c2', code: 'CS102', title: 'Data Structures', credits: 3, letterGrade: 'F', grade: 25, status: 'FAILED' }),
  ]);

  const data = await buildAcademicRecordData('student-1', client);

  assert.equal(data.title, 'Unofficial Academic Record');
  assert.equal(data.student.studentId, 'CS-26-0001');
  assert.equal(data.cgpa, 2);
  assert.equal(data.earnedCredits, 3);
  assert.equal(data.attemptedCredits, 6);
  assert.equal(data.terms[0].courses.length, 2);
});

test('academic record HTML is printable, labelled unofficial, and escaped', () => {
  const html = renderAcademicRecordDocument({
    institution: 'New Generation University College',
    title: 'Unofficial Academic Record',
    generatedAt: new Date('2026-12-12T00:00:00.000Z'),
    student: { name: '<b>Abebe</b>', studentId: 'CS-26-0001', email: 'abebe@ngu.edu.et', status: 'ACTIVE' },
    program: { name: 'Computer Science' },
    department: { name: 'Computing' },
    cgpa: 3.5,
    earnedCredits: 6,
    attemptedCredits: 6,
    terms: [{
      label: 'Fall 2026 (2026)',
      semesterGPA: 3.5,
      courses: [{ code: 'CS101', title: '<script>alert(1)</script>', credits: 3, grade: 'A', status: 'COMPLETED', passed: true }],
    }],
  });

  assert.match(html, /New Generation University College/);
  assert.match(html, /Unofficial/);
  assert.match(html, /CS-26-0001/);
  assert.match(html, /3\.50/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('transcript documents are restricted to graduates', async (t) => {
  mockSettings(t);
  const client = studentClient(makeStudent({ status: 'ACTIVE', academicLevel: 'SENIOR' }), []);

  await assert.rejects(
    buildTranscriptData('student-1', client),
    (error) => error.statusCode === 403 && /after graduation/.test(error.message),
  );
});

test('transcript data includes completed coursework for graduates', async (t) => {
  mockSettings(t);
  const graduated = makeStudent({
    status: 'GRADUATED',
    academicLevel: 'GRADUATED',
    graduatedAt: new Date('2030-06-15T00:00:00.000Z'),
  });
  const client = studentClient(graduated, [
    gradeRow({ courseId: 'c1', code: 'CS101', credits: 3, letterGrade: 'A' }),
    gradeRow({ courseId: 'c2', code: 'CS102', title: 'Data Structures', credits: 3, letterGrade: 'F', grade: 20, status: 'FAILED' }),
  ]);

  const data = await buildTranscriptData('student-1', client);
  const html = renderTranscriptDocument(data);

  assert.equal(data.title, 'Official Academic Transcript');
  assert.equal(data.totalCreditsEarned, 3);
  assert.equal(data.terms[0].courses.length, 1);
  assert.equal(data.terms[0].courses[0].code, 'CS101');
  assert.match(html, /Official/);
  assert.match(html, /CS101/);
  assert.doesNotMatch(html, /CS102/);
});

test('registration slip data maps courses, sections, and instructors', async () => {
  const client = {
    semesterRegistration: {
      findUnique: async () => ({
        id: 'reg-1',
        status: 'APPROVED',
        academicYear: '2026',
        registrationDate: new Date('2026-09-01T00:00:00.000Z'),
        approvedAt: new Date('2026-09-02T00:00:00.000Z'),
        rejectionReason: null,
        totalCredits: 6,
        student: makeStudent({ status: 'ACTIVE' }),
        academicSemester: { id: 'sem1', name: 'Fall 2026', type: 'FALL', year: 2026 },
        registrationCourse: [
          {
            courseId: 'c1',
            status: 'ENROLLED',
            course: { id: 'c1', code: 'CS101', title: 'Introduction to Computing', credits: 3 },
            section: {
              name: 'A',
              sectionCode: 'CS101-A1',
              instructor: { user: { name: 'Dr. Selam' } },
            },
          },
          {
            courseId: 'c2',
            status: 'ENROLLED',
            course: { id: 'c2', code: 'MATH101', title: 'Calculus', credits: 3 },
            section: null,
          },
        ],
      }),
    },
  };

  const data = await buildRegistrationSlipData('reg-1', client);
  const html = renderRegistrationSlipDocument(data);

  assert.equal(data.courses.length, 2);
  assert.equal(data.courses[0].instructor, 'Dr. Selam');
  assert.equal(data.courses[0].sectionName, 'A');
  assert.equal(data.registration.totalCredits, 6);
  assert.match(html, /Course Registration Slip/);
  assert.match(html, /CS101/);
  assert.match(html, /Dr\. Selam/);
  assert.match(html, /APPROVED/);
});

test('admission letter requires an accepted application with a student account', async () => {
  const application = {
    id: 'app-1',
    applicationNumber: 'APP-2026-0001',
    firstName: 'Abebe',
    lastName: 'Kebede',
    email: 'abebe@example.com',
    phone: '+251900000000',
    status: 'ENROLLED',
    reviewedAt: new Date('2026-09-01T00:00:00.000Z'),
    program: {
      id: 'program-1',
      name: 'Computer Science',
      code: 'CS',
      degreeLevel: 'BACHELOR',
      department: { id: 'dept-1', name: 'Computing', code: 'CS' },
    },
    academicSemester: { id: 'sem1', name: 'Fall 2026', type: 'FALL', year: 2026 },
  };

  const missingStudentClient = {
    admissionApplication: { findUnique: async () => application },
    student: { findFirst: async () => null },
  };
  await assert.rejects(
    buildAdmissionLetterData('app-1', missingStudentClient),
    (error) => error.statusCode === 409,
  );

  const acceptedClient = {
    admissionApplication: { findUnique: async () => application },
    student: { findFirst: async () => makeStudent() },
  };
  const data = await buildAdmissionLetterData('app-1', acceptedClient);
  const html = renderAdmissionLetterDocument(data);

  assert.equal(data.application.applicationNumber, 'APP-2026-0001');
  assert.equal(data.student.studentId, 'CS-26-0001');
  assert.equal(data.program.name, 'Computer Science');
  assert.match(html, /Admission Letter/);
  assert.match(html, /CS-26-0001/);
  assert.match(html, /abebe\.kebede@ngu\.edu\.et/);
  assert.doesNotMatch(html, /temporaryPassword/i);
  assert.equal(
    documentFilename('admission-letter', data),
    'NGU-admission-letter-CS-26-0001.html',
  );
});

test('document filenames are filesystem-safe', () => {
  assert.equal(
    documentFilename('transcript', { student: { studentId: 'CS/26 0001' } }),
    'NGU-transcript-CS-26-0001.html',
  );
  assert.equal(
    documentFilename('academic-record', { student: { studentId: 'CS-26-0001' } }),
    'NGU-academic-record-CS-26-0001.html',
  );
});
