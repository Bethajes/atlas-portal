const prisma = require('./prisma');
const logAction = require('../utils/audit');
const { sendNotification } = require('./notification.service');

const WARNING_TYPES = ['ACADEMIC', 'ATTENDANCE', 'CONDUCT', 'FINANCIAL', 'OTHER'];
const WARNING_SEVERITIES = ['INFO', 'WARNING', 'PROBATION_RISK', 'FINAL'];
const WARNING_STATUSES = ['ACTIVE', 'ACKNOWLEDGED', 'RESOLVED'];

function normalizeEnum(value, allowed, fallback) {
  const normalized = String(value || '').trim().toUpperCase();
  return allowed.includes(normalized) ? normalized : fallback;
}

function cleanText(value, maxLength) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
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

async function issueWarning({ studentId, issuedById, semesterId, type, severity, title, message }) {
  const cleanTitle = cleanText(title, 160);
  const cleanMessage = cleanText(message, 2000);
  if (!cleanTitle || !cleanMessage) {
    const err = new Error('title and message are required');
    err.statusCode = 400;
    throw err;
  }

  const student = await resolveStudent(studentId);
  let resolvedSemesterId = null;
  if (semesterId) {
    const semester = await prisma.academicSemester.findUnique({ where: { id: String(semesterId) } });
    if (!semester) {
      const err = new Error('Semester not found');
      err.statusCode = 404;
      throw err;
    }
    resolvedSemesterId = semester.id;
  }

  const warning = await prisma.academicWarning.create({
    data: {
      studentId: student.id,
      issuedById,
      semesterId: resolvedSemesterId,
      type: normalizeEnum(type, WARNING_TYPES, 'ACADEMIC'),
      severity: normalizeEnum(severity, WARNING_SEVERITIES, 'WARNING'),
      title: cleanTitle,
      message: cleanMessage,
    },
    include: {
      student: { select: { id: true, studentId: true, user: { select: { id: true, name: true } } } },
      issuedBy: { select: { id: true, name: true, role: true } },
      semester: { select: { id: true, name: true } },
    },
  });

  await logAction(issuedById, 'ISSUE_WARNING', 'AcademicWarning', {
    warningId: warning.id,
    studentId: student.id,
    type: warning.type,
    severity: warning.severity,
  });

  await sendNotification(
    student.userId,
    `Academic Warning: ${warning.title}`,
    warning.message,
    warning.severity === 'FINAL' || warning.severity === 'PROBATION_RISK' ? 'WARNING' : 'INFO',
    { link: '/student/warnings' },
  );

  return warning;
}

async function listWarnings({ studentId, status, type, limit = 100 } = {}) {
  const where = {};
  if (studentId) where.studentId = studentId;
  const normalizedStatus = normalizeEnum(status, WARNING_STATUSES, null);
  const normalizedType = normalizeEnum(type, WARNING_TYPES, null);
  if (status && normalizedStatus) where.status = normalizedStatus;
  if (type && normalizedType) where.type = normalizedType;
  const take = Math.min(200, Math.max(1, Number(limit) || 100));

  return prisma.academicWarning.findMany({
    where,
    include: {
      student: {
        select: {
          id: true,
          studentId: true,
          currentYear: true,
          user: { select: { id: true, name: true } },
          department: { select: { name: true } },
          program: { select: { name: true } },
        },
      },
      issuedBy: { select: { id: true, name: true, role: true } },
      semester: { select: { id: true, name: true } },
    },
    orderBy: { createdAt: 'desc' },
    take,
  });
}

async function getStudentWarningsByUserId(userId) {
  const student = await prisma.student.findUnique({ where: { userId }, select: { id: true } });
  if (!student) {
    const err = new Error('Student record not found');
    err.statusCode = 404;
    throw err;
  }
  return listWarnings({ studentId: student.id, limit: 200 });
}

async function acknowledgeWarning({ warningId, userId }) {
  const student = await prisma.student.findUnique({ where: { userId }, select: { id: true } });
  if (!student) {
    const err = new Error('Student record not found');
    err.statusCode = 404;
    throw err;
  }
  const existing = await prisma.academicWarning.findUnique({ where: { id: warningId } });
  if (!existing || existing.studentId !== student.id) {
    const err = new Error('Warning not found');
    err.statusCode = 404;
    throw err;
  }
  if (existing.status === 'RESOLVED') return existing;
  if (existing.status === 'ACKNOWLEDGED') return existing;
  return prisma.academicWarning.update({
    where: { id: warningId },
    data: { status: 'ACKNOWLEDGED', acknowledgedAt: new Date() },
  });
}

async function resolveWarning({ warningId, resolvedById, resolutionNotes }) {
  const existing = await prisma.academicWarning.findUnique({
    where: { id: warningId },
    include: { student: { select: { id: true, userId: true } } },
  });
  if (!existing) {
    const err = new Error('Warning not found');
    err.statusCode = 404;
    throw err;
  }
  if (existing.status === 'RESOLVED') return existing;

  const warning = await prisma.academicWarning.update({
    where: { id: warningId },
    data: {
      status: 'RESOLVED',
      resolvedAt: new Date(),
      resolutionNotes: cleanText(resolutionNotes, 1000) || null,
    },
    include: {
      student: { select: { id: true, studentId: true, user: { select: { id: true, name: true } } } },
      issuedBy: { select: { id: true, name: true } },
      semester: { select: { id: true, name: true } },
    },
  });

  await logAction(resolvedById, 'RESOLVE_WARNING', 'AcademicWarning', {
    warningId,
    studentId: existing.studentId,
  });

  await sendNotification(
    existing.student.userId,
    `Warning Resolved: ${existing.title}`,
    'A previously issued warning on your record has been marked as resolved. Contact the registrar if you need details.',
    'SUCCESS',
    { link: '/student/warnings' },
  );

  return warning;
}

module.exports = {
  WARNING_TYPES,
  WARNING_SEVERITIES,
  WARNING_STATUSES,
  issueWarning,
  listWarnings,
  getStudentWarningsByUserId,
  acknowledgeWarning,
  resolveWarning,
};
