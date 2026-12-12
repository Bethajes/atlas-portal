const test = require('node:test');
const assert = require('node:assert/strict');

const prisma = require('../src/services/prisma');
const emailService = require('../src/services/email.service');
const { issueWarning, acknowledgeWarning } = require('../src/services/warning.service');
const { recordExitExam, getExitExamGraduationBlock } = require('../src/services/exitExam.service');

function patch(target, key, value) {
  const original = target[key];
  target[key] = value;
  return () => { target[key] = original; };
}

test('issueWarning creates a warning and notifies the student', async (t) => {
  const restores = [];
  t.after(() => restores.reverse().forEach((r) => r()));

  restores.push(patch(prisma.student, 'findUnique', async () => ({ id: 's1', userId: 'u-student' })));
  restores.push(patch(prisma.academicSemester, 'findUnique', async () => ({ id: 'sem1' })));
  let created = null;
  restores.push(patch(prisma.academicWarning, 'create', async (args) => {
    created = args.data;
    return { id: 'w1', ...args.data, student: { id: 's1', studentId: 'NGU-1', user: { id: 'u-student', name: 'A' } }, issuedBy: { id: 'u-admin', name: 'Admin', role: 'ADMIN' }, semester: { id: 'sem1', name: 'Fall 2026' } };
  }));
  restores.push(patch(prisma.auditLog, 'create', async () => ({ id: 'a1' })));
  restores.push(patch(prisma.notificationPreference, 'findUnique', async () => null));
  restores.push(patch(prisma.notification, 'create', async () => ({ id: 'n1' })));
  restores.push(patch(prisma.user, 'findUnique', async () => ({ institutionalEmail: 'x@ngu.edu.et', recoveryEmail: null })));
  restores.push(patch(emailService, 'sendNotificationEmail', async () => ({ sent: false })));

  const warning = await issueWarning({
    studentId: 's1',
    issuedById: 'u-admin',
    semesterId: 'sem1',
    type: 'ACADEMIC',
    severity: 'WARNING',
    title: 'Low GPA',
    message: 'Please improve your GPA.',
  });

  assert.equal(created.studentId, 's1');
  assert.equal(created.type, 'ACADEMIC');
  assert.equal(created.title, 'Low GPA');
  assert.equal(warning.id, 'w1');
});

test('acknowledgeWarning only updates the owning student warning', async (t) => {
  const restores = [];
  t.after(() => restores.reverse().forEach((r) => r()));

  restores.push(patch(prisma.student, 'findUnique', async () => ({ id: 's1' })));
  restores.push(patch(prisma.academicWarning, 'findUnique', async () => ({ id: 'w1', studentId: 's-other', status: 'ACTIVE' })));

  await assert.rejects(
    () => acknowledgeWarning({ warningId: 'w1', userId: 'u-student' }),
    (err) => err.statusCode === 404,
  );
});

test('recordExitExam stores pass/fail from score and getExitExamGraduationBlock respects policy', async (t) => {
  const restores = [];
  t.after(() => restores.reverse().forEach((r) => r()));

  restores.push(patch(prisma.student, 'findUnique', async () => ({ id: 's1', userId: 'u-student' })));
  restores.push(patch(prisma.exitExamRecord, 'findUnique', async () => null));
  restores.push(patch(prisma.exitExamRecord, 'findFirst', async () => null));
  let created = null;
  restores.push(patch(prisma.exitExamRecord, 'create', async (args) => {
    created = args.data;
    return { id: 'e1', ...args.data, student: { id: 's1', studentId: 'NGU-1', user: { id: 'u-student', name: 'A' } }, recordedBy: { id: 'u-admin', name: 'Admin', role: 'ADMIN' } };
  }));
  restores.push(patch(prisma.auditLog, 'create', async () => ({ id: 'a1' })));
  restores.push(patch(prisma.notificationPreference, 'findUnique', async () => null));
  restores.push(patch(prisma.notification, 'create', async () => ({ id: 'n1' })));
  restores.push(patch(prisma.user, 'findUnique', async () => ({ institutionalEmail: 'x@ngu.edu.et', recoveryEmail: null })));
  restores.push(patch(emailService, 'sendNotificationEmail', async () => ({ sent: false })));
  // settings reads fall back to defaults; exitExamPassScore default is 50
  restores.push(patch(prisma.systemSetting, 'findUnique', async () => null));
  restores.push(patch(prisma.systemSetting, 'findMany', async () => []));

  const record = await recordExitExam({
    studentId: 's1',
    recordedById: 'u-admin',
    examName: 'National Exit Examination',
    score: 72,
    maxScore: 100,
    status: 'SCHEDULED',
  });

  assert.equal(created.status, 'PASSED');
  assert.equal(created.passed, true);
  assert.equal(record.id, 'e1');

  // Graduation block behavior when policy requires exit exam.
  restores.push(patch(prisma.systemSetting, 'findUnique', async ({ where }) => {
    if (where.key === 'academic.exitExamRequired') return { key: where.key, value: true };
    if (where.key === 'academic.exitExamName') return { key: where.key, value: 'National Exit Examination' };
    if (where.key === 'academic.exitExamPassScore') return { key: where.key, value: 50 };
    return null;
  }));
  restores.push(patch(prisma.exitExamRecord, 'findMany', async () => []));
  const block = await getExitExamGraduationBlock('s1');
  assert.match(block, /required/i);

  // When a passing record exists, no block.
  restores.push(patch(prisma.exitExamRecord, 'findMany', async () => [{ status: 'PASSED', passed: true }]));
  const noBlock = await getExitExamGraduationBlock('s1');
  assert.equal(noBlock, null);
});
