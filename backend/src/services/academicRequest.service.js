/**
 * Shared primitives for departmental transfer, withdrawal, and readmission
 * workflows. These helpers keep authorization, department/program validation,
 * capacity checks, financial holds, notifications, and audit logging consistent
 * across the three request types.
 */

const prisma = require('./prisma');
const logAction = require('../utils/audit');
const { sendNotification } = require('./notification.service');
const { getBooleanSetting, getNumberSetting } = require('./settings.service');
const { canStudentAttemptRegistration } = require('../utils/registrationWindow');
const { letterToPoints } = require('../utils/gpa');

class RequestError extends Error {
  constructor(message, statusCode = 400, details = null) {
    super(message);
    this.name = 'AcademicRequestError';
    this.statusCode = statusCode;
    this.status = statusCode;
    this.details = details;
  }
}

const ACTIVE_REQUEST_STATUSES = ['PENDING', 'UNDER_REVIEW', 'CLEARANCE_PENDING', 'APPROVED'];
const STAFF_ROLES = ['ADMIN', 'REGISTRAR'];
const PAID_STATUSES = ['PAID', 'SUCCESS', 'SUCCESSFUL'];

function cleanText(value, max = 2000) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, max);
}

function normalizeUpper(value) {
  return String(value || '').trim().toUpperCase();
}

function normalizeSemester(value) {
  const semester = normalizeUpper(value);
  return ['FALL', 'SPRING', 'SUMMER'].includes(semester) ? semester : null;
}

function normalizeWithdrawalType(value) {
  const type = normalizeUpper(value);
  return ['TEMPORARY', 'PERMANENT'].includes(type) ? type : null;
}

function normalizeDecision(value) {
  return normalizeUpper(value);
}

async function getStudentByUserId(userId, client = prisma) {
  if (!userId) throw new RequestError('Authentication required', 401);
  const student = await client.student.findUnique({
    where: { userId },
    include: {
      user: { select: { id: true, name: true, institutionalEmail: true } },
      department: { select: { id: true, name: true, code: true } },
      program: { select: { id: true, name: true, code: true } },
    },
  });
  if (!student) throw new RequestError('Student record not found', 404);
  return student;
}

/**
 * Defense-in-depth check for service calls. Route middleware additionally
 * enforces the configurable registrar permission matrix.
 */
async function assertStaffActor(actor, client = prisma, options = {}) {
  if (!actor?.id) throw new RequestError('Authentication required', 401);
  let resolved = actor;
  if (!resolved.role) {
    resolved = await client.user.findUnique({
      where: { id: actor.id },
      select: { id: true, role: true, registrarRole: true },
    });
    if (!resolved) throw new RequestError('User not found', 401);
  }
  if (!STAFF_ROLES.includes(resolved.role)) {
    throw new RequestError('Only authorized registrar or admin staff may perform this action', 403);
  }
  if (options.studentUserId && resolved.id === options.studentUserId) {
    throw new RequestError('Applicants cannot approve or review their own request', 403);
  }
  return resolved;
}

async function getActiveSemester(client = prisma) {
  return client.academicSemester.findFirst({
    where: { isActive: true },
    select: {
      id: true,
      name: true,
      type: true,
      year: true,
      registrationStart: true,
      registrationEnd: true,
    },
  });
}

function academicYearForSemester(semester) {
  if (!semester) return String(new Date().getFullYear());
  return String(semester.year ?? new Date().getFullYear());
}

async function resolveDestination({ departmentId, programId, client = prisma }) {
  if (!departmentId) throw new RequestError('Destination department is required', 400);
  if (!programId) throw new RequestError('Destination program is required', 400);

  const [department, program] = await Promise.all([
    client.department.findUnique({ where: { id: String(departmentId) } }),
    client.program.findUnique({ where: { id: String(programId) } }),
  ]);

  if (!department || department.isDeleted) {
    throw new RequestError('Invalid destination department', 400);
  }
  if (!program || program.isDeleted) {
    throw new RequestError('Invalid destination program', 400);
  }
  if (program.departmentId !== department.id) {
    throw new RequestError('Destination program does not belong to the destination department', 400);
  }
  return { department, program };
}

