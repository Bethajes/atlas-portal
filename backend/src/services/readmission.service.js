/**
 * Readmission workflow.
 *
 * A withdrawn/on-leave/dropped student applies, staff verify the previous
 * academic and financial record, the department reviews, finance clearance is
 * recorded when required, and the registrar reactivates the student. The whole
 * reactivation is transactional and never deletes historical grades, payments,
 * registrations, or invoices.
 */

const prisma = require('./prisma');
const { getStudentDeficiencyReport } = require('./deficiency.service');
const { getBooleanSetting } = require('./settings.service');
const {
  RequestError,
  ACTIVE_REQUEST_STATUSES,
  cleanText,
  normalizeUpper,
  normalizeSemester,
  normalizeDecision,
  getStudentByUserId,
  assertStaffActor,
  getActiveSemester,
  academicYearForSemester,
  resolveDestination,
  getOutstandingBalance,
  getRegistrationEligibility,
  notifyRequestEvent,
  recordAudit,
  isUniqueConstraintError,
} = require('./academicRequest.service');

const READMISSION_INCLUDE = {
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
      withdrawnAt: true,
      readmittedAt: true,
      user: { select: { id: true, name: true, institutionalEmail: true } },
    },
  },
  targetDepartment: { select: { id: true, name: true, code: true } },
  targetProgram: { select: { id: true, name: true, code: true, totalCredits: true } },
  recordsVerifiedBy: { select: { id: true, name: true, role: true } },
  departmentReviewedBy: { select: { id: true, name: true, role: true, registrarRole: true } },
  clearanceReviewedBy: { select: { id: true, name: true, role: true, registrarRole: true } },
  finalDecisionBy: { select: { id: true, name: true, role: true } },
};

const READMISSION_ELIGIBLE_STATUSES = ['WITHDRAWN', 'ON_LEAVE', 'DROPPED'];

function studentCanApply(student) {
  return READMISSION_ELIGIBLE_STATUSES.includes(String(student?.status || ''));
}

async function findActiveReadmission(studentId, client = prisma) {
  return client.readmissionRequest.findFirst({
    where: { studentId, status: { in: ACTIVE_REQUEST_STATUSES } },
    select: { id: true, status: true },
  });
}

