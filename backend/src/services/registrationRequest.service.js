const prisma = require('./prisma');
const logAction = require('../utils/audit');
const { sendNotification } = require('./notification.service');
const { getBooleanSetting, getNumberSetting } = require('./settings.service');
const { getRegistrationState, canStudentAttemptRegistration } = require('../utils/registrationWindow');

class RequestError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

function cleanText(value, max = 1000) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, max);
}

async function getStudentByUserId(userId) {
  const student = await prisma.student.findUnique({ where: { userId } });
  if (!student) throw new RequestError('Student record not found', 404);
  return student;
}

async function createLateRegistrationRequest({ userId, semesterId, reason }) {
  const student = await getStudentByUserId(userId);
  const eligibility = canStudentAttemptRegistration(student);
  if (!eligibility.ok) throw new RequestError(eligibility.reason, 403);
  const allow = await getBooleanSetting('registration.allowLateRegistrationRequests');
  if (!allow) throw new RequestError('Late registration requests are disabled.', 403);

  const semester = semesterId
    ? await prisma.academicSemester.findUnique({ where: { id: String(semesterId) } })
    : await prisma.academicSemester.findFirst({ where: { isActive: true } });
  if (!semester) throw new RequestError('Semester not found', 404);

  const state = getRegistrationState(semester);
  if (state.state === 'OPEN') throw new RequestError('Registration window is open. You can register normally.', 400);
  if (state.state === 'UPCOMING') throw new RequestError('Registration has not opened yet.', 400);

  const cleanReason = cleanText(reason, 1000);
  if (!cleanReason) throw new RequestError('Reason is required', 400);

  const existing = await prisma.lateRegistrationRequest.findUnique({
    where: { studentId_semesterId: { studentId: student.id, semesterId: semester.id } },
  });
  if (existing && ['PENDING', 'APPROVED'].includes(existing.status)) return existing;

  const request = await prisma.lateRegistrationRequest.upsert({
    where: { studentId_semesterId: { studentId: student.id, semesterId: semester.id } },
    update: { reason: cleanReason, status: 'PENDING', reviewedById: null, reviewedAt: null, reviewNote: null, lateFeeAmount: 0 },
    create: { studentId: student.id, semesterId: semester.id, reason: cleanReason, status: 'PENDING' },
    include: { semester: { select: { id: true, name: true } } },
  });

  await logAction(student.userId, 'REQUEST_LATE_REGISTRATION', 'LateRegistrationRequest', {
    requestId: request.id, semesterId: semester.id,
  });

  const reviewers = await prisma.user.findMany({ where: { role: { in: ['ADMIN', 'REGISTRAR'] } }, select: { id: true } });
  await Promise.allSettled(reviewers.map((r) => sendNotification(
    r.id,
    'Late Registration Request',
    `${student.studentId} requested late registration for ${semester.name}.`,
    'INFO',
    { link: '/registrar/registrations' },
  )));

  return request;
}

async function listMyLateRegistrationRequests(userId) {
  const student = await getStudentByUserId(userId);
  return prisma.lateRegistrationRequest.findMany({
    where: { studentId: student.id },
    include: { semester: { select: { id: true, name: true } } },
    orderBy: { createdAt: 'desc' },
  });
}

