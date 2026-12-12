const prisma = require('./prisma');
const logAction = require('../utils/audit');
const { sendNotification } = require('./notification.service');
const { getBooleanSetting, getNumberSetting, getSetting } = require('./settings.service');

const EXIT_EXAM_STATUSES = ['NOT_SCHEDULED', 'SCHEDULED', 'PASSED', 'FAILED', 'EXEMPT'];

function cleanText(value, maxLength) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

function normalizeStatus(value) {
  const normalized = String(value || '').trim().toUpperCase();
  return EXIT_EXAM_STATUSES.includes(normalized) ? normalized : null;
}

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

async function resolveStudent(studentId) {
  const student = await prisma.student.findUnique({
    where: { id: studentId },
    include: { user: { select: { id: true, name: true } } },
  });
  if (!student) {
    const err = new Error('Student not found');
    err.statusCode = 404;
    throw err;
  }
  return student;
}

async function computePassed(score, maxScore, status) {
  if (status === 'EXEMPT') return true;
  if (status === 'PASSED') return true;
  if (status === 'FAILED') return false;
  if (status === 'NOT_SCHEDULED' || status === 'SCHEDULED') return null;
  if (score === null) return null;
  const safeMax = maxScore && maxScore > 0 ? maxScore : 100;
  const percent = (score / safeMax) * 100;
  const passScore = await getNumberSetting('academic.exitExamPassScore');
  return percent >= passScore;
}

async function normalizeRecordInput(input = {}, existing = null) {
  const status = normalizeStatus(input.status) || existing?.status || 'SCHEDULED';
  const examName = cleanText(input.examName, 160) || existing?.examName || (await getSetting('academic.exitExamName')) || 'National Exit Examination';
  const score = input.score !== undefined ? toFiniteNumber(input.score) : (existing?.score ?? null);
  const maxScore = input.maxScore !== undefined ? (toFiniteNumber(input.maxScore) ?? 100) : (existing?.maxScore ?? 100);
  const examDate = input.examDate ? new Date(input.examDate) : (existing?.examDate ?? null);
  const notes = input.notes !== undefined ? (cleanText(input.notes, 1000) || null) : (existing?.notes ?? null);

  if (score !== null && (score < 0 || score > maxScore)) {
    const err = new Error(`Score must be between 0 and ${maxScore}`);
    err.statusCode = 400;
    throw err;
  }
  if (examDate && Number.isNaN(examDate.getTime())) {
    const err = new Error('examDate is invalid');
    err.statusCode = 400;
    throw err;
  }

  let passed = existing?.passed ?? null;
  if (status === 'EXEMPT') {
    passed = true;
  } else if (status === 'PASSED') {
    passed = true;
  } else if (status === 'FAILED') {
    passed = false;
  } else if (score !== null && status !== 'NOT_SCHEDULED') {
    // A recorded score determines pass/fail unless explicitly exempt.
    const passScore = await getNumberSetting('academic.exitExamPassScore');
    const percent = (score / maxScore) * 100;
    passed = percent >= passScore;
    return {
      examName,
      examDate,
      score,
      maxScore,
      passed,
      status: passed ? 'PASSED' : 'FAILED',
      notes,
    };
  } else {
    passed = null;
  }

  return { examName, examDate, score, maxScore, passed, status, notes };
}