async function submitReadmissionRequest({
  userId,
  targetDepartmentId,
  targetProgramId,
  reason,
  academicYear,
  semester,
}) {
  const student = await getStudentByUserId(userId);
  if (!studentCanApply(student)) {
    throw new RequestError(
      `Readmission is only available to withdrawn, on-leave, or dropped students. Current status: ${student.status}.`,
      403,
    );
  }

  const normalizedSemesterInput = semester ? normalizeSemester(semester) : null;
  if (semester && !normalizedSemesterInput) {
    throw new RequestError('Semester must be FALL, SPRING, or SUMMER', 400);
  }

  const [destination, activeSemester] = await Promise.all([
    resolveDestination({
      departmentId: targetDepartmentId || student.departmentId,
      programId: targetProgramId || student.programId,
    }),
    getActiveSemester(),
  ]);

  const cleanReason = cleanText(reason, 2000);
  if (!cleanReason) throw new RequestError('Readmission reason is required', 400);

  const existing = await findActiveReadmission(student.id);
  if (existing) {
    throw new RequestError('You already have an active readmission request', 409, {
      requestId: existing.id,
      status: existing.status,
    });
  }

  let request;
  try {
    request = await prisma.readmissionRequest.create({
      data: {
        studentId: student.id,
        previousStatus: student.status,
        targetDepartmentId: destination.department.id,
        targetProgramId: destination.program.id,
        reason: cleanReason,
        status: 'PENDING',
        activeStudentId: student.id,
        academicYear: cleanText(academicYear, 20) || academicYearForSemester(activeSemester),
        semester: normalizedSemesterInput || activeSemester?.type || student.currentSemester,
      },
      include: READMISSION_INCLUDE,
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new RequestError('You already have an active readmission request', 409);
    }
    throw error;
  }

  await recordAudit(student.userId, 'SUBMIT_READMISSION', 'ReadmissionRequest', {
    requestId: request.id,
    previousStatus: student.status,
    targetDepartmentId: destination.department.id,
    targetProgramId: destination.program.id,
  });
  await notifyRequestEvent({
    studentUserId: student.userId,
    studentTitle: 'Readmission Application Submitted',
    studentMessage: `Your readmission application for ${destination.program.name} was submitted. Staff will verify your previous record before review.`,
    studentLink: '/student/readmission',
    staffTitle: 'New Readmission Application',
    staffMessage: `${student.user?.name || student.studentId} applied for readmission to ${destination.department.name} / ${destination.program.name}.`,
    staffLink: '/registrar/readmissions',
  });

  return request;
}

async function listMyReadmissionRequests(userId) {
  const student = await getStudentByUserId(userId);
  return prisma.readmissionRequest.findMany({
    where: { studentId: student.id },
    include: READMISSION_INCLUDE,
    orderBy: { createdAt: 'desc' },
  });
}

async function getMyReadmissionRequest(userId, requestId) {
  const student = await getStudentByUserId(userId);
  const request = await prisma.readmissionRequest.findFirst({
    where: { id: String(requestId), studentId: student.id },
    include: READMISSION_INCLUDE,
  });
  if (!request) throw new RequestError('Readmission request not found', 404);
  return request;
}

async function cancelReadmissionRequest({ userId, requestId, reason }) {
  const student = await getStudentByUserId(userId);
  const existing = await prisma.readmissionRequest.findUnique({
    where: { id: String(requestId) },
    select: { id: true, studentId: true, status: true },
  });
  if (!existing || existing.studentId !== student.id) {
    throw new RequestError('Readmission request not found', 404);
  }

  const cancellable = ['PENDING', 'UNDER_REVIEW', 'CLEARANCE_PENDING'];
  if (!cancellable.includes(existing.status)) {
    throw new RequestError(`A ${existing.status.toLowerCase()} readmission request cannot be cancelled`, 409);
  }

  const note = cleanText(reason, 1000);
  const result = await prisma.readmissionRequest.updateMany({
    where: { id: existing.id, studentId: student.id, status: { in: cancellable } },
    data: {
      status: 'CANCELLED',
      activeStudentId: null,
      finalDecisionNote: note ? `Cancelled by student: ${note}` : 'Cancelled by student',
    },
  });
  if (result.count === 0) {
    throw new RequestError('The readmission request changed while cancelling. Refresh and try again.', 409);
  }

  await recordAudit(student.userId, 'CANCEL_READMISSION', 'ReadmissionRequest', {
    requestId: existing.id,
    note,
  });
  await notifyRequestEvent({
    studentUserId: student.userId,
    studentTitle: 'Readmission Application Cancelled',
    studentMessage: 'Your readmission application was cancelled.',
    type: 'WARNING',
    staffTitle: 'Readmission Application Cancelled',
    staffMessage: `${student.user?.name || student.studentId} cancelled a readmission application.`,
    staffLink: '/registrar/readmissions',
  });

  return getMyReadmissionRequest(userId, existing.id);
}

async function listReadmissionRequests({ status, studentId, departmentId, search } = {}) {
  const where = {};
  const normalizedStatus = status ? normalizeUpper(status) : null;
  if (normalizedStatus) where.status = normalizedStatus;
  if (studentId) where.studentId = String(studentId);
  if (departmentId) where.targetDepartmentId = String(departmentId);
  if (search) {
    const query = String(search).trim();
    where.OR = [
      { student: { studentId: { contains: query, mode: 'insensitive' } } },
      { student: { user: { name: { contains: query, mode: 'insensitive' } } } },
    ];
  }

  return prisma.readmissionRequest.findMany({
    where,
    include: READMISSION_INCLUDE,
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
}

async function getReadmissionRequest(requestId) {
  const request = await prisma.readmissionRequest.findUnique({
    where: { id: String(requestId) },
    include: READMISSION_INCLUDE,
  });
  if (!request) throw new RequestError('Readmission request not found', 404);
  return request;
}

async function verifyReadmissionRecords({ requestId, reviewerId, note }) {
  const actor = await assertStaffActor({ id: reviewerId });
  const request = await prisma.readmissionRequest.findUnique({
    where: { id: String(requestId) },
    include: { student: { select: { id: true, userId: true, studentId: true } } },
  });
  if (!request) throw new RequestError('Readmission request not found', 404);
  await assertStaffActor(actor, prisma, { studentUserId: request.student.userId });
  if (request.status !== 'PENDING') {
    throw new RequestError(`Previous records cannot be verified from status ${request.status}`, 409);
  }

  const student = await prisma.student.findUnique({
    where: { id: request.studentId },
    include: {
      user: { select: { name: true, institutionalEmail: true } },
      department: { select: { id: true, name: true, code: true } },
      program: { select: { id: true, name: true, code: true, totalCredits: true } },
    },
  });
  if (!student) throw new RequestError('Student record not found', 404);

  const [
    sectionEnrollments,
    legacyEnrollments,
    grades,
    semesterRegistrations,
    payments,
    studentPayments,
    invoices,
    outstanding,
  ] = await Promise.all([
    prisma.sectionEnrollment.count({ where: { studentId: request.studentId } }),
    prisma.enrollment.count({ where: { studentId: request.studentId } }),
    student.userId ? prisma.grade.count({ where: { studentId: student.userId } }) : Promise.resolve(0),
    prisma.semesterRegistration.count({ where: { studentId: request.studentId } }),
    prisma.payment.count({ where: { studentId: request.studentId } }),
    prisma.studentPayment.count({ where: { studentId: request.studentId } }),
    prisma.invoice.count({ where: { studentId: request.studentId } }),
    getOutstandingBalance(request.studentId),
  ]);
  // Capture outstanding deficiencies before reactivation so the department and
  // registrar can see what the student must complete after returning.
  const deficiencyReport = await getStudentDeficiencyReport(request.studentId);
  const deficiencySnapshot = {
    capturedAt: new Date().toISOString(),
    summary: deficiencyReport.summary,
    deficiencies: deficiencyReport.deficiencies,
  };

  const recordSnapshot = {
    capturedAt: new Date().toISOString(),
    previousStatus: student.status,
    studentNumber: student.studentId,
    studentName: student.user?.name || null,
    institutionalEmail: student.user?.institutionalEmail || null,
    department: student.department || null,
    program: student.program || null,
    enrollmentYear: student.enrollmentYear,
    currentYear: student.currentYear,
    currentSemester: student.currentSemester,
    cumulativeGPA: student.cumulativeGPA,
    totalCredits: student.totalCredits,
    withdrawnAt: student.withdrawnAt ? student.withdrawnAt.toISOString() : null,
    academicHistory: {
      sectionEnrollments,
      legacyEnrollments,
      grades,
      semesterRegistrations,
    },
    financialHistory: {
      payments,
      studentPayments,
      invoices,
      outstandingBalance: outstanding.total,
      outstandingInvoices: outstanding.invoices.map((invoice) => ({
        id: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        dueAmount: Number(invoice.dueAmount) || 0,
        status: invoice.status,
      })),
    },
    outstandingDeficiencies: deficiencySnapshot,
  };

  const cleanNote = cleanText(note, 2000);
  const result = await prisma.$transaction(async (tx) => {
    const updated = await tx.readmissionRequest.updateMany({
      where: { id: request.id, status: 'PENDING' },
      data: {
        status: 'UNDER_REVIEW',
        recordsVerifiedById: actor.id,
        recordsVerifiedAt: new Date(),
        recordSnapshot,
        deficiencySnapshot,
        departmentReviewNote: cleanNote || null,
      },
    });
    if (updated.count === 0) {
      throw new RequestError('The readmission request was already verified by another user', 409);
    }
    return tx.readmissionRequest.findUnique({ where: { id: request.id }, include: READMISSION_INCLUDE });
  });

  await recordAudit(actor.id, 'VERIFY_READMISSION_RECORDS', 'ReadmissionRequest', {
    requestId: request.id,
    studentId: request.studentId,
    snapshot: {
      sectionEnrollments,
      legacyEnrollments,
      grades,
      semesterRegistrations,
      payments,
      invoices,
      outstandingBalance: outstanding.total,
    },
  });
  await notifyRequestEvent({
    studentUserId: request.student.userId,
    studentTitle: 'Readmission Records Verified',
    studentMessage: 'Your previous academic and financial records were verified. Your application is now under departmental review.',
    staffTitle: 'Readmission Records Verified',
    staffMessage: `Previous records verified for ${request.student.studentId}.`,
    staffLink: '/registrar/readmissions',
  });

  return result;
}

function assertDecision(value) {
  const decision = normalizeDecision(value);
  if (!['APPROVED', 'REJECTED'].includes(decision)) {
    throw new RequestError('Decision must be APPROVED or REJECTED', 400);
  }
  return decision;
}

async function reviewReadmissionDepartment({ requestId, reviewerId, decision, note }) {
  const actor = await assertStaffActor({ id: reviewerId });
  const normalizedDecision = assertDecision(decision);
  const request = await prisma.readmissionRequest.findUnique({
    where: { id: String(requestId) },
    include: {
      student: { select: { id: true, userId: true, studentId: true, user: { select: { name: true } } } },
      targetDepartment: { select: { name: true } },
      targetProgram: { select: { name: true } },
    },
  });
  if (!request) throw new RequestError('Readmission request not found', 404);
  await assertStaffActor(actor, prisma, { studentUserId: request.student.userId });

  if (request.status !== 'UNDER_REVIEW') {
    throw new RequestError(`This readmission cannot be reviewed from status ${request.status}`, 409);
  }
  if (!request.recordsVerifiedAt) {
    throw new RequestError('Previous records must be verified before department review', 409);
  }
  if (request.departmentReviewedAt) {
    throw new RequestError('The department has already reviewed this readmission request', 409);
  }

  const clearanceRequired = await getBooleanSetting('readmission.requireFinancialClearance');
  const cleanNote = cleanText(note, 2000);
  const nextStatus = normalizedDecision === 'APPROVED'
    ? (clearanceRequired ? 'CLEARANCE_PENDING' : 'UNDER_REVIEW')
    : 'REJECTED';

  const result = await prisma.$transaction(async (tx) => {
    const updated = await tx.readmissionRequest.updateMany({
      where: { id: request.id, status: 'UNDER_REVIEW', departmentReviewedAt: null },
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
      throw new RequestError('The readmission request was already reviewed by another user', 409);
    }
    return tx.readmissionRequest.findUnique({ where: { id: request.id }, include: READMISSION_INCLUDE });
  });

  await recordAudit(actor.id, `READMISSION_DEPARTMENT_${normalizedDecision}`, 'ReadmissionRequest', {
    requestId: request.id,
    studentId: request.studentId,
  });
  await notifyRequestEvent({
    studentUserId: request.student.userId,
    studentTitle: `Readmission ${normalizedDecision === 'APPROVED' ? 'Advanced' : 'Rejected'} by Department`,
    studentMessage: normalizedDecision === 'APPROVED'
      ? (clearanceRequired
        ? `${request.targetDepartment.name} approved your readmission. Financial clearance is now required before reactivation.`
        : `${request.targetDepartment.name} approved your readmission. It is awaiting the final registrar decision.`)
      : `Your readmission application was rejected by ${request.targetDepartment.name}.${cleanNote ? ` Note: ${cleanNote}` : ''}`,
    type: normalizedDecision === 'APPROVED' ? 'INFO' : 'WARNING',
    staffTitle: 'Readmission Department Review Recorded',
    staffMessage: `Department review recorded for ${request.student.studentId}: ${normalizedDecision}.`,
    staffLink: '/registrar/readmissions',
  });

  return result;
}

async function reviewReadmissionClearance({ requestId, reviewerId, status, note }) {
  const actor = await assertStaffActor({ id: reviewerId });
  const normalizedStatus = normalizeUpper(status);
  if (!['VERIFIED', 'REJECTED', 'NOT_REQUIRED'].includes(normalizedStatus)) {
    throw new RequestError('Clearance status must be VERIFIED, REJECTED, or NOT_REQUIRED', 400);
  }

  const request = await prisma.readmissionRequest.findUnique({
    where: { id: String(requestId) },
    include: { student: { select: { id: true, userId: true, studentId: true } } },
  });
  if (!request) throw new RequestError('Readmission request not found', 404);
  await assertStaffActor(actor, prisma, { studentUserId: request.student.userId });
  if (!['CLEARANCE_PENDING', 'UNDER_REVIEW'].includes(request.status)) {
    throw new RequestError(`Financial clearance cannot be recorded from status ${request.status}`, 409);
  }
  if (!request.departmentReviewedAt) {
    throw new RequestError('The department must review the readmission before financial clearance', 409);
  }

  const cleanNote = cleanText(note, 2000);
  const nextStatus = ['VERIFIED', 'NOT_REQUIRED'].includes(normalizedStatus) ? 'UNDER_REVIEW' : request.status;
  const result = await prisma.$transaction(async (tx) => {
    const updated = await tx.readmissionRequest.updateMany({
      where: {
        id: request.id,
        status: { in: ['CLEARANCE_PENDING', 'UNDER_REVIEW'] },
        departmentReviewedAt: { not: null },
      },
      data: {
        status: nextStatus,
        clearanceStatus: normalizedStatus,
        clearanceReviewedById: actor.id,
        clearanceReviewedAt: new Date(),
        clearanceNote: cleanNote || null,
      },
    });
    if (updated.count === 0) {
      throw new RequestError('The readmission request changed while recording clearance', 409);
    }
    return tx.readmissionRequest.findUnique({ where: { id: request.id }, include: READMISSION_INCLUDE });
  });

  await recordAudit(actor.id, 'READMISSION_FINANCIAL_CLEARANCE', 'ReadmissionRequest', {
    requestId: request.id,
    studentId: request.studentId,
    clearanceStatus: normalizedStatus,
  });
  await notifyRequestEvent({
    studentUserId: request.student.userId,
    studentTitle: 'Readmission Financial Clearance Updated',
    studentMessage: normalizedStatus === 'REJECTED'
      ? `Financial clearance for your readmission was rejected.${cleanNote ? ` Note: ${cleanNote}` : ''}`
      : 'Financial clearance for your readmission was recorded.',
    type: normalizedStatus === 'REJECTED' ? 'WARNING' : 'INFO',
    staffTitle: 'Readmission Clearance Recorded',
    staffMessage: `Financial clearance for ${request.student.studentId}: ${normalizedStatus}.`,
    staffLink: '/registrar/readmissions',
  });

  return result;
}

async function decideReadmission({ requestId, reviewerId, decision, note }) {
  const actor = await assertStaffActor({ id: reviewerId });
  const normalizedDecision = assertDecision(decision);
  const request = await prisma.readmissionRequest.findUnique({
    where: { id: String(requestId) },
    include: {
      student: {
        select: {
          id: true,
          userId: true,
          studentId: true,
          status: true,
          academicLevel: true,
          withdrawnAt: true,
          user: { select: { name: true } },
        },
      },
      targetDepartment: { select: { name: true } },
      targetProgram: { select: { name: true } },
    },
  });
  if (!request) throw new RequestError('Readmission request not found', 404);
  await assertStaffActor(actor, prisma, { studentUserId: request.student.userId });

  if (!['UNDER_REVIEW', 'CLEARANCE_PENDING'].includes(request.status)) {
    throw new RequestError(`A final decision cannot be recorded from status ${request.status}`, 409);
  }
  if (!request.recordsVerifiedAt) {
    throw new RequestError('Previous records must be verified before the final decision', 409);
  }
  if (!request.departmentReviewedAt) {
    throw new RequestError('The department must review the readmission before the final decision', 409);
  }
  if (normalizedDecision === 'APPROVED' && !READMISSION_ELIGIBLE_STATUSES.includes(request.student.status)) {
    throw new RequestError('The student is no longer eligible for readmission', 409);
  }

  const clearanceRequired = await getBooleanSetting('readmission.requireFinancialClearance');
  if (normalizedDecision === 'APPROVED' && clearanceRequired
    && !['VERIFIED', 'NOT_REQUIRED'].includes(request.clearanceStatus)) {
    throw new RequestError('Financial clearance must be verified before approving readmission', 409);
  }

  const cleanNote = cleanText(note, 2000);
  const allowedStatuses = ['UNDER_REVIEW', 'CLEARANCE_PENDING'];
  const result = await prisma.$transaction(async (tx) => {
    const updated = await tx.readmissionRequest.updateMany({
      where: { id: request.id, status: { in: allowedStatuses } },
      data: {
        status: normalizedDecision === 'APPROVED' ? 'COMPLETED' : 'REJECTED',
        activeStudentId: null,
        finalDecisionById: actor.id,
        finalDecisionAt: new Date(),
        finalDecisionNote: cleanNote || null,
        readmittedAt: normalizedDecision === 'APPROVED' ? new Date() : null,
        completedAt: normalizedDecision === 'APPROVED' ? new Date() : null,
        clearanceStatus: clearanceRequired ? request.clearanceStatus : 'NOT_REQUIRED',
      },
    });
    if (updated.count === 0) {
      throw new RequestError('The readmission request was already decided by another user', 409);
    }

    if (normalizedDecision === 'APPROVED') {
      const studentUpdate = await tx.student.updateMany({
        where: {
          id: request.studentId,
          status: { in: READMISSION_ELIGIBLE_STATUSES },
        },
        data: {
          status: 'ACTIVE',
          departmentId: request.targetDepartmentId,
          programId: request.targetProgramId,
          readmittedAt: new Date(),
          ...(request.semester ? { currentSemester: request.semester } : {}),
        },
      });
      if (studentUpdate.count === 0) {
        throw new RequestError('The student is no longer eligible for readmission', 409);
      }

      const updatedStudent = await tx.student.findUnique({ where: { id: request.studentId } });
      const [deficiencyReport, registrationEligibility] = await Promise.all([
        getStudentDeficiencyReport(request.studentId, tx),
        getRegistrationEligibility(updatedStudent, tx),
      ]);
      const deficiencySnapshot = {
        capturedAt: new Date().toISOString(),
        summary: deficiencyReport.summary,
        deficiencies: deficiencyReport.deficiencies,
      };
      await tx.readmissionRequest.update({
        where: { id: request.id },
        data: {
          deficiencySnapshot,
          registrationEligibility,
        },
      });
    }
    return tx.readmissionRequest.findUnique({ where: { id: request.id }, include: READMISSION_INCLUDE });
  });

  await recordAudit(actor.id, `READMISSION_FINAL_${normalizedDecision}`, 'ReadmissionRequest', {
    requestId: request.id,
    studentId: request.studentId,
    targetDepartmentId: request.targetDepartmentId,
    targetProgramId: request.targetProgramId,
  });
  await notifyRequestEvent({
    studentUserId: request.student.userId,
    studentTitle: `Readmission ${normalizedDecision === 'APPROVED' ? 'Approved' : 'Rejected'}`,
    studentMessage: normalizedDecision === 'APPROVED'
      ? `Your readmission to ${request.targetDepartment.name} (${request.targetProgram.name}) was approved. Your student status is ACTIVE and all previous academic records were preserved.`
      : `Your readmission application was rejected.${cleanNote ? ` Note: ${cleanNote}` : ''}`,
    type: normalizedDecision === 'APPROVED' ? 'SUCCESS' : 'WARNING',
    staffTitle: 'Readmission Final Decision Recorded',
    staffMessage: `Final readmission decision for ${request.student.studentId}: ${normalizedDecision}.`,
    staffLink: '/registrar/readmissions',
  });

  return result;
}

module.exports = {
  submitReadmissionRequest,
  listMyReadmissionRequests,
  getMyReadmissionRequest,
  cancelReadmissionRequest,
  listReadmissionRequests,
  getReadmissionRequest,
  verifyReadmissionRecords,
  reviewReadmissionDepartment,
  reviewReadmissionClearance,
  decideReadmission,
};