/**
 * capacity === null/0 means unlimited. Active students are counted because
 * withdrawn/graduated records should not consume transfer seats.
 */
async function checkDepartmentCapacity(departmentId, client = prisma, excludeStudentId = null) {
  const department = await client.department.findUnique({
    where: { id: departmentId },
    select: { id: true, name: true, capacity: true },
  });
  if (!department) throw new RequestError('Destination department not found', 404);
  const capacity = Number(department.capacity);
  if (!Number.isFinite(capacity) || capacity <= 0) {
    return { ok: true, count: null, capacity: null, department };
  }

  const where = {
    departmentId,
    status: { in: ['ACTIVE', 'PROBATION'] },
    ...(excludeStudentId ? { id: { not: excludeStudentId } } : {}),
  };
  const count = await client.student.count({ where });
  return {
    ok: count < capacity,
    count,
    capacity,
    department,
    reason: count >= capacity
      ? `${department.name} has reached its transfer capacity (${count}/${capacity}).`
      : null,
  };
}

async function getOutstandingBalance(studentId, client = prisma) {
  const invoices = await client.invoice.findMany({
    where: {
      studentId,
      dueAmount: { gt: 0 },
      status: { notIn: PAID_STATUSES },
    },
    select: {
      id: true,
      invoiceNumber: true,
      dueAmount: true,
      status: true,
      semesterId: true,
    },
    orderBy: { generatedAt: 'asc' },
  });
  const total = invoices.reduce((sum, invoice) => sum + Number(invoice.dueAmount || 0), 0);
  return { total, invoices };
}

async function requireFinancialClearance(key, client = prisma) {
  return getBooleanSetting(key, client);
}

/**
 * Re-evaluate whether the student may register after a transfer, withdrawal,
 * or readmission. This mirrors the registration gate (lifecycle + standing)
 * and adds the configurable finance hold, returning a serializable snapshot
 * that can be stored on the request/history record.
 */
async function getRegistrationEligibility(student, client = prisma) {
  if (!student?.id) {
    return {
      eligible: false,
      checkedAt: new Date().toISOString(),
      reasons: ['Student record not found'],
    };
  }

  const lifecycle = canStudentAttemptRegistration(student);
  const [financeRequired, graceAmount, outstanding] = await Promise.all([
    getBooleanSetting('registration.requireFinancialClearance', client),
    getNumberSetting('registration.financialClearanceGraceAmount', client),
    getOutstandingBalance(student.id, client),
  ]);

  const reasons = [];
  if (!lifecycle.ok && lifecycle.reason) reasons.push(lifecycle.reason);
  const financeBlocked = financeRequired && outstanding.total > graceAmount;
  if (financeBlocked) {
    reasons.push(`Outstanding balance of ETB ${outstanding.total.toFixed(2)} requires financial clearance.`);
  }

  return {
    eligible: reasons.length === 0,
    checkedAt: new Date().toISOString(),
    studentStatus: student.status || null,
    academicLevel: student.academicLevel || null,
    registrationStatus: student.registrationStatus || null,
    financeRequired,
    graceAmount,
    outstandingBalance: outstanding.total,
    outstandingInvoices: outstanding.invoices.map((invoice) => ({
      id: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      dueAmount: Number(invoice.dueAmount) || 0,
      status: invoice.status,
    })),
    reasons,
  };
}

function isPassingGradeRecord(record, minPoints, minScore) {
  const points = letterToPoints(record.letterGrade);
  if (points !== null && points !== undefined) return points >= minPoints;
  if (record.grade !== null && record.grade !== undefined) {
    return Number(record.grade) >= minScore;
  }
  return false;
}

/**
 * Return the unique courses the student has actually passed (section-based and
 * legacy enrollments). Used to validate course equivalencies and suggest
 * transferable credits without trusting client-provided course IDs.
 */