async function recordExitExam({ studentId, recordedById, attemptNumber, ...input }) {
  const student = await resolveStudent(studentId);
  const requestedAttempt = attemptNumber !== undefined ? Number(attemptNumber) : null;

  const existing = requestedAttempt
    ? await prisma.exitExamRecord.findUnique({
        where: { studentId_attemptNumber: { studentId: student.id, attemptNumber: requestedAttempt } },
      })
    : null;

  let finalAttempt = requestedAttempt;
  if (!finalAttempt) {
    const latest = await prisma.exitExamRecord.findFirst({
      where: { studentId: student.id },
      orderBy: { attemptNumber: 'desc' },
      select: { attemptNumber: true },
    });
    finalAttempt = (latest?.attemptNumber || 0) + 1;
  }
  if (!Number.isInteger(finalAttempt) || finalAttempt < 1) {
    const err = new Error('attemptNumber must be a positive integer');
    err.statusCode = 400;
    throw err;
  }

  const data = await normalizeRecordInput(input, existing);

  const record = existing
    ? await prisma.exitExamRecord.update({
        where: { id: existing.id },
        data,
        include: {
          student: { select: { id: true, studentId: true, user: { select: { id: true, name: true } } } },
          recordedBy: { select: { id: true, name: true, role: true } },
        },
      })
    : await prisma.exitExamRecord.create({
        data: {
          studentId: student.id,
          recordedById,
          attemptNumber: finalAttempt,
          ...data,
        },
        include: {
          student: { select: { id: true, studentId: true, user: { select: { id: true, name: true } } } },
          recordedBy: { select: { id: true, name: true, role: true } },
        },
      });

  await logAction(recordedById, existing ? 'UPDATE_EXIT_EXAM' : 'RECORD_EXIT_EXAM', 'ExitExamRecord', {
    recordId: record.id,
    studentId: student.id,
    attemptNumber: record.attemptNumber,
    status: record.status,
    passed: record.passed,
    score: record.score,
  });

  await sendNotification(
    student.userId,
    `Exit Exam Update: ${record.examName}`,
    record.status === 'PASSED' || record.passed === true
      ? `Your ${record.examName} record has been updated: PASSED${record.score !== null ? ` (${record.score}/${record.maxScore})` : ''}.`
      : record.status === 'FAILED' || record.passed === false
        ? `Your ${record.examName} record has been updated: NOT PASSED${record.score !== null ? ` (${record.score}/${record.maxScore})` : ''}. Please contact the registrar for next steps.`
        : `Your ${record.examName} record has been updated (status: ${record.status.replace(/_/g, ' ')}).`,
    record.passed === true ? 'SUCCESS' : record.passed === false ? 'WARNING' : 'INFO',
    { link: '/student/exit-exam' },
  );

  return record;
}

async function listExitExamRecords({ studentId, status, limit = 100 } = {}) {
  const where = {};
  if (studentId) where.studentId = studentId;
  const normalizedStatus = normalizeStatus(status);
  if (status && normalizedStatus) where.status = normalizedStatus;
  const take = Math.min(200, Math.max(1, Number(limit) || 100));

  return prisma.exitExamRecord.findMany({
    where,
    include: {
      student: {
        select: {
          id: true,
          studentId: true,
          currentYear: true,
          academicLevel: true,
          status: true,
          user: { select: { id: true, name: true } },
          department: { select: { name: true } },
          program: { select: { name: true } },
        },
      },
      recordedBy: { select: { id: true, name: true, role: true } },
    },
    orderBy: [{ updatedAt: 'desc' }, { attemptNumber: 'desc' }],
    take,
  });
}

async function getStudentExitExamByUserId(userId) {
  const student = await prisma.student.findUnique({ where: { userId }, select: { id: true } });
  if (!student) {
    const err = new Error('Student record not found');
    err.statusCode = 404;
    throw err;
  }
  const [required, examName, passScore, records] = await Promise.all([
    getBooleanSetting('academic.exitExamRequired'),
    getSetting('academic.exitExamName'),
    getNumberSetting('academic.exitExamPassScore'),
    listExitExamRecords({ studentId: student.id, limit: 50 }),
  ]);

  const latest = records[0] || null;
  const passed = records.some((r) => r.passed === true || r.status === 'PASSED' || r.status === 'EXEMPT');
  return {
    required: Boolean(required),
    examName: examName || 'National Exit Examination',
    passScore,
    passed,
    latest,
    records,
  };
}

async function getExitExamGraduationBlock(studentId) {
  const required = await getBooleanSetting('academic.exitExamRequired');
  if (!required) return null;
  const examName = (await getSetting('academic.exitExamName')) || 'National Exit Examination';
  const records = await prisma.exitExamRecord.findMany({
    where: { studentId },
    select: { status: true, passed: true },
  });
  const passed = records.some((r) => r.passed === true || r.status === 'PASSED' || r.status === 'EXEMPT');
  if (passed) return null;
  if (records.length === 0) return `${examName} is required for graduation and no record exists yet`;
  return `${examName} requirement not satisfied`;
}

module.exports = {
  EXIT_EXAM_STATUSES,
  recordExitExam,
  listExitExamRecords,
  getStudentExitExamByUserId,
  getExitExamGraduationBlock,
};