async function listLateRegistrationRequests({ status, semesterId } = {}) {
  return prisma.lateRegistrationRequest.findMany({
    where: {
      ...(status ? { status: String(status).toUpperCase() } : {}),
      ...(semesterId ? { semesterId: String(semesterId) } : {}),
    },
    include: {
      student: { select: { id: true, studentId: true, user: { select: { name: true, institutionalEmail: true } }, department: { select: { name: true } }, program: { select: { name: true } } } },
      semester: { select: { id: true, name: true } },
      reviewedBy: { select: { id: true, name: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
}

async function reviewLateRegistrationRequest({ requestId, reviewerId, status, reviewNote }) {
  const normalized = String(status || '').toUpperCase();
  if (!['APPROVED', 'REJECTED'].includes(normalized)) throw new RequestError('Status must be APPROVED or REJECTED', 400);
  const existing = await prisma.lateRegistrationRequest.findUnique({ where: { id: requestId }, include: { student: true, semester: true } });
  if (!existing) throw new RequestError('Late registration request not found', 404);
  if (existing.status !== 'PENDING') return existing;

  const lateFeeAmount = normalized === 'APPROVED' ? await getNumberSetting('registration.lateFeeAmount') : 0;
  const request = await prisma.lateRegistrationRequest.update({
    where: { id: requestId },
    data: { status: normalized, reviewedById: reviewerId, reviewedAt: new Date(), reviewNote: cleanText(reviewNote, 500) || null, lateFeeAmount },
    include: { student: { select: { userId: true, studentId: true } }, semester: { select: { name: true } } },
  });

  await logAction(reviewerId, normalized === 'APPROVED' ? 'APPROVE_LATE_REGISTRATION' : 'REJECT_LATE_REGISTRATION', 'LateRegistrationRequest', {
    requestId, studentId: existing.studentId, semesterId: existing.semesterId, lateFeeAmount,
  });

  await sendNotification(
    request.student.userId,
    normalized === 'APPROVED' ? 'Late Registration Approved' : 'Late Registration Rejected',
    normalized === 'APPROVED'
      ? `Your late registration request for ${request.semester.name} was approved.${lateFeeAmount > 0 ? ` Late fee: ETB ${lateFeeAmount}.` : ''}`
      : `Your late registration request for ${request.semester.name} was rejected.${reviewNote ? ` Note: ${cleanText(reviewNote, 200)}` : ''}`,
    normalized === 'APPROVED' ? 'SUCCESS' : 'WARNING',
    { link: '/registration' },
  );

  return request;
}

async function hasApprovedLateRegistration(studentId, semesterId, client = prisma) {
  const found = await client.lateRegistrationRequest.findFirst({
    where: { studentId, semesterId, status: 'APPROVED' },
    select: { id: true },
  });
  return Boolean(found);
}

// Course change requests (add/drop)
async function createCourseChangeRequest({ userId, semesterId, courseId, sectionId, type, reason }) {
  const student = await getStudentByUserId(userId);
  const eligibility = canStudentAttemptRegistration(student);
  if (!eligibility.ok) throw new RequestError(eligibility.reason, 403);
  const normalizedType = String(type || '').toUpperCase();
  if (!['ADD', 'DROP'].includes(normalizedType)) throw new RequestError('type must be ADD or DROP', 400);
  const cleanReason = cleanText(reason, 1000);
  if (!cleanReason) throw new RequestError('Reason is required', 400);
  if (!courseId) throw new RequestError('courseId is required', 400);

  const semester = semesterId
    ? await prisma.academicSemester.findUnique({ where: { id: String(semesterId) } })
    : await prisma.academicSemester.findFirst({ where: { isActive: true } });
  if (!semester) throw new RequestError('Semester not found', 404);

  const course = await prisma.course.findUnique({ where: { id: String(courseId) }, select: { id: true, code: true, title: true } });
  if (!course) throw new RequestError('Course not found', 404);

  const regState = getRegistrationState(semester);
  // Allow add/drop during open window or when there's an approved late registration (for add) / before addDeadline? keep simple: use reg window state
  if (regState.state === 'UPCOMING') throw new RequestError('Registration window has not opened yet.', 400);

  // Ensure student has a registration for semester
  const registration = await prisma.semesterRegistration.findUnique({
    where: { studentId_semesterId: { studentId: student.id, semesterId: semester.id } },
    include: { registrationCourse: true },
  });
  if (!registration) throw new RequestError('No semester registration found for this semester.', 400);

  const hasCourse = registration.registrationCourse.some((rc) => rc.courseId === course.id);
  if (normalizedType === 'ADD' && hasCourse) throw new RequestError('Course is already in your registration.', 409);
  if (normalizedType === 'DROP' && !hasCourse) throw new RequestError('Course is not in your registration.', 400);

  const duplicate = await prisma.courseChangeRequest.findFirst({
    where: { studentId: student.id, semesterId: semester.id, courseId: course.id, type: normalizedType, status: 'PENDING' },
  });
  if (duplicate) return duplicate;

  const request = await prisma.courseChangeRequest.create({
    data: {
      studentId: student.id,
      semesterId: semester.id,
      courseId: course.id,
      sectionId: sectionId || null,
      type: normalizedType,
      reason: cleanReason,
      status: 'PENDING',
    },
    include: { course: { select: { code: true, title: true } }, semester: { select: { name: true } } },
  });

  await logAction(student.userId, normalizedType === 'ADD' ? 'REQUEST_ADD_COURSE' : 'REQUEST_DROP_COURSE', 'CourseChangeRequest', {
    requestId: request.id, courseId: course.id, semesterId: semester.id,
  });

  return request;
}

async function listMyCourseChangeRequests(userId) {
  const student = await getStudentByUserId(userId);
  return prisma.courseChangeRequest.findMany({
    where: { studentId: student.id },
    include: { course: { select: { code: true, title: true, credits: true } }, semester: { select: { name: true } } },
    orderBy: { createdAt: 'desc' },
  });
}

async function listCourseChangeRequests({ status, type, semesterId } = {}) {
  return prisma.courseChangeRequest.findMany({
    where: {
      ...(status ? { status: String(status).toUpperCase() } : {}),
      ...(type ? { type: String(type).toUpperCase() } : {}),
      ...(semesterId ? { semesterId: String(semesterId) } : {}),
    },
    include: {
      student: { select: { id: true, studentId: true, user: { select: { name: true } }, department: { select: { name: true } }, program: { select: { name: true } } } },
      course: { select: { id: true, code: true, title: true, credits: true } },
      semester: { select: { id: true, name: true } },
      reviewedBy: { select: { id: true, name: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
}

async function reviewCourseChangeRequest({ requestId, reviewerId, status, reviewNote }) {
  const normalized = String(status || '').toUpperCase();
  if (!['APPROVED', 'REJECTED'].includes(normalized)) throw new RequestError('Status must be APPROVED or REJECTED', 400);
  const existing = await prisma.courseChangeRequest.findUnique({
    where: { id: requestId },
    include: {
      student: {
        include: {
          user: {
            select: {
              id: true,
              name: true,
              institutionalEmail: true,
              role: true,
              profileImage: true,
            },
          },
        },
      },
      course: true,
      semester: true,
    },
  });
  if (!existing) throw new RequestError('Course change request not found', 404);
  if (existing.status !== 'PENDING') return existing;

  const result = await prisma.$transaction(async (tx) => {
    const registration = await tx.semesterRegistration.findUnique({
      where: { studentId_semesterId: { studentId: existing.studentId, semesterId: existing.semesterId } },
      include: { registrationCourse: { include: { course: true } } },
    });
    if (!registration) throw new RequestError('Registration not found for this semester', 404);

    if (normalized === 'APPROVED') {
      if (existing.type === 'DROP') {
        const regCourse = registration.registrationCourse.find((rc) => rc.courseId === existing.courseId);
        if (regCourse) {
          await tx.registrationCourse.delete({ where: { id: regCourse.id } });
          // Remove section enrollment if present
          await tx.sectionEnrollment.deleteMany({
            where: { studentId: existing.studentId, section: { courseId: existing.courseId, semesterId: existing.semesterId } },
          }).catch(() => null);
        }
      } else {
        // ADD
        const exists = registration.registrationCourse.some((rc) => rc.courseId === existing.courseId);
        if (!exists) {
          // capacity check
          if (existing.sectionId) {
            const section = await tx.section.findUnique({ where: { id: existing.sectionId }, include: { _count: { select: { enrollments: true } } } });
            if (!section) throw new RequestError('Selected section not found', 404);
            if (section.courseId !== existing.courseId) throw new RequestError('Section does not belong to course', 400);
            if ((section._count?.enrollments || 0) >= section.maxStudents) throw new RequestError('Selected section is full', 409);
            await tx.sectionEnrollment.create({ data: { studentId: existing.studentId, sectionId: existing.sectionId } }).catch(() => null);
          }
          await tx.registrationCourse.create({ data: { registrationId: registration.id, courseId: existing.courseId, sectionId: existing.sectionId || null } });
        }
      }
      // Recalculate total credits
      const refreshed = await tx.registrationCourse.findMany({ where: { registrationId: registration.id }, include: { course: { select: { credits: true } } } });
      const totalCredits = refreshed.reduce((s, rc) => s + (Number(rc.course?.credits) || 0), 0);
      await tx.semesterRegistration.update({ where: { id: registration.id }, data: { totalCredits } });
    }

    const updated = await tx.courseChangeRequest.update({
      where: { id: requestId },
      data: { status: normalized, reviewedById: reviewerId, reviewedAt: new Date(), reviewNote: cleanText(reviewNote, 500) || null },
      include: { course: { select: { code: true, title: true } }, semester: { select: { name: true } } },
    });
    return updated;
  });

  await logAction(reviewerId, normalized === 'APPROVED' ? 'APPROVE_COURSE_CHANGE' : 'REJECT_COURSE_CHANGE', 'CourseChangeRequest', {
    requestId, type: existing.type, courseId: existing.courseId, studentId: existing.studentId,
  });

  await sendNotification(
    existing.student.userId,
    `Course ${existing.type} ${normalized === 'APPROVED' ? 'Approved' : 'Rejected'}`,
    `Your ${existing.type.toLowerCase()} request for ${existing.course.code} (${existing.semester.name}) was ${normalized.toLowerCase()}.${reviewNote ? ` Note: ${cleanText(reviewNote, 200)}` : ''}`,
    normalized === 'APPROVED' ? 'SUCCESS' : 'WARNING',
    { link: '/registration' },
  );

  return result;
}

module.exports = {
  createLateRegistrationRequest,
  listMyLateRegistrationRequests,
  listLateRegistrationRequests,
  reviewLateRegistrationRequest,
  hasApprovedLateRegistration,
  createCourseChangeRequest,
  listMyCourseChangeRequests,
  listCourseChangeRequests,
  reviewCourseChangeRequest,
};