async function getPassedCourses(studentId, client = prisma) {
  const equivalencyQuery = typeof client.courseEquivalency?.findMany === 'function'
    ? client.courseEquivalency.findMany({
        where: {
          status: 'APPROVED',
          transferRequest: { studentId, status: 'COMPLETED' },
        },
        include: {
          targetCourse: {
            select: { id: true, code: true, title: true, credits: true, departmentId: true },
          },
        },
      })
    : Promise.resolve([]);

  const [minPoints, minScore, sectionRows, enrollmentRows, equivalencyRows] = await Promise.all([
    getNumberSetting('academic.passingGradePoints', client),
    getNumberSetting('academic.passingScore', client),
    client.sectionEnrollment.findMany({
      where: { studentId, status: 'COMPLETED' },
      include: {
        section: {
          include: {
            course: {
              select: {
                id: true,
                code: true,
                title: true,
                credits: true,
                departmentId: true,
              },
            },
          },
        },
      },
    }),
    client.enrollment.findMany({
      where: { studentId, status: 'COMPLETED' },
      include: {
        course: {
          select: {
            id: true,
            code: true,
            title: true,
            credits: true,
            departmentId: true,
          },
        },
      },
    }),
    equivalencyQuery,
  ]);

  const courses = new Map();
  for (const row of sectionRows) {
    const course = row.section?.course;
    if (!course || !isPassingGradeRecord(row, minPoints, minScore)) continue;
    courses.set(course.id, { ...course, completedAt: row.completedAt || null });
  }
  for (const row of enrollmentRows) {
    const course = row.course;
    if (!course || !isPassingGradeRecord(row, minPoints, minScore)) continue;
    if (!courses.has(course.id)) {
      courses.set(course.id, { ...course, completedAt: row.completedAt || null });
    }
  }
  for (const row of equivalencyRows) {
    const course = row.targetCourse;
    if (!course || courses.has(course.id)) continue;
    courses.set(course.id, {
      ...course,
      credits: Number(row.creditsAwarded ?? course.credits) || 0,
      completedAt: null,
      transferred: true,
    });
  }
  return [...courses.values()];
}

async function getRequestReviewers(client = prisma) {
  return client.user.findMany({
    where: { role: { in: STAFF_ROLES } },
    select: { id: true, role: true, registrarRole: true },
  });
}

/**
 * Notify the owning student and all registrar/admin reviewers. Notification
 * delivery is best-effort so it can never roll back a committed decision.
 */
async function notifyRequestEvent({
  studentUserId,
  studentTitle,
  studentMessage,
  studentLink,
  staffTitle,
  staffMessage,
  staffLink,
  type = 'INFO',
  client = prisma,
}) {
  const tasks = [];
  if (studentUserId) {
    tasks.push(sendNotification(
      studentUserId,
      studentTitle,
      studentMessage,
      type,
      { link: studentLink },
    ));
  }
  if (staffTitle && staffMessage) {
    const reviewers = await getRequestReviewers(client);
    for (const reviewer of reviewers) {
      if (reviewer.id === studentUserId) continue;
      tasks.push(sendNotification(
        reviewer.id,
        staffTitle,
        staffMessage,
        type,
        { link: staffLink },
      ));
    }
  }
  await Promise.allSettled(tasks);
}

async function recordAudit(actorId, action, resource, details = {}) {
  try {
    await logAction(actorId, action, resource, details);
  } catch {
    // Existing audit utility is best-effort. Never fail the workflow.
  }
}

function isUniqueConstraintError(error) {
  return error?.code === 'P2002';
}

module.exports = {
  RequestError,
  ACTIVE_REQUEST_STATUSES,
  STAFF_ROLES,
  PAID_STATUSES,
  cleanText,
  normalizeUpper,
  normalizeSemester,
  normalizeWithdrawalType,
  normalizeDecision,
  getStudentByUserId,
  assertStaffActor,
  getActiveSemester,
  academicYearForSemester,
  resolveDestination,
  checkDepartmentCapacity,
  getOutstandingBalance,
  requireFinancialClearance,
  getRegistrationEligibility,
  getPassedCourses,
  getRequestReviewers,
  notifyRequestEvent,
  recordAudit,
  isUniqueConstraintError,
};
