/**
 * Withdrawal workflow (temporary and permanent).
 *
 * The student's academic status is never changed when the request is created or
 * reviewed. It changes only in the final approved decision transaction, and no
 * academic, registration, or financial records are deleted.
 */

const prisma = require('./prisma');
const { getBooleanSetting } = require('./settings.service');
const {
  RequestError,
  ACTIVE_REQUEST_STATUSES,
  cleanText,
  normalizeUpper,
  normalizeWithdrawalType,
  normalizeDecision,
  getStudentByUserId,
  assertStaffActor,
  notifyRequestEvent,
  recordAudit,
  isUniqueConstraintError,
} = require('./academicRequest.service');

const WITHDRAWAL_INCLUDE = {
  student: {
    select: {
      id: true,
      studentId: true,
      status: true,
      academicLevel: true,
      currentYear: true,
      currentSemester: true,
      cumulativeGPA: true,
      totalCredits: true,
      user: { select: { id: true, name: true, institutionalEmail: true } },
    },
  },
  department: { select: { id: true, name: true, code: true } },
  program: { select: { id: true, name: true, code: true } },
  departmentReviewedBy: { select: { id: true, name: true, role: true, registrarRole: true } },
  clearanceReviewedBy: { select: { id: true, name: true, role: true, registrarRole: true } },
  finalDecisionBy: { select: { id: true, name: true, role: true } },
};

function parseDate(value, fieldName) {
  if (value === undefined || value === null || value === '') return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new RequestError(`${fieldName} is not a valid date`, 400);
  return date;
}

function studentCanApply(student) {
  return ['ACTIVE', 'PROBATION'].includes(String(student?.status || ''));
}

async function findActiveWithdrawal(studentId, client = prisma) {
  return client.withdrawalRequest.findFirst({
    where: { studentId, status: { in: ACTIVE_REQUEST_STATUSES } },
    select: { id: true, status: true },
  });
}

