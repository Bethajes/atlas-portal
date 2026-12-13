/**
 * Department transfer workflow.
 *
 * Flow: student submits -> current department reviews -> receiving department
 * evaluates (capacity checked) -> course equivalencies are evaluated -> the
 * central registrar records the final decision -> finalization moves the
 * student transactionally while retaining all historical records.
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
  checkDepartmentCapacity,
  getOutstandingBalance,
  getRegistrationEligibility,
  getPassedCourses,
  notifyRequestEvent,
  recordAudit,
  isUniqueConstraintError,
} = require('./academicRequest.service');

const TRANSFER_INCLUDE = {
  student: {
    select: {
      id: true,
      studentId: true,
      status: true,
      currentYear: true,
      currentSemester: true,
      cumulativeGPA: true,
      totalCredits: true,
      user: { select: { id: true, name: true, institutionalEmail: true } },
    },
  },
  fromDepartment: { select: { id: true, name: true, code: true } },
  toDepartment: { select: { id: true, name: true, code: true, capacity: true } },
  fromProgram: { select: { id: true, name: true, code: true, totalCredits: true } },
  toProgram: { select: { id: true, name: true, code: true, totalCredits: true } },
  finalDecisionBy: { select: { id: true, name: true, role: true } },
  finalizedBy: { select: { id: true, name: true, role: true } },
  approvals: {
    orderBy: { createdAt: 'asc' },
    include: { reviewedBy: { select: { id: true, name: true, role: true, registrarRole: true } } },
  },
  equivalencies: {
    orderBy: { createdAt: 'asc' },
    include: {
      sourceCourse: { select: { id: true, code: true, title: true, credits: true } },
      targetCourse: { select: { id: true, code: true, title: true, credits: true } },
      reviewedBy: { select: { id: true, name: true } },
    },
  },
  history: true,
};

function courseKey(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function studentCanApply(student) {
  return ['ACTIVE', 'PROBATION'].includes(String(student?.status || ''));
}

async function findActiveTransfer(studentId, client = prisma) {
  return client.departmentTransferRequest.findFirst({
    where: { studentId, status: { in: ACTIVE_REQUEST_STATUSES } },
    select: { id: true, status: true },
  });
}

function appendNote(previous, note, max = 2000) {
  const next = cleanText(note, max);
  if (!next) return previous || null;
  return previous ? `${previous}\n${next}`.slice(0, max) : next;
}

async function submitTransferRequest({
  userId,
  toDepartmentId,
  toProgramId,
  semester,
  academicYear,
  reason,
}) {
  const student = await getStudentByUserId(userId);
  if (!studentCanApply(student)) {
    throw new RequestError(
      `Department transfer is only available to active students. Current status: ${student.status}.`,
      403,
    );
  }

  const normalizedSemesterInput = semester ? normalizeSemester(semester) : null;
  if (semester && !normalizedSemesterInput) {
    throw new RequestError('Semester must be FALL, SPRING, or SUMMER', 400);
  }

  const [destination, activeSemester] = await Promise.all([
    resolveDestination({ departmentId: toDepartmentId, programId: toProgramId }),
    getActiveSemester(),
  ]);

  if (destination.department.id === student.departmentId) {
    throw new RequestError('You are already enrolled in the selected department', 400);
  }
  if (destination.program.id === student.programId) {
    throw new RequestError('You are already enrolled in the selected program', 400);
  }

  const cleanReason = cleanText(reason, 2000);
  if (!cleanReason) throw new RequestError('Transfer reason is required', 400);

  const existing = await findActiveTransfer(student.id);
  if (existing) {
    throw new RequestError('You already have an active department transfer request', 409, {
      requestId: existing.id,
      status: existing.status,
    });
  }

  const capacity = await checkDepartmentCapacity(destination.department.id);
  if (!capacity.ok) {
    throw new RequestError(capacity.reason || 'Destination department is at capacity', 409, {
      capacity: capacity.capacity,
      enrolled: capacity.count,
    });
  }

  const eligibilitySnapshot = {
    submittedAt: new Date().toISOString(),
    studentStatus: student.status,
    academicLevel: student.academicLevel,
    cumulativeGPA: student.cumulativeGPA,
    totalCredits: student.totalCredits,
    currentDepartment: {
      id: student.department?.id || student.departmentId,
      code: student.department?.code || null,
      name: student.department?.name || null,
    },
    currentProgram: {
      id: student.program?.id || student.programId,
      code: student.program?.code || null,
      name: student.program?.name || null,
    },
    destination: {
      department: { id: destination.department.id, code: destination.department.code, name: destination.department.name },
      program: { id: destination.program.id, code: destination.program.code, name: destination.program.name },
    },
    capacity: { capacity: capacity.capacity, enrolled: capacity.count, unlimited: capacity.capacity === null },
  };

  let request;
  try {
    request = await prisma.departmentTransferRequest.create({
      data: {
        studentId: student.id,
        fromDepartmentId: student.departmentId,
        toDepartmentId: destination.department.id,
        fromProgramId: student.programId,
        toProgramId: destination.program.id,
        academicYear: cleanText(academicYear, 20) || academicYearForSemester(activeSemester),
        semester: normalizedSemesterInput || activeSemester?.type || student.currentSemester,
        reason: cleanReason,
        status: 'PENDING',
        activeStudentId: student.id,
        eligibilitySnapshot,
      },
      include: TRANSFER_INCLUDE,
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new RequestError('You already have an active department transfer request', 409);
    }
    throw error;
  }

  await recordAudit(student.userId, 'SUBMIT_DEPARTMENT_TRANSFER', 'DepartmentTransferRequest', {
    requestId: request.id,
    fromDepartmentId: request.fromDepartmentId,
    toDepartmentId: request.toDepartmentId,
    toProgramId: request.toProgramId,
  });
  await notifyRequestEvent({
    studentUserId: student.userId,
    studentTitle: 'Department Transfer Request Submitted',
    studentMessage: `Your transfer request to ${destination.department.name} (${destination.program.name}) was submitted and is awaiting department review.`,
    studentLink: '/student/transfers',
    staffTitle: 'New Department Transfer Request',
    staffMessage: `${student.user?.name || student.studentId} requested a transfer to ${destination.department.name}.`,
    staffLink: '/registrar/transfers',
  });

  return request;
}

async function listMyTransferRequests(userId) {
  const student = await getStudentByUserId(userId);
  return prisma.departmentTransferRequest.findMany({
    where: { studentId: student.id },
    include: TRANSFER_INCLUDE,
    orderBy: { createdAt: 'desc' },
  });
}

async function getMyTransferRequest(userId, requestId) {
  const student = await getStudentByUserId(userId);
  const request = await prisma.departmentTransferRequest.findFirst({
    where: { id: String(requestId), studentId: student.id },
    include: TRANSFER_INCLUDE,
  });
  if (!request) throw new RequestError('Transfer request not found', 404);
  return request;
}

async function cancelTransferRequest({ userId, requestId, reason }) {
  const student = await getStudentByUserId(userId);
  const existing = await prisma.departmentTransferRequest.findUnique({
    where: { id: String(requestId) },
    select: { id: true, studentId: true, status: true },
  });
  if (!existing || existing.studentId !== student.id) {
    throw new RequestError('Transfer request not found', 404);
  }

  const cancellable = ['PENDING', 'UNDER_REVIEW', 'CLEARANCE_PENDING'];
  if (!cancellable.includes(existing.status)) {
    throw new RequestError(`A ${existing.status.toLowerCase()} transfer request cannot be cancelled`, 409);
  }

  const note = cleanText(reason, 1000);
  const result = await prisma.departmentTransferRequest.updateMany({
    where: { id: existing.id, studentId: student.id, status: { in: cancellable } },
    data: {
      status: 'CANCELLED',
      activeStudentId: null,
      reviewComments: note ? `Cancelled by student: ${note}` : 'Cancelled by student',
    },
  });
  if (result.count === 0) {
    throw new RequestError('The transfer request changed while cancelling. Refresh and try again.', 409);
  }

  await recordAudit(student.userId, 'CANCEL_DEPARTMENT_TRANSFER', 'DepartmentTransferRequest', {
    requestId: existing.id,
    note,
  });
  await notifyRequestEvent({
    studentUserId: student.userId,
    studentTitle: 'Department Transfer Cancelled',
    studentMessage: 'Your department transfer request was cancelled.',
    type: 'WARNING',
    staffTitle: 'Department Transfer Cancelled',
    staffMessage: `${student.user?.name || student.studentId} cancelled a department transfer request.`,
    staffLink: '/registrar/transfers',
  });

  return getMyTransferRequest(userId, existing.id);
}

async function listTransferRequests({ status, departmentId, programId, studentId, search } = {}) {
  const where = {};
  const normalizedStatus = status ? normalizeUpper(status) : null;
  if (normalizedStatus) where.status = normalizedStatus;
  if (departmentId) {
    where.OR = [{ fromDepartmentId: String(departmentId) }, { toDepartmentId: String(departmentId) }];
  }
  if (programId) {
    where.AND = [
      ...(where.AND || []),
      { OR: [{ fromProgramId: String(programId) }, { toProgramId: String(programId) }] },
    ];
  }
  if (studentId) where.studentId = String(studentId);
  if (search) {
    const query = String(search).trim();
    where.AND = [
      ...(where.AND || []),
      {
        OR: [
          { student: { studentId: { contains: query, mode: 'insensitive' } } },
          { student: { user: { name: { contains: query, mode: 'insensitive' } } } },
        ],
      },
    ];
  }

  const requests = await prisma.departmentTransferRequest.findMany({
    where,
    include: TRANSFER_INCLUDE,
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
  return requests;
}

async function getTransferRequest(requestId) {
  const request = await prisma.departmentTransferRequest.findUnique({
    where: { id: String(requestId) },
    include: TRANSFER_INCLUDE,
  });
  if (!request) throw new RequestError('Transfer request not found', 404);
  return request;
}

function assertDecision(value) {
  const decision = normalizeDecision(value);
  if (!['APPROVED', 'REJECTED'].includes(decision)) {
    throw new RequestError('Decision must be APPROVED or REJECTED', 400);
  }
  return decision;
}

async function reviewCurrentDepartment({ requestId, reviewerId, decision, comments }) {
  const actor = await assertStaffActor({ id: reviewerId });
  const normalizedDecision = assertDecision(decision);
  const request = await prisma.departmentTransferRequest.findUnique({
    where: { id: String(requestId) },
    include: { student: { select: { id: true, userId: true, studentId: true, user: { select: { name: true } } } } },
  });
  if (!request) throw new RequestError('Transfer request not found', 404);
  await assertStaffActor(actor, prisma, { studentUserId: request.student.userId });

  if (request.status !== 'PENDING') {
    throw new RequestError(`This request cannot be reviewed from status ${request.status}`, 409);
  }

  const note = cleanText(comments, 2000);
  const result = await prisma.$transaction(async (tx) => {
    const updated = await tx.departmentTransferRequest.updateMany({
      where: { id: request.id, status: 'PENDING' },
      data: {
        status: normalizedDecision === 'APPROVED' ? 'UNDER_REVIEW' : 'REJECTED',
        activeStudentId: normalizedDecision === 'APPROVED' ? request.studentId : null,
        reviewComments: appendNote(request.reviewComments, note),
      },
    });
    if (updated.count === 0) {
      throw new RequestError('The transfer request was already reviewed by another user', 409);
    }
    await tx.transferApproval.create({
      data: {
        transferRequestId: request.id,
        stage: 'CURRENT_DEPARTMENT',
        status: normalizedDecision,
        reviewedById: actor.id,
        comments: note || null,
      },
    });
    return tx.departmentTransferRequest.findUnique({ where: { id: request.id }, include: TRANSFER_INCLUDE });
  });

  await recordAudit(actor.id, `TRANSFER_CURRENT_DEPARTMENT_${normalizedDecision}`, 'DepartmentTransferRequest', {
    requestId: request.id,
    studentId: request.studentId,
  });
  await notifyRequestEvent({
    studentUserId: request.student.userId,
    studentTitle: `Transfer ${normalizedDecision === 'APPROVED' ? 'Advanced' : 'Rejected'} by Current Department`,
    studentMessage: normalizedDecision === 'APPROVED'
      ? 'Your current department approved your transfer request. It is now with the receiving department.'
      : `Your department transfer request was rejected.${note ? ` Note: ${note}` : ''}`,
    type: normalizedDecision === 'APPROVED' ? 'INFO' : 'WARNING',
    staffTitle: 'Department Transfer Review Recorded',
    staffMessage: `Current department review recorded for ${request.student.studentId}: ${normalizedDecision}.`,
    staffLink: '/registrar/transfers',
  });

  return result;
}

async function reviewReceivingDepartment({ requestId, reviewerId, decision, comments }) {
  const actor = await assertStaffActor({ id: reviewerId });
  const normalizedDecision = assertDecision(decision);
  const request = await prisma.departmentTransferRequest.findUnique({
    where: { id: String(requestId) },
    include: {
      student: { select: { id: true, userId: true, studentId: true, user: { select: { name: true } } } },
      toDepartment: { select: { id: true, name: true } },
      approvals: { where: { stage: 'CURRENT_DEPARTMENT', status: 'APPROVED' }, select: { id: true } },
    },
  });
  if (!request) throw new RequestError('Transfer request not found', 404);
  await assertStaffActor(actor, prisma, { studentUserId: request.student.userId });

  if (request.status !== 'UNDER_REVIEW') {
    throw new RequestError(`This request cannot receive a receiving-department decision from status ${request.status}`, 409);
  }
  if (request.approvals.length === 0) {
    throw new RequestError('The current department must approve the request first', 409);
  }

  const note = cleanText(comments, 2000);
  if (normalizedDecision === 'APPROVED') {
    const capacity = await checkDepartmentCapacity(request.toDepartmentId);
    if (!capacity.ok) {
      throw new RequestError(capacity.reason || 'Destination department is at capacity', 409, {
        capacity: capacity.capacity,
        enrolled: capacity.count,
      });
    }
  }

  const result = await prisma.$transaction(async (tx) => {
    const updated = await tx.departmentTransferRequest.updateMany({
      where: { id: request.id, status: 'UNDER_REVIEW' },
      data: {
        status: normalizedDecision === 'APPROVED' ? 'CLEARANCE_PENDING' : 'REJECTED',
        activeStudentId: normalizedDecision === 'APPROVED' ? request.studentId : null,
        reviewComments: appendNote(request.reviewComments, note),
      },
    });
    if (updated.count === 0) {
      throw new RequestError('The transfer request was already reviewed by another user', 409);
    }
    await tx.transferApproval.create({
      data: {
        transferRequestId: request.id,
        stage: 'RECEIVING_DEPARTMENT',
        status: normalizedDecision,
        reviewedById: actor.id,
        comments: note || null,
      },
    });
    return tx.departmentTransferRequest.findUnique({ where: { id: request.id }, include: TRANSFER_INCLUDE });
  });

  await recordAudit(actor.id, `TRANSFER_RECEIVING_DEPARTMENT_${normalizedDecision}`, 'DepartmentTransferRequest', {
    requestId: request.id,
    studentId: request.studentId,
    toDepartmentId: request.toDepartmentId,
  });
  await notifyRequestEvent({
    studentUserId: request.student.userId,
    studentTitle: `Transfer ${normalizedDecision === 'APPROVED' ? 'Accepted by Receiving Department' : 'Rejected by Receiving Department'}`,
    studentMessage: normalizedDecision === 'APPROVED'
      ? `${request.toDepartment.name} accepted your transfer request. Course equivalency and clearance checks are next.`
      : `Your transfer request was rejected by ${request.toDepartment.name}.${note ? ` Note: ${note}` : ''}`,
    type: normalizedDecision === 'APPROVED' ? 'INFO' : 'WARNING',
    staffTitle: 'Receiving Department Review Recorded',
    staffMessage: `Receiving department review recorded for ${request.student.studentId}: ${normalizedDecision}.`,
    staffLink: '/registrar/transfers',
  });

  return result;
}

async function getEquivalencyCandidates(requestId) {
  const request = await prisma.departmentTransferRequest.findUnique({
    where: { id: String(requestId) },
    include: {
      student: { select: { id: true } },
      equivalencies: true,
      toProgram: { select: { id: true, name: true } },
    },
  });
  if (!request) throw new RequestError('Transfer request not found', 404);

  const [passedCourses, curriculum] = await Promise.all([
    getPassedCourses(request.studentId),
    prisma.programCourse.findMany({
      where: { programId: request.toProgramId },
      include: {
        course: { select: { id: true, code: true, title: true, credits: true, departmentId: true } },
      },
      orderBy: [{ year: 'asc' }, { semester: 'asc' }, { course: { code: 'asc' } }],
    }),
  ]);

  const existingBySource = new Set(request.equivalencies.map((row) => row.sourceCourseId));
  const sourceCourses = passedCourses.map((course) => ({
    ...course,
    hasEquivalency: existingBySource.has(course.id),
  }));
  const targetCourses = curriculum.map((pc) => ({
    ...pc.course,
    year: pc.year,
    semester: pc.semester,
    isRequired: pc.isRequired,
  }));

  const suggestions = [];
  for (const source of passedCourses) {
    for (const target of targetCourses) {
      if (existingBySource.has(source.id)) break;
      if (source.id === target.id) continue;
      const sameCode = courseKey(source.code) && courseKey(source.code) === courseKey(target.code);
      const sameTitle = courseKey(source.title) && courseKey(source.title) === courseKey(target.title);
      if (!sameCode && !sameTitle) continue;
      suggestions.push({
        sourceCourseId: source.id,
        targetCourseId: target.id,
        sourceCourseCode: source.code,
        sourceCourseTitle: source.title,
        targetCourseCode: target.code,
        targetCourseTitle: target.title,
        creditsAwarded: Number(target.credits ?? source.credits) || 0,
        match: sameCode ? 'CODE' : 'TITLE',
      });
    }
  }

  return {
    requestId: request.id,
    toProgram: request.toProgram,
    sourceCourses,
    targetCourses,
    suggestions,
    existingEquivalencies: request.equivalencies,
  };
}

async function evaluateCourseEquivalencies({ requestId, reviewerId, equivalencies, comments }) {
  const actor = await assertStaffActor({ id: reviewerId });
  const request = await prisma.departmentTransferRequest.findUnique({
    where: { id: String(requestId) },
    include: {
      student: { select: { id: true, userId: true, studentId: true } },
      approvals: { where: { stage: 'RECEIVING_DEPARTMENT', status: 'APPROVED' }, select: { id: true } },
      equivalencies: true,
    },
  });
  if (!request) throw new RequestError('Transfer request not found', 404);
  await assertStaffActor(actor, prisma, { studentUserId: request.student.userId });

  if (!['UNDER_REVIEW', 'CLEARANCE_PENDING'].includes(request.status)) {
    throw new RequestError(`Course equivalency cannot be evaluated from status ${request.status}`, 409);
  }
  const receivingRequired = await getBooleanSetting('transfer.requireReceivingDepartmentApproval');
  if (receivingRequired && request.approvals.length === 0) {
    throw new RequestError('The receiving department must approve the request before evaluating course equivalencies', 409);
  }

  if (!Array.isArray(equivalencies)) {
    throw new RequestError('equivalencies must be an array', 400);
  }

  const [passedCourses, targetProgramCourses] = await Promise.all([
    getPassedCourses(request.studentId),
    prisma.programCourse.findMany({
      where: { programId: request.toProgramId },
      select: { courseId: true },
    }),
  ]);
  const passedById = new Map(passedCourses.map((course) => [course.id, course]));
  const allowedTargetIds = new Set(targetProgramCourses.map((row) => row.courseId));
  const targetIds = [...new Set(equivalencies.map((row) => String(row?.targetCourseId || '')).filter(Boolean))];
  const targetCourses = targetIds.length
    ? await prisma.course.findMany({ where: { id: { in: targetIds } } })
    : [];
  const targetById = new Map(targetCourses.map((course) => [course.id, course]));
  const seenSources = new Set();
  const seenTargets = new Set();

  const normalizedRows = equivalencies.map((row, index) => {
    const sourceCourseId = String(row?.sourceCourseId || '');
    const targetCourseId = String(row?.targetCourseId || '');
    const source = passedById.get(sourceCourseId);
    const target = targetById.get(targetCourseId);
    if (!source) {
      throw new RequestError(`Row ${index + 1}: source course is not a passed course for this student`, 400);
    }
    if (!target) throw new RequestError(`Row ${index + 1}: invalid target course`, 400);
    if (!allowedTargetIds.has(target.id)) {
      throw new RequestError(`Row ${index + 1}: target course is not part of the destination program curriculum`, 400);
    }
    if (source.id === target.id) {
      throw new RequestError(`Row ${index + 1}: source and target course must differ`, 400);
    }
    if (seenSources.has(source.id)) {
      throw new RequestError(`Row ${index + 1}: duplicate source course mapping`, 400);
    }
    if (seenTargets.has(target.id)) {
      throw new RequestError(`Row ${index + 1}: duplicate target course mapping`, 400);
    }
    seenSources.add(source.id);
    seenTargets.add(target.id);
    const status = normalizeUpper(row?.status || 'APPROVED');
    if (!['APPROVED', 'REJECTED', 'PENDING'].includes(status)) {
      throw new RequestError(`Row ${index + 1}: status must be APPROVED, REJECTED, or PENDING`, 400);
    }
    const requestedCredits = row?.creditsAwarded === undefined || row?.creditsAwarded === null
      ? Number(target.credits) || 0
      : Number(row.creditsAwarded);
    if (!Number.isInteger(requestedCredits) || requestedCredits < 0) {
      throw new RequestError(`Row ${index + 1}: creditsAwarded must be a non-negative integer`, 400);
    }
    const maxCredits = Math.max(Number(target.credits) || 0, Number(source.credits) || 0);
    if (status === 'APPROVED' && requestedCredits > maxCredits) {
      throw new RequestError(`Row ${index + 1}: creditsAwarded cannot exceed ${maxCredits}`, 400);
    }
    if (status === 'APPROVED' && (Number(target.credits) || 0) > 0 && requestedCredits <= 0) {
      throw new RequestError(`Row ${index + 1}: approved equivalencies must award credits`, 400);
    }
    return {
      sourceCourseId: source.id,
      targetCourseId: target.id,
      status,
      creditsAwarded: status === 'APPROVED' ? requestedCredits : 0,
      sourceCourseCode: source.code,
      sourceCourseTitle: source.title,
      targetCourseCode: target.code,
      targetCourseTitle: target.title,
      notes: cleanText(row?.notes, 1000) || null,
    };
  });

  const note = cleanText(comments, 2000);
  const result = await prisma.$transaction(async (tx) => {
    const locked = await tx.departmentTransferRequest.findUnique({
      where: { id: request.id },
      select: { id: true, status: true, reviewComments: true, studentId: true },
    });
    if (!locked) throw new RequestError('Transfer request not found', 404);
    if (!['UNDER_REVIEW', 'CLEARANCE_PENDING'].includes(locked.status)) {
      throw new RequestError(`Course equivalency cannot be evaluated from status ${locked.status}`, 409);
    }

    for (const row of normalizedRows) {
      await tx.courseEquivalency.upsert({
        where: {
          transferRequestId_sourceCourseId: {
            transferRequestId: request.id,
            sourceCourseId: row.sourceCourseId,
          },
        },
        update: {
          ...row,
          reviewedById: actor.id,
          reviewedAt: new Date(),
        },
        create: {
          transferRequestId: request.id,
          ...row,
          reviewedById: actor.id,
          reviewedAt: new Date(),
        },
      });
    }

    const approved = await tx.courseEquivalency.findMany({
      where: { transferRequestId: request.id, status: 'APPROVED' },
      select: { creditsAwarded: true, targetCourseId: true },
    });
    const approvedTargets = new Set();
    for (const row of approved) {
      if (approvedTargets.has(row.targetCourseId)) {
        throw new RequestError('Approved equivalencies cannot map multiple source courses to the same target course', 409);
      }
      approvedTargets.add(row.targetCourseId);
    }
    const transferableCredits = approved.reduce((sum, row) => sum + (Number(row.creditsAwarded) || 0), 0);

    await tx.departmentTransferRequest.update({
      where: { id: request.id },
      data: {
        transferableCredits,
        reviewComments: appendNote(locked.reviewComments, note),
      },
    });
    await tx.transferApproval.create({
      data: {
        transferRequestId: request.id,
        stage: 'COURSE_EQUIVALENCY',
        status: 'APPROVED',
        reviewedById: actor.id,
        comments: note || `Evaluated ${normalizedRows.length} course equivalency record(s).`,
      },
    });
    return tx.departmentTransferRequest.findUnique({ where: { id: request.id }, include: TRANSFER_INCLUDE });
  });

  await recordAudit(actor.id, 'EVALUATE_TRANSFER_EQUIVALENCIES', 'DepartmentTransferRequest', {
    requestId: request.id,
    studentId: request.studentId,
    evaluated: normalizedRows.length,
    transferableCredits: result?.transferableCredits ?? null,
  });
  await notifyRequestEvent({
    studentUserId: request.student.userId,
    studentTitle: 'Transfer Course Equivalency Updated',
    studentMessage: 'The receiving department completed a course-equivalency review for your transfer request.',
    staffTitle: 'Transfer Equivalency Evaluated',
    staffMessage: `Course equivalency evaluation recorded for ${request.student.studentId}.`,
    staffLink: '/registrar/transfers',
  });

  return result;
}

async function decideTransfer({ requestId, reviewerId, decision, note }) {
  const actor = await assertStaffActor({ id: reviewerId });
  const normalizedDecision = assertDecision(decision);
  const request = await prisma.departmentTransferRequest.findUnique({
    where: { id: String(requestId) },
    include: {
      student: { select: { id: true, userId: true, studentId: true, status: true, user: { select: { name: true } } } },
      toDepartment: { select: { id: true, name: true } },
      approvals: { select: { stage: true, status: true } },
    },
  });
  if (!request) throw new RequestError('Transfer request not found', 404);
  await assertStaffActor(actor, prisma, { studentUserId: request.student.userId });

  if (!['UNDER_REVIEW', 'CLEARANCE_PENDING'].includes(request.status)) {
    throw new RequestError(`A final decision cannot be recorded from status ${request.status}`, 409);
  }
  if (request.student.status !== 'ACTIVE' && request.student.status !== 'PROBATION') {
    throw new RequestError('The student is no longer eligible for a transfer', 409);
  }

  const currentApproved = request.approvals.some((a) => a.stage === 'CURRENT_DEPARTMENT' && a.status === 'APPROVED');
  if (!currentApproved) {
    throw new RequestError('The current department must approve the request before a final decision', 409);
  }

  if (normalizedDecision === 'APPROVED') {
    const receivingRequired = await getBooleanSetting('transfer.requireReceivingDepartmentApproval');
    if (receivingRequired && !request.approvals.some((a) => a.stage === 'RECEIVING_DEPARTMENT' && a.status === 'APPROVED')) {
      throw new RequestError('The receiving department must approve the request before final approval', 409);
    }
    const equivalencyRequired = await getBooleanSetting('transfer.requireCourseEquivalencyReview');
    if (equivalencyRequired && !request.approvals.some((a) => a.stage === 'COURSE_EQUIVALENCY' && a.status === 'APPROVED')) {
      throw new RequestError('Course equivalency must be evaluated before final approval', 409);
    }
    const capacity = await checkDepartmentCapacity(request.toDepartmentId);
    if (!capacity.ok) {
      throw new RequestError(capacity.reason || 'Destination department is at capacity', 409, {
        capacity: capacity.capacity,
        enrolled: capacity.count,
      });
    }
    const financiallyRequired = await getBooleanSetting('transfer.requireFinancialClearance');
    if (financiallyRequired) {
      const outstanding = await getOutstandingBalance(request.studentId);
      if (outstanding.total > 0) {
        throw new RequestError(
          `The student has an outstanding balance of ETB ${outstanding.total.toFixed(2)}. Financial clearance is required before approval.`,
          409,
          { outstandingBalance: outstanding.total, invoices: outstanding.invoices },
        );
      }
    }
  }

  const cleanNote = cleanText(note, 2000);
  const allowedStatuses = ['UNDER_REVIEW', 'CLEARANCE_PENDING'];
  const result = await prisma.$transaction(async (tx) => {
    const updated = await tx.departmentTransferRequest.updateMany({
      where: { id: request.id, status: { in: allowedStatuses } },
      data: {
        status: normalizedDecision === 'APPROVED' ? 'APPROVED' : 'REJECTED',
        activeStudentId: normalizedDecision === 'APPROVED' ? request.studentId : null,
        finalDecisionById: actor.id,
        finalDecisionAt: new Date(),
        finalDecisionNote: cleanNote || null,
        reviewComments: appendNote(request.reviewComments, cleanNote),
      },
    });
    if (updated.count === 0) {
      throw new RequestError('The transfer request was already decided by another user', 409);
    }
    await tx.transferApproval.create({
      data: {
        transferRequestId: request.id,
        stage: 'FINAL_DECISION',
        status: normalizedDecision,
        reviewedById: actor.id,
        comments: cleanNote || null,
      },
    });
    return tx.departmentTransferRequest.findUnique({ where: { id: request.id }, include: TRANSFER_INCLUDE });
  });

  await recordAudit(actor.id, `TRANSFER_FINAL_${normalizedDecision}`, 'DepartmentTransferRequest', {
    requestId: request.id,
    studentId: request.studentId,
  });
  await notifyRequestEvent({
    studentUserId: request.student.userId,
    studentTitle: `Department Transfer ${normalizedDecision === 'APPROVED' ? 'Approved' : 'Rejected'}`,
    studentMessage: normalizedDecision === 'APPROVED'
      ? `Your transfer to ${request.toDepartment.name} was approved. It will be finalized by the registrar.`
      : `Your department transfer request was rejected.${cleanNote ? ` Note: ${cleanNote}` : ''}`,
    type: normalizedDecision === 'APPROVED' ? 'SUCCESS' : 'WARNING',
    staffTitle: 'Transfer Final Decision Recorded',
    staffMessage: `Final transfer decision for ${request.student.studentId}: ${normalizedDecision}.`,
    staffLink: '/registrar/transfers',
  });

  return result;
}

async function finalizeTransfer({ requestId, finalizedById }) {
  const actor = await assertStaffActor({ id: finalizedById });
  const request = await prisma.departmentTransferRequest.findUnique({
    where: { id: String(requestId) },
    include: {
      student: { select: { id: true, userId: true, studentId: true, status: true, departmentId: true, programId: true } },
      fromDepartment: { select: { name: true, code: true } },
      toDepartment: { select: { id: true, name: true, code: true } },
      fromProgram: { select: { name: true, code: true } },
      toProgram: { select: { id: true, name: true, code: true, departmentId: true, isDeleted: true } },
      history: { select: { id: true } },
    },
  });
  if (!request) throw new RequestError('Transfer request not found', 404);
  await assertStaffActor(actor, prisma, { studentUserId: request.student.userId });
  if (request.status !== 'APPROVED') {
    throw new RequestError(`Only an approved transfer can be finalized. Current status: ${request.status}`, 409);
  }

  const result = await prisma.$transaction(async (tx) => {
    const [freshRequest, freshStudent, destination] = await Promise.all([
      tx.departmentTransferRequest.findUnique({
        where: { id: request.id },
        select: { id: true, status: true, studentId: true, fromDepartmentId: true, toDepartmentId: true, fromProgramId: true, toProgramId: true },
      }),
      tx.student.findUnique({
        where: { id: request.studentId },
        select: { id: true, status: true, departmentId: true, programId: true },
      }),
      resolveDestination({ departmentId: request.toDepartmentId, programId: request.toProgramId, client: tx }),
    ]);

    if (!freshRequest || freshRequest.status !== 'APPROVED') {
      throw new RequestError('The transfer was already finalized or is no longer approved', 409);
    }
    if (!freshStudent) throw new RequestError('Student record not found', 404);
    if (!['ACTIVE', 'PROBATION'].includes(String(freshStudent.status || ''))) {
      throw new RequestError(`The student is no longer eligible for transfer (status: ${freshStudent.status})`, 409);
    }
    if (freshStudent.departmentId !== freshRequest.fromDepartmentId || freshStudent.programId !== freshRequest.fromProgramId) {
      throw new RequestError('The student no longer belongs to the source department/program for this transfer', 409);
    }
    if (destination.department.id !== freshRequest.toDepartmentId || destination.program.id !== freshRequest.toProgramId) {
      throw new RequestError('The destination department/program is no longer valid', 409);
    }

    const capacity = await checkDepartmentCapacity(freshRequest.toDepartmentId, tx, request.studentId);
    if (!capacity.ok) {
      throw new RequestError(capacity.reason || 'Destination department is at capacity', 409, {
        capacity: capacity.capacity,
        enrolled: capacity.count,
      });
    }

    const transitioned = await tx.departmentTransferRequest.updateMany({
      where: { id: request.id, status: 'APPROVED' },
      data: {
        status: 'COMPLETED',
        activeStudentId: null,
        finalizedById: actor.id,
        finalizedAt: new Date(),
      },
    });
    if (transitioned.count === 0) {
      throw new RequestError('The transfer was already finalized by another user', 409);
    }

    await tx.student.update({
      where: { id: request.studentId },
      data: {
        departmentId: freshRequest.toDepartmentId,
        programId: freshRequest.toProgramId,
      },
    });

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

    await tx.departmentTransferRequest.update({
      where: { id: request.id },
      data: {
        deficiencySnapshot,
        registrationEligibility,
      },
    });

    if (request.history) {
      throw new RequestError('Transfer history already exists for this request', 409);
    }
    await tx.transferHistory.create({
      data: {
        transferRequestId: request.id,
        studentId: request.studentId,
        fromDepartmentId: request.fromDepartmentId,
        toDepartmentId: request.toDepartmentId,
        fromProgramId: request.fromProgramId,
        toProgramId: request.toProgramId,
        fromDepartmentName: request.fromDepartment.name,
        toDepartmentName: request.toDepartment.name,
        fromProgramName: request.fromProgram.name,
        toProgramName: request.toProgram.name,
        academicYear: request.academicYear,
        semester: request.semester,
        transferableCredits: request.transferableCredits,
        deficiencySnapshot,
        registrationEligibility,
        completedAt: new Date(),
        finalizedById: actor.id,
      },
    });
    await tx.transferApproval.create({
      data: {
        transferRequestId: request.id,
        stage: 'FINALIZATION',
        status: 'APPROVED',
        reviewedById: actor.id,
        comments: 'Transfer finalized and student record moved to the destination department/program.',
      },
    });

    return tx.departmentTransferRequest.findUnique({ where: { id: request.id }, include: TRANSFER_INCLUDE });
  });

  await recordAudit(actor.id, 'FINALIZE_DEPARTMENT_TRANSFER', 'DepartmentTransferRequest', {
    requestId: request.id,
    studentId: request.studentId,
    fromDepartmentId: request.fromDepartmentId,
    toDepartmentId: request.toDepartmentId,
    transferableCredits: request.transferableCredits,
  });
  await notifyRequestEvent({
    studentUserId: request.student.userId,
    studentTitle: 'Department Transfer Completed',
    studentMessage: `Your transfer to ${request.toDepartment.name} (${request.toProgram.name}) is complete. Your academic history and financial records were preserved, and ${request.transferableCredits} transfer credit(s) were recorded.`,
    type: 'SUCCESS',
    staffTitle: 'Department Transfer Finalized',
    staffMessage: `${request.student.studentId} was moved to ${request.toDepartment.name} / ${request.toProgram.name}.`,
    staffLink: '/registrar/transfers',
  });

  return result;
}

module.exports = {
  submitTransferRequest,
  listMyTransferRequests,
  getMyTransferRequest,
  cancelTransferRequest,
  listTransferRequests,
  getTransferRequest,
  reviewCurrentDepartment,
  reviewReceivingDepartment,
  getEquivalencyCandidates,
  evaluateCourseEquivalencies,
  decideTransfer,
  finalizeTransfer,
};
