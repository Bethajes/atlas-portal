/**
 * Centralized object-level authorization (Increment 4 / R-07).
 *
 * Role checks (`authorizeRoles`, registrar permission matrix) decide *which
 * kind* of actor may use an endpoint. This service answers the follow-up
 * question the audits found missing: *which specific records* may this
 * actor touch?
 *
 *  - Instructors may only act on courses/sections they teach. "Teaches" is
 *    Course.instructorId (legacy direct assignment) OR any Section taught
 *    for the course (the model getInstructorCourses already relies on).
 *  - Department heads are instructors whose id is Department.headId for a
 *    department (see AUTHORIZATION_MATRIX.md; there is no separate role).
 *  - Students are enrolled in a course via either enrollment model
 *    (Enrollment rows or SectionEnrollment rows), matching how
 *    getMyAssignments/getStudentAnnouncements already resolve course lists.
 *
 * All functions accept an injectable Prisma client so controllers and tests
 * share one implementation. ADMIN bypass is handled by callers (controllers
 * check role first); these helpers are only consulted for non-admin staff.
 */

const prisma = require('./prisma');

async function getInstructorForUser(userId, client = prisma) {
  if (!userId) return null;
  return client.instructor.findUnique({ where: { userId } });
}

/**
 * Load a course and decide whether the instructor teaches it.
 * @returns {Promise<{allowed: boolean, instructor: object|null, course: object|null}>}
 */
async function instructorTeachesCourse(userId, courseId, client = prisma) {
  const instructor = await getInstructorForUser(userId, client);
  if (!instructor || !courseId) {
    return { allowed: false, instructor, course: null };
  }

  const course = await client.course.findUnique({
    where: { id: courseId },
    select: { id: true, code: true, title: true, departmentId: true, instructorId: true },
  });
  if (!course) {
    return { allowed: false, instructor, course: null };
  }

  if (course.instructorId === instructor.id) {
    return { allowed: true, instructor, course };
  }

  const taughtSection = await client.section.findFirst({
    where: { courseId, instructorId: instructor.id },
    select: { id: true },
  });
  return { allowed: Boolean(taughtSection), instructor, course };
}

/**
 * Decide whether the instructor teaches the given section row/object.
 * @returns {Promise<{allowed: boolean, instructor: object|null}>}
 */
async function instructorTeachesSection(userId, section, client = prisma) {
  const instructor = await getInstructorForUser(userId, client);
  if (!instructor || !section) {
    return { allowed: false, instructor };
  }
  return { allowed: section.instructorId === instructor.id, instructor };
}

/**
 * Resolve the department headed by this user, if any.
 * @returns {Promise<{instructor: object|null, department: object|null, isHead: boolean}>}
 */
async function getHeadedDepartment(userId, client = prisma) {
  const instructor = await getInstructorForUser(userId, client);
  if (!instructor) {
    return { instructor: null, department: null, isHead: false };
  }
  const department = await client.department.findFirst({
    where: { headId: instructor.id },
    select: { id: true, name: true, code: true, headId: true },
  });
  return { instructor, department, isHead: Boolean(department) };
}

/**
 * Decide whether the student (by user id) is enrolled in a course under
 * either enrollment model.
 * @returns {Promise<{allowed: boolean, student: object|null}>}
 */
async function studentEnrolledInCourse(userId, courseId, client = prisma) {
  if (!userId || !courseId) return { allowed: false, student: null };
  const student = await client.student.findUnique({
    where: { userId },
    select: { id: true },
  });
  if (!student) return { allowed: false, student: null };

  const legacy = await client.enrollment.findFirst({
    where: {
      studentId: student.id,
      courseId,
      status: { in: ['ENROLLED', 'IN_PROGRESS'] },
    },
    select: { id: true },
  });
  if (legacy) return { allowed: true, student };

  const sectionEnrollment = await client.sectionEnrollment.findFirst({
    where: {
      studentId: student.id,
      section: { courseId },
    },
    select: { id: true },
  });
  return { allowed: Boolean(sectionEnrollment), student };
}

module.exports = {
  getInstructorForUser,
  instructorTeachesCourse,
  instructorTeachesSection,
  getHeadedDepartment,
  studentEnrolledInCourse,
};