async function submitWithdrawalRequest({
  userId,
  type,
  reason,
  supportingDocumentUrl,
  effectiveDate,
  expectedReturnDate,
}) {
  const student = await getStudentByUserId(userId);
  if (!studentCanApply(student)) {
    throw new RequestError(
      `Withdrawal is only available to active students. Current status: ${student.status}.`,
      403,
    );
  }

  const normalizedType = normalizeWithdrawalType(type);
  if (!normalizedType) throw new RequestError('Withdrawal type must be TEMPORARY or PERMANENT', 400);
  const cleanReason = cleanText(reason, 2000);
  if (!cleanReason) throw new RequestError('Withdrawal reason is required', 400);

  const cleanDocumentUrl = cleanText(supportingDocumentUrl, 500) || null;
  if (cleanDocumentUrl && !cleanDocumentUrl.startsWith('/uploads/withdrawals/')) {
    throw new RequestError('Supporting document must be an uploaded withdrawal file', 400);
  }

  const effective = parseDate(effectiveDate, 'effectiveDate');
  const expectedReturn = parseDate(expectedReturnDate, 'expectedReturnDate');
  if (effective && expectedReturn && expectedReturn <= effective) {
    throw new RequestError('expectedReturnDate must be after effectiveDate', 400);
  }

  const existing = await findActiveWithdrawal(student.id);
  if (existing) {
    throw new RequestError('You already have an active withdrawal request', 409, {
      requestId: existing.id,
      status: existing.status,
    });
  }

  let request;
  try {
    request = await prisma.withdrawalRequest.create({
      data: {
        studentId: student.id,
        departmentId: student.departmentId,
        programId: student.programId,
        type: normalizedType,
        reason: cleanReason,
        supportingDocumentUrl: cleanDocumentUrl,
        status: 'PENDING',
        activeStudentId: student.id,
        effectiveDate: effective,
        expectedReturnDate: expectedReturn,
      },
      include: WITHDRAWAL_INCLUDE,
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new RequestError('You already have an active withdrawal request', 409);
    }
    throw error;
  }

  await recordAudit(student.userId, 'SUBMIT_WITHDRAWAL', 'WithdrawalRequest', {
    requestId: request.id,
    type: normalizedType,
    departmentId: student.departmentId,
  });
  await notifyRequestEvent({
    studentUserId: student.userId,
    studentTitle: 'Withdrawal Request Submitted',
    studentMessage: `Your ${normalizedType.toLowerCase()} withdrawal request was submitted and is awaiting department review. Your student status is unchanged until final approval.`,
    studentLink: '/student/withdrawals',
    staffTitle: 'New Withdrawal Request',
    staffMessage: `${student.user?.name || student.studentId} submitted a ${normalizedType.toLowerCase()} withdrawal request.`,
    staffLink: '/registrar/withdrawals',
  });

  return request;
}

async function listMyWithdrawalRequests(userId) {
  const student = await getStudentByUserId(userId);
  return prisma.withdrawalRequest.findMany({
    where: { studentId: student.id },
    include: WITHDRAWAL_INCLUDE,
    orderBy: { createdAt: 'desc' },
  });
}

async function getMyWithdrawalRequest(userId, requestId) {
  const student = await getStudentByUserId(userId);
  const request = await prisma.withdrawalRequest.findFirst({
    where: { id: String(requestId), studentId: student.id },
    include: WITHDRAWAL_INCLUDE,
  });
  if (!request) throw new RequestError('Withdrawal request not found', 404);
  return request;
}

async function cancelWithdrawalRequest({ userId, requestId, reason }) {
  const student = await getStudentByUserId(userId);
  const existing = await prisma.withdrawalRequest.findUnique({
    where: { id: String(requestId) },
    select: { id: true, studentId: true, status: true },
  });
  if (!existing || existing.studentId !== student.id) {
    throw new RequestError('Withdrawal request not found', 404);
  }

  const cancellable = ['PENDING', 'UNDER_REVIEW', 'CLEARANCE_PENDING'];
  if (!cancellable.includes(existing.status)) {
    throw new RequestError(`A ${existing.status.toLowerCase()} withdrawal request cannot be cancelled`, 409);
  }

  const note = cleanText(reason, 1000);
  const result = await prisma.withdrawalRequest.updateMany({
    where: { id: existing.id, studentId: student.id, status: { in: cancellable } },
    data: {
      status: 'CANCELLED',
      activeStudentId: null,
      finalDecisionNote: note ? `Cancelled by student: ${note}` : 'Cancelled by student',
    },
  });
  if (result.count === 0) {
    throw new RequestError('The withdrawal request changed while cancelling. Refresh and try again.', 409);
  }

  await recordAudit(student.userId, 'CANCEL_WITHDRAWAL', 'WithdrawalRequest', {
    requestId: existing.id,
    note,
  });
  await notifyRequestEvent({
    studentUserId: student.userId,
    studentTitle: 'Withdrawal Request Cancelled',
    studentMessage: 'Your withdrawal request was cancelled.',
    type: 'WARNING',
    staffTitle: 'Withdrawal Request Cancelled',
    staffMessage: `${student.user?.name || student.studentId} cancelled a withdrawal request.`,
    staffLink: '/registrar/withdrawals',
  });

  return getMyWithdrawalRequest(userId, existing.id);
}

async function listWithdrawalRequests({ status, type, departmentId, studentId, search } = {}) {
  const where = {};
  const normalizedStatus = status ? normalizeUpper(status) : null;
  if (normalizedStatus) where.status = normalizedStatus;
  const normalizedType = type ? normalizeWithdrawalType(type) : null;
  if (normalizedType) where.type = normalizedType;
  if (departmentId) where.departmentId = String(departmentId);
  if (studentId) where.studentId = String(studentId);
  if (search) {
    const query = String(search).trim();
    where.OR = [
      { student: { studentId: { contains: query, mode: 'insensitive' } } },
      { student: { user: { name: { contains: query, mode: 'insensitive' } } } },
    ];
  }

  return prisma.withdrawalRequest.findMany({
    where,
    include: WITHDRAWAL_INCLUDE,
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
}

async function getWithdrawalRequest(requestId) {
  const request = await prisma.withdrawalRequest.findUnique({
    where: { id: String(requestId) },
    include: WITHDRAWAL_INCLUDE,
  });
  if (!request) throw new RequestError('Withdrawal request not found', 404);
  return request;
}

function assertDecision(value) {
  const decision = normalizeDecision(value);
  if (!['APPROVED', 'REJECTED'].includes(decision)) {
    throw new RequestError('Decision must be APPROVED or REJECTED', 400);
  }
  return decision;
}

async function reviewWithdrawalDepartment({ requestId, reviewerId, decision, note }) {
  const actor = await assertStaffActor({ id: reviewerId });
  const normalizedDecision = assertDecision(decision);
  const request = await prisma.withdrawalRequest.findUnique({
    where: { id: String(requestId) },
    include: {
      student: { select: { id: true, userId: true, studentId: true, user: { select: { name: true } } } },
      department: { select: { name: true } },
    },
  });
  if (!request) throw new RequestError('Withdrawal request not found', 404);
  await assertStaffActor(actor, prisma, { studentUserId: request.student.userId });
  if (request.status !== 'PENDING') {
    throw new RequestError(`This withdrawal cannot be reviewed from status ${request.status}`, 409);
  }

  const clearanceRequired = await getBooleanSetting('withdrawal.requireFinancialClearance');
  const cleanNote = cleanText(note, 2000);
  const nextStatus = normalizedDecision === 'APPROVED'
    ? (clearanceRequired ? 'CLEARANCE_PENDING' : 'UNDER_REVIEW')
    : 'REJECTED';

  const result = await prisma.$transaction(async (tx) => {
    const updated = await tx.withdrawalRequest.updateMany({
      where: { id: request.id, status: 'PENDING' },
      data: {
        status: nextStatus,
        activeStudentId: normalizedDecision === 'APPROVED' ? request.studentId : null,
        departmentReviewedById: actor.id,
        departmentReviewedAt: new Date(),
        departmentReviewNote: cleanNote || null,
        clearanceStatus: clearanceRequired ? 'PENDING' : 'NOT_REQUIRED',
      },
    });
    if (updated.count === 0) {
      throw new RequestError('The withdrawal request was already reviewed by another user', 409);
    }
    return tx.withdrawalRequest.findUnique({ where: { id: request.id }, include: WITHDRAWAL_INCLUDE });
  });

  await recordAudit(actor.id, `WITHDRAWAL_DEPARTMENT_${normalizedDecision}`, 'WithdrawalRequest', {
    requestId: request.id,
    studentId: request.studentId,
    type: request.type,
  });
  await notifyRequestEvent({
    studentUserId: request.student.userId,
    studentTitle: `Withdrawal ${normalizedDecision === 'APPROVED' ? 'Advanced' : 'Rejected'} by Department`,
    studentMessage: normalizedDecision === 'APPROVED'
      ? (clearanceRequired
        ? 'Your department approved the withdrawal request. It now requires financial clearance before the final decision.'
        : 'Your department approved the withdrawal request. It is awaiting the final registrar decision.')
      : `Your withdrawal request was rejected.${cleanNote ? ` Note: ${cleanNote}` : ''}`,
    type: normalizedDecision === 'APPROVED' ? 'INFO' : 'WARNING',
    staffTitle: 'Withdrawal Department Review Recorded',
    staffMessage: `Department review recorded for ${request.student.studentId}: ${normalizedDecision}.`,
    staffLink: '/registrar/withdrawals',
  });

  return result;
}

async function reviewWithdrawalClearance({ requestId, reviewerId, status, note }) {
  const actor = await assertStaffActor({ id: reviewerId });
  const normalizedStatus = normalizeUpper(status);
  if (!['VERIFIED', 'REJECTED', 'NOT_REQUIRED'].includes(normalizedStatus)) {
    throw new RequestError('Clearance status must be VERIFIED, REJECTED, or NOT_REQUIRED', 400);
  }

  const request = await prisma.withdrawalRequest.findUnique({
    where: { id: String(requestId) },
    include: { student: { select: { id: true, userId: true, studentId: true } } },
  });
  if (!request) throw new RequestError('Withdrawal request not found', 404);
  await assertStaffActor(actor, prisma, { studentUserId: request.student.userId });
  if (!['CLEARANCE_PENDING', 'UNDER_REVIEW'].includes(request.status)) {
    throw new RequestError(`Financial clearance cannot be recorded from status ${request.status}`, 409);
  }
  if (!request.departmentReviewedAt) {
    throw new RequestError('The department must review the withdrawal before financial clearance', 409);
  }

  const cleanNote = cleanText(note, 2000);
  const nextStatus = ['VERIFIED', 'NOT_REQUIRED'].includes(normalizedStatus) ? 'UNDER_REVIEW' : request.status;
  const result = await prisma.$transaction(async (tx) => {
    const updated = await tx.withdrawalRequest.updateMany({
      where: { id: request.id, status: { in: ['CLEARANCE_PENDING', 'UNDER_REVIEW'] }, departmentReviewedAt: { not: null } },
      data: {
        status: nextStatus,
        clearanceStatus: normalizedStatus,
        clearanceReviewedById: actor.id,
        clearanceReviewedAt: new Date(),
        clearanceNote: cleanNote || null,
      },
    });
    if (updated.count === 0) {
      throw new RequestError('The withdrawal request changed while recording clearance', 409);
    }
    return tx.withdrawalRequest.findUnique({ where: { id: request.id }, include: WITHDRAWAL_INCLUDE });
  });

  await recordAudit(actor.id, 'WITHDRAWAL_FINANCIAL_CLEARANCE', 'WithdrawalRequest', {
    requestId: request.id,
    studentId: request.studentId,
    clearanceStatus: normalizedStatus,
  });
  await notifyRequestEvent({
    studentUserId: request.student.userId,
    studentTitle: 'Withdrawal Financial Clearance Updated',
    studentMessage: normalizedStatus === 'REJECTED'
      ? `Financial clearance for your withdrawal was rejected.${cleanNote ? ` Note: ${cleanNote}` : ''}`
      : 'Financial clearance for your withdrawal request was recorded.',
    type: normalizedStatus === 'REJECTED' ? 'WARNING' : 'INFO',
    staffTitle: 'Withdrawal Clearance Recorded',
    staffMessage: `Financial clearance for ${request.student.studentId}: ${normalizedStatus}.`,
    staffLink: '/registrar/withdrawals',
  });

  return result;
}

async function decideWithdrawal({ requestId, reviewerId, decision, note }) {
  const actor = await assertStaffActor({ id: reviewerId });
  const normalizedDecision = assertDecision(decision);
  const request = await prisma.withdrawalRequest.findUnique({
    where: { id: String(requestId) },
    include: {
      student: { select: { id: true, userId: true, studentId: true, status: true, user: { select: { name: true } } } },
      department: { select: { name: true } },
      program: { select: { name: true } },
    },
  });
  if (!request) throw new RequestError('Withdrawal request not found', 404);
  await assertStaffActor(actor, prisma, { studentUserId: request.student.userId });

  if (!['UNDER_REVIEW', 'CLEARANCE_PENDING'].includes(request.status)) {
    throw new RequestError(`A final decision cannot be recorded from status ${request.status}`, 409);
  }
  if (!request.departmentReviewedAt) {
    throw new RequestError('The department must review the withdrawal before the final decision', 409);
  }

  const clearanceRequired = await getBooleanSetting('withdrawal.requireFinancialClearance');
  if (normalizedDecision === 'APPROVED' && clearanceRequired
    && !['VERIFIED', 'NOT_REQUIRED'].includes(request.clearanceStatus)) {
    throw new RequestError('Financial clearance must be verified before approving the withdrawal', 409);
  }
  if (!['ACTIVE', 'PROBATION'].includes(request.student.status)) {
    throw new RequestError('The student is no longer in a withdrawable status', 409);
  }

  const cleanNote = cleanText(note, 2000);
  const allowedStatuses = ['UNDER_REVIEW', 'CLEARANCE_PENDING'];
  const result = await prisma.$transaction(async (tx) => {
    const updated = await tx.withdrawalRequest.updateMany({
      where: { id: request.id, status: { in: allowedStatuses } },
      data: {
        status: normalizedDecision === 'APPROVED' ? 'COMPLETED' : 'REJECTED',
        activeStudentId: null,
        finalDecisionById: actor.id,
        finalDecisionAt: new Date(),
        finalDecisionNote: cleanNote || null,
        completedAt: normalizedDecision === 'APPROVED' ? new Date() : null,
        clearanceStatus: clearanceRequired ? request.clearanceStatus : 'NOT_REQUIRED',
      },
    });
    if (updated.count === 0) {
      throw new RequestError('The withdrawal request was already decided by another user', 409);
    }

    if (normalizedDecision === 'APPROVED') {
      const studentUpdate = await tx.student.updateMany({
        where: { id: request.studentId, status: { in: ['ACTIVE', 'PROBATION'] } },
        data: {
          status: request.type === 'TEMPORARY' ? 'ON_LEAVE' : 'WITHDRAWN',
          withdrawnAt: new Date(),
        },
      });
      if (studentUpdate.count === 0) {
        throw new RequestError('The student is no longer in a withdrawable status', 409);
      }
    }
    return tx.withdrawalRequest.findUnique({ where: { id: request.id }, include: WITHDRAWAL_INCLUDE });
  });

  await recordAudit(actor.id, `WITHDRAWAL_FINAL_${normalizedDecision}`, 'WithdrawalRequest', {
    requestId: request.id,
    studentId: request.studentId,
    type: request.type,
    clearanceStatus: request.clearanceStatus,
  });
  await notifyRequestEvent({
    studentUserId: request.student.userId,
    studentTitle: `Withdrawal ${normalizedDecision === 'APPROVED' ? 'Approved' : 'Rejected'}`,
    studentMessage: normalizedDecision === 'APPROVED'
      ? (request.type === 'TEMPORARY'
        ? `Your temporary withdrawal was approved. Your student status is now ON_LEAVE. All academic records were preserved.`
        : `Your permanent withdrawal was approved. Your student status is now WITHDRAWN. All academic records were preserved.`)
      : `Your withdrawal request was rejected.${cleanNote ? ` Note: ${cleanNote}` : ''}`,
    type: normalizedDecision === 'APPROVED' ? 'SUCCESS' : 'WARNING',
    staffTitle: 'Withdrawal Final Decision Recorded',
    staffMessage: `Final withdrawal decision for ${request.student.studentId}: ${normalizedDecision}.`,
    staffLink: '/registrar/withdrawals',
  });

  return result;
}

module.exports = {
  submitWithdrawalRequest,
  listMyWithdrawalRequests,
  getMyWithdrawalRequest,
  cancelWithdrawalRequest,
  listWithdrawalRequests,
  getWithdrawalRequest,
  reviewWithdrawalDepartment,
  reviewWithdrawalClearance,
  decideWithdrawal,
};
