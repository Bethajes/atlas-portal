const prisma = require('../services/prisma');
const crypto = require('crypto');
const { GRADE_POINTS, isValidLetterGrade, applyFinalGrade } = require('../services/grading.service');
const { getNumberSetting } = require('../services/settings.service');
const { sendNotification } = require('../services/notification.service');

// ─── SCHEDULE CONFLICT DETECTION ──────────────────────────────
const checkScheduleConflicts = async (instructorId, schedules, excludeSectionId = null, semesterId = null) => {
  if (!instructorId || !schedules || schedules.length === 0) return [];

  const conflicts = [];

  for (const schedule of schedules) {
    const { dayOfWeek, startTime, endTime } = schedule;

    // Check instructor conflicts
    const instructorConflicts = await prisma.sectionSchedule.findMany({
      where: {
        section: {
          instructorId,
          semesterId: semesterId || undefined,
          id: excludeSectionId ? { not: excludeSectionId } : undefined,
        },
        dayOfWeek,
        OR: [
          { startTime: { lte: startTime }, endTime: { gt: startTime } },
          { startTime: { lt: endTime }, endTime: { gte: endTime } },
          { startTime: { gte: startTime }, endTime: { lte: endTime } },
        ],
      },
      include: {
        section: {
          include: {
            course: { select: { code: true, title: true } },
          },
        },
      },
    });

    if (instructorConflicts.length > 0) {
      conflicts.push({
        type: 'INSTRUCTOR_CONFLICT',
        schedule,
        conflictingSections: instructorConflicts.map(c => ({
          sectionCode: c.section.sectionCode,
          courseTitle: c.section.course.title,
          dayOfWeek: c.dayOfWeek,
          startTime: c.startTime,
          endTime: c.endTime,
        })),
      });
    }
  }

  return conflicts;
};

// ─── SMART STUDENT ASSIGNMENT ──────────────────────────────────
const smartAssignStudents = async (sectionId, criteria = {}) => {
  const section = await prisma.section.findUnique({
    where: { id: sectionId },
    include: { course: true, _count: { select: { enrollments: true } } },
  });

  if (!section) throw new Error('Section not found');

  const availableSlots = section.maxStudents - section._count.enrollments;
  if (availableSlots <= 0) return { assigned: [], message: 'Section is full' };

  // Build student query based on criteria
  const where = {
    enrollments: {
      none: {
        section: {
          courseId: section.courseId,
          semesterId: section.semesterId,
        },
      },
    },
  };

  if (criteria.departmentId) where.departmentId = criteria.departmentId;
  if (criteria.programId) where.programId = criteria.programId;
  if (criteria.minGPA) where.cumulativeGPA = { gte: criteria.minGPA };
  if (criteria.maxGPA) where.cumulativeGPA = { ...where.cumulativeGPA, lte: criteria.maxGPA };

  const students = await prisma.student.findMany({
    where,
    include: {
      user: { select: { name: true, institutionalEmail: true } },
      department: { select: { name: true } },
      program: { select: { name: true } },
    },
    orderBy: [
      { cumulativeGPA: 'desc' }, // Prioritize higher GPA
      { user: { name: 'asc' } },
    ],
    take: availableSlots,
  });

  // Assign students
  const assignments = [];
  for (const student of students) {
    const enrollment = await prisma.sectionEnrollment.create({
      data: {
        id: crypto.randomUUID(),
        studentId: student.id,
        sectionId,
      },
      include: {
        student: { include: { user: { select: { name: true } } } },
      },
    });
    assignments.push(enrollment);
  }

  return {
    assigned: assignments,
    message: `Assigned ${assignments.length} students to section`,
  };
};

// ─── CREATE SECTION ──────────────────────────────────────────
const createSection = async (req, res) => {
  try {
    const { courseId, name, instructorId, semesterId, departmentId, maxStudents, roomNumber, schedules } = req.body;

    if (!courseId || !name) {
      return res.status(400).json({ success: false, message: 'courseId and name are required' });
    }

    const course = await prisma.course.findUnique({ where: { id: courseId } });
    if (!course) return res.status(404).json({ success: false, message: 'Course not found' });

    if (instructorId) {
      const instructor = await prisma.instructor.findUnique({ where: { id: instructorId } });
      if (!instructor) return res.status(404).json({ success: false, message: 'Instructor not found' });
    }

    // Auto-generate section code
    const sectionCode = `${course.code}-${name}`;

    // Check for duplicate section code
    const existingCode = await prisma.section.findUnique({
      where: { sectionCode },
    });
    if (existingCode) {
      return res.status(400).json({ success: false, message: `Section code "${sectionCode}" already exists` });
    }

    const existing = await prisma.section.findFirst({
      where: { courseId, name, semesterId: semesterId || null },
    });
    if (existing) {
      return res.status(400).json({ success: false, message: `Section "${name}" already exists for this course` });
    }

    // Validate schedules for conflicts if provided
    if (schedules && schedules.length > 0) {
      const conflicts = await checkScheduleConflicts(instructorId, schedules, null, semesterId);
      if (conflicts.length > 0) {
        return res.status(400).json({
          success: false,
          message: 'Schedule conflicts detected',
          conflicts
        });
      }
    }

    const section = await prisma.section.create({
      data: {
        id: crypto.randomUUID(),
        courseId,
        name,
        sectionCode,
        instructorId: instructorId || null,
        semesterId: semesterId || null,
        departmentId: departmentId || null,
        maxStudents: maxStudents || 40,
        roomNumber: roomNumber || null,
        updatedAt: new Date(),
        schedules: schedules ? {
          create: schedules.map(s => ({
            id: crypto.randomUUID(),
            dayOfWeek: s.dayOfWeek,
            startTime: s.startTime,
            endTime: s.endTime,
          }))
        } : undefined,
      },
      include: {
        course: { select: { code: true, title: true } },
        instructor: { include: { user: { select: { name: true } } } },
        department: { select: { name: true } },
        schedules: true,
        _count: { select: { enrollments: true } },
      },
    });

    return res.status(201).json({ success: true, data: section });
  } catch (error) {
    console.error('Create section error:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ─── GET SECTIONS (by course or all) ─────────────────────────
const getSections = async (req, res) => {
  try {
    const { courseId, semesterId, instructorId, departmentId, search } = req.query;
    const where = {};
    if (courseId) where.courseId = courseId;
    if (semesterId) where.semesterId = semesterId;
    if (instructorId) where.instructorId = instructorId;
    if (departmentId) where.departmentId = departmentId;

    // Search functionality
    if (search) {
      where.OR = [
        { sectionCode: { contains: search, mode: 'insensitive' } },
        { name: { contains: search, mode: 'insensitive' } },
        { course: { code: { contains: search, mode: 'insensitive' } } },
        { course: { title: { contains: search, mode: 'insensitive' } } },
        { instructor: { user: { name: { contains: search, mode: 'insensitive' } } } },
      ];
    }

    const sections = await prisma.section.findMany({
      where,
      include: {
        course: { select: { id: true, code: true, title: true, credits: true } },
        instructor: { include: { user: { select: { name: true } } } },
        department: { select: { id: true, name: true } },
        schedules: true,
        _count: { select: { enrollments: true } },
      },
      orderBy: [{ course: { code: 'asc' } }, { name: 'asc' }],
    });

    const data = sections.map((s) => ({
      id: s.id,
      name: s.name,
      sectionCode: s.sectionCode,
      courseId: s.courseId,
      courseCode: s.course.code,
      courseTitle: s.course.title,
      credits: s.course.credits,
      instructor: s.instructor?.user?.name ?? 'Unassigned',
      instructorId: s.instructorId,
      department: s.department?.name ?? null,
      departmentId: s.departmentId,
      semesterId: s.semesterId,
      maxStudents: s.maxStudents,
      roomNumber: s.roomNumber,
      enrolledCount: s._count.enrollments,
      capacity: `${s._count.enrollments}/${s.maxStudents}`,
      utilization: Math.round((s._count.enrollments / s.maxStudents) * 100),
      schedules: s.schedules,
    }));

    return res.status(200).json({ success: true, data });
  } catch (error) {
    console.error('Get sections error:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ─── SECTION OPTIMIZATION ANALYSIS (real data) ───────────────
const timeToMinutes = (value) => {
  const [hours, minutes] = String(value || '0:0').split(':').map(Number);
  return (Number.isFinite(hours) ? hours : 0) * 60 + (Number.isFinite(minutes) ? minutes : 0);
};

const intervalsOverlap = (a, b) =>
  a.dayOfWeek === b.dayOfWeek &&
  timeToMinutes(a.startTime) < timeToMinutes(b.endTime) &&
  timeToMinutes(b.startTime) < timeToMinutes(a.endTime);

const getOptimizationAnalysis = async (req, res) => {
  try {
    const { semesterId, departmentId } = req.query;
    const where = {};
    if (semesterId) where.semesterId = semesterId;
    if (departmentId) where.departmentId = departmentId;

    const [sections, maxWeeklyHours] = await Promise.all([
      prisma.section.findMany({
        where,
        include: {
          course: { select: { id: true, code: true, title: true, credits: true } },
          instructor: { include: { user: { select: { name: true } } } },
          department: { select: { id: true, name: true } },
          schedules: true,
          _count: { select: { enrollments: true } },
        },
        orderBy: [{ course: { code: 'asc' } }, { name: 'asc' }],
      }),
      getNumberSetting('academic.maxInstructorWeeklyHours'),
    ]);

    const overcrowdedSections = [];
    const underfilledSections = [];
    let optimizedSections = 0;
    let totalUtilization = 0;

    for (const section of sections) {
      const enrolled = section._count.enrollments;
      const capacity = section.maxStudents;
      const utilization = capacity > 0 ? Math.round((enrolled / capacity) * 1000) / 10 : 0;
      totalUtilization += utilization;

      const sibling = sections.find(
        (candidate) =>
          candidate.id !== section.id &&
          candidate.courseId === section.courseId &&
          candidate._count.enrollments < candidate.maxStudents
      );

      const base = {
        id: section.id,
        sectionCode: section.sectionCode,
        courseCode: section.course.code,
        courseTitle: section.course.title,
        instructor: section.instructor?.user?.name || 'Unassigned',
        department: section.department?.name || null,
        enrolled,
        capacity,
        utilization,
      };

      if (enrolled > capacity) {
        overcrowdedSections.push({
          ...base,
          recommendations: [
            sibling
              ? {
                  type: 'move_students',
                  description: `Move ${enrolled - capacity} student(s) to ${sibling.sectionCode}.`,
                  impact: 'Resolves overcrowding without adding a section.',
                }
              : {
                  type: 'open_section',
                  description: 'Open an additional section for this course.',
                  impact: 'Restores the configured section capacity.',
                },
          ],
        });
      } else if (utilization < 50) {
        underfilledSections.push({
          ...base,
          recommendations: [
            sibling
              ? {
                  type: 'merge_sections',
                  description: `Consider merging with ${sibling.sectionCode}.`,
                  impact: 'Improves room and instructor utilization.',
                }
              : {
                  type: 'review_demand',
                  description: 'Review demand before scheduling this section again.',
                  impact: 'Avoids running a severely underfilled section.',
                },
          ],
        });
      } else {
        optimizedSections += 1;
      }
    }

    // Instructor workload from real schedule meeting times.
    const workloadByInstructor = new Map();
    for (const section of sections) {
      if (!section.instructorId) continue;
      const name = section.instructor?.user?.name || 'Unassigned';
      if (!workloadByInstructor.has(section.instructorId)) {
        workloadByInstructor.set(section.instructorId, {
          instructorId: section.instructorId,
          instructorName: name,
          totalHours: 0,
          maxHours: maxWeeklyHours,
          sections: [],
        });
      }
      const workload = workloadByInstructor.get(section.instructorId);
      workload.sections.push(section.sectionCode);
      for (const schedule of section.schedules) {
        workload.totalHours += (timeToMinutes(schedule.endTime) - timeToMinutes(schedule.startTime)) / 60;
      }
    }

    const instructorWorkload = [...workloadByInstructor.values()]
      .map((workload) => ({
        ...workload,
        totalHours: Math.round(workload.totalHours * 10) / 10,
        status: workload.totalHours > maxWeeklyHours ? 'overloaded' : 'ok',
        recommendations:
          workload.totalHours > maxWeeklyHours
            ? [{
                type: 'reassign_section',
                description: `Reassign at least ${Math.ceil(workload.totalHours - maxWeeklyHours)} contact hour(s) to another instructor.`,
                impact: 'Brings the workload within policy.',
              }]
            : [],
      }))
      .filter((workload) => workload.status === 'overloaded');

    // Schedule conflicts for instructors and rooms.
    const scheduleConflicts = [];
    for (let i = 0; i < sections.length; i += 1) {
      for (let j = i + 1; j < sections.length; j += 1) {
        const first = sections[i];
        const second = sections[j];
        for (const a of first.schedules) {
          for (const b of second.schedules) {
            if (!intervalsOverlap(a, b)) continue;

            if (first.instructorId && first.instructorId === second.instructorId) {
              scheduleConflicts.push({
                section1: first.sectionCode,
                section2: second.sectionCode,
                instructor: first.instructor?.user?.name || 'Unassigned',
                time: `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][a.dayOfWeek]} ${a.startTime}-${a.endTime}`,
                type: 'instructor_conflict',
                resolution: 'Move one of the sections to a non-overlapping time.',
              });
            }

            if (first.roomNumber && first.roomNumber === second.roomNumber) {
              scheduleConflicts.push({
                section1: first.sectionCode,
                section2: second.sectionCode,
                instructor: 'Room',
                time: `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][a.dayOfWeek]} ${a.startTime}-${a.endTime}`,
                type: 'room_conflict',
                resolution: `Assign one section to a different room than ${first.roomNumber}.`,
              });
            }
          }
        }
      }
    }

    const issuesFound =
      overcrowdedSections.length +
      underfilledSections.length +
      instructorWorkload.length +
      scheduleConflicts.length;

    return res.status(200).json({
      success: true,
      data: {
        overcrowdedSections,
        underfilledSections,
        instructorWorkload,
        scheduleConflicts,
        summary: {
          totalSections: sections.length,
          optimizedSections,
          issuesFound,
          averageUtilization: sections.length
            ? Math.round((totalUtilization / sections.length) * 10) / 10
            : 0,
          maxInstructorWeeklyHours: maxWeeklyHours,
        },
      },
    });
  } catch (error) {
    console.error('Optimization analysis error:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ─── GET SINGLE SECTION WITH STUDENTS ────────────────────────
// Roster access: assigned instructor, REGISTRAR, or ADMIN only. Students
// use /my-enrollments for their own records. The DTO never includes
// payment data (financial status belongs to finance endpoints, F-14).
const getSection = async (req, res) => {
  try {
    const { id } = req.params;

    if (req.user.role === 'STUDENT') {
      return res.status(403).json({ success: false, message: 'Not authorized for this section' });
    }

    const section = await prisma.section.findUnique({
      where: { id },
      include: {
        course: { select: { id: true, code: true, title: true, credits: true } },
        instructor: { include: { user: { select: { name: true, institutionalEmail: true } } } },
        enrollments: {
          include: {
            student: {
              select: {
                id: true,
                userId: true,
                studentId: true,
                user: { select: { id: true, name: true, institutionalEmail: true } },
                department: { select: { id: true, name: true } },
                program: { select: { id: true, name: true } },
              },
            },
          },
        },
      },
    });

    if (!section) return res.status(404).json({ success: false, message: 'Section not found' });

    if (req.user.role === 'INSTRUCTOR') {
      const { instructorTeachesSection } = require('../services/authorization.service');
      const { allowed } = await instructorTeachesSection(req.user.id, section);
      if (!allowed) return res.status(403).json({ success: false, message: 'Not authorized for this section' });
    }

    const { enrollments, ...sectionFields } = section;
    const data = {
      ...sectionFields,
      enrollments: (enrollments || []).map((e) => ({
        id: e.id,
        studentId: e.studentId,
        sectionId: e.sectionId,
        status: e.status,
        grade: e.grade ?? null,
        letterGrade: e.letterGrade ?? null,
        enrolledAt: e.enrolledAt,
        student: e.student
          ? {
              id: e.student.id,
              userId: e.student.userId,
              studentId: e.student.studentId,
              name: e.student.user?.name ?? null,
              institutionalEmail: e.student.user?.institutionalEmail ?? null,
              department: e.student.department ?? null,
              program: e.student.program ?? null,
            }
          : null,
      })),
    };

    return res.status(200).json({ success: true, data });
  } catch (error) {
    console.error('Get section error:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ─── UPDATE SECTION ───────────────────────────────────────────
const updateSection = async (req, res) => {
  try {
    const { id } = req.params;
    const { instructorId, maxStudents, name } = req.body;

    if (instructorId) {
      const instructor = await prisma.instructor.findUnique({ where: { id: instructorId } });
      if (!instructor) return res.status(404).json({ success: false, message: 'Instructor not found' });
    }

    const section = await prisma.section.update({
      where: { id },
      data: {
        ...(name !== undefined && { name }),
        ...(instructorId !== undefined && { instructorId: instructorId || null }),
        ...(maxStudents !== undefined && { maxStudents }),
        updatedAt: new Date(),
      },
      include: {
        course: { select: { code: true, title: true } },
        instructor: { include: { user: { select: { name: true } } } },
      },
    });

    return res.status(200).json({ success: true, data: section });
  } catch (error) {
    console.error('Update section error:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ─── DELETE SECTION ───────────────────────────────────────────
const deleteSection = async (req, res) => {
  try {
    const { id } = req.params;
    const count = await prisma.sectionEnrollment.count({ where: { sectionId: id } });
    if (count > 0) {
      return res.status(400).json({ success: false, message: 'Cannot delete section with enrolled students' });
    }
    await prisma.section.delete({ where: { id } });
    return res.status(200).json({ success: true, message: 'Section deleted' });
  } catch (error) {
    console.error('Delete section error:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ─── ENROLL STUDENT IN SECTION ────────────────────────────────
const enrollInSection = async (req, res) => {
  try {
    const { studentId, sectionId } = req.body;

    if (!studentId || !sectionId) {
      return res.status(400).json({ success: false, message: 'studentId and sectionId are required' });
    }

    const section = await prisma.section.findUnique({
      where: { id: sectionId },
      include: { _count: { select: { enrollments: true } } },
    });
    if (!section) return res.status(404).json({ success: false, message: 'Section not found' });

    if (section._count.enrollments >= section.maxStudents) {
      return res.status(400).json({ success: false, message: 'Section is full' });
    }

    const student = await prisma.student.findUnique({ where: { id: studentId } });
    if (!student) return res.status(404).json({ success: false, message: 'Student not found' });

    const existing = await prisma.sectionEnrollment.findUnique({
      where: { studentId_sectionId: { studentId, sectionId } },
    });
    if (existing) {
      return res.status(400).json({ success: false, message: 'Student already enrolled in this section' });
    }

    const enrollment = await prisma.sectionEnrollment.create({
      data: {
        id: crypto.randomUUID(),
        studentId,
        sectionId,
      },
      include: {
        student: { include: { user: { select: { name: true } } } },
        section: { include: { course: { select: { code: true, title: true } } } },
      },
    });

    return res.status(201).json({ success: true, data: enrollment });
  } catch (error) {
    console.error('Enroll in section error:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ─── ASSIGN GRADE IN SECTION ──────────────────────────────────
const assignGrade = async (req, res) => {
  try {
    const { sectionId, studentId } = req.params;
    const { grade, letterGrade } = req.body;

    if (letterGrade && !isValidLetterGrade(letterGrade)) {
      return res.status(400).json({
        success: false,
        message: `Invalid grade. Valid grades: ${Object.keys(GRADE_POINTS).join(', ')}`,
      });
    }
    if (grade !== undefined && (Number.isNaN(Number(grade)) || Number(grade) < 0 || Number(grade) > 100)) {
      return res.status(400).json({
        success: false,
        message: 'Grade score must be a number between 0 and 100.',
      });
    }

    const section = await prisma.section.findUnique({
      where: { id: sectionId },
      select: {
        id: true,
        courseId: true,
        semesterId: true,
        instructorId: true,
        course: { select: { code: true } },
      },
    });
    if (!section) {
      return res.status(404).json({ success: false, message: 'Section not found' });
    }

    // Instructors can only grade their own sections
    if (req.user.role === 'INSTRUCTOR') {
      const instructor = await prisma.instructor.findUnique({ where: { userId: req.user.id } });
      if (!instructor || section.instructorId !== instructor.id) {
        return res.status(403).json({ success: false, message: 'Not authorized for this section' });
      }
    }

    // Ensure student is enrolled in this section
    const existing = await prisma.sectionEnrollment.findUnique({
      where: { studentId_sectionId: { studentId, sectionId } },
      include: { student: { select: { userId: true } } },
    });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Student is not enrolled in this section' });
    }

    const result = await applyFinalGrade({
      studentId,
      courseId: section.courseId,
      semesterId: section.semesterId,
      sectionId: section.id,
      score: grade !== undefined ? parseFloat(grade) : undefined,
      letterGrade: letterGrade || undefined,
    });

    // Immutable audit trail for every grade write (old and new values).
    await prisma.auditLog.create({
      data: {
        id: crypto.randomUUID(),
        userId: req.user.id,
        action: 'ASSIGN_SECTION_GRADE',
        resource: 'Grade',
        details: {
          sectionId,
          studentId,
          courseId: section.courseId,
          semesterId: section.semesterId,
          oldScore: existing.grade ?? null,
          oldLetterGrade: existing.letterGrade ?? null,
          newScore: result.score,
          newLetterGrade: result.letterGrade,
        },
      },
    });

    if (existing.student?.userId) {
      await sendNotification(
        existing.student.userId,
        result.passed ? 'Grade Posted' : 'Grade Posted — Review Required',
        `Your final grade for ${section.course?.code || 'a course'} is ${result.letterGrade || result.score}. Your CGPA is now ${Number(result.cgpa || 0).toFixed(2)}.`,
        result.passed ? 'SUCCESS' : 'WARNING',
        { link: '/dashboard' },
      );
    }

    return res.status(200).json({
      success: true,
      data: {
        sectionId,
        studentId,
        grade: result.score,
        letterGrade: result.letterGrade,
        status: result.status,
        newGPA: result.cgpa,
        earnedCredits: result.earnedCredits,
      },
      message: `Grade ${result.letterGrade || result.score} saved. CGPA updated to ${result.cgpa}`,
    });
  } catch (error) {
    console.error('Assign grade error:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ─── GET MY STUDENTS (instructor) ────────────────────────────
const getMyStudents = async (req, res) => {
  try {
    const enrollments = await prisma.sectionEnrollment.findMany({
      where: {
        section: {
          instructor: { userId: req.user.id },
        },
      },
      include: {
        section: {
          include: {
            course: { select: { id: true, code: true, title: true, credits: true } },
          },
        },
        student: {
          include: {
            user: { select: { id: true, name: true, institutionalEmail: true } },
            department: { select: { id: true, name: true } },
            program: { select: { id: true, name: true } },
            // No studentPayments: instructors do not receive payment status.
          },
        },
      },
      orderBy: [{ section: { course: { code: 'asc' } } }, { section: { name: 'asc' } }, { student: { studentId: 'asc' } }],
    });

    const data = enrollments.map((e) => ({
      enrollmentId: e.id,
      sectionId: e.sectionId,
      sectionName: e.section?.name,
      courseId: e.section?.course?.id,
      courseCode: e.section?.course?.code,
      courseTitle: e.section?.course?.title,
      courseCredits: e.section?.course?.credits,
      status: e.status,
      grade: e.grade,
      letterGrade: e.letterGrade,
      enrolledAt: e.enrolledAt,
      student: {
        id: e.student?.id,
        userId: e.student?.userId,
        name: e.student?.user?.name,
        institutionalEmail: e.student?.user?.institutionalEmail,
        studentId: e.student?.studentId,
        cumulativeGPA: e.student?.cumulativeGPA,
        photoUrl: e.student?.photoUrl,
        department: e.student?.department,
        program: e.student?.program,
        // latestPayment intentionally omitted: payment status is restricted
        // to finance/registrar endpoints (see AUTHORIZATION_MATRIX.md).
      },
    }));

    return res.status(200).json({ success: true, data });
  } catch (error) {
    console.error('Get my students error:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ─── GET MY SECTIONS (instructor) ────────────────────────────
const getMySections = async (req, res) => {
  try {
    const instructor = await prisma.instructor.findUnique({ where: { userId: req.user.id } });
    if (!instructor) return res.status(404).json({ success: false, message: 'Instructor profile not found' });

    const sections = await prisma.section.findMany({
      where: { instructorId: instructor.id },
      include: {
        course: { select: { id: true, code: true, title: true, credits: true } },
        _count: { select: { enrollments: true } },
      },
      orderBy: [{ course: { code: 'asc' } }, { name: 'asc' }],
    });

    return res.status(200).json({ success: true, data: sections });
  } catch (error) {
    console.error('Get my sections error:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ─── GET MY SECTION ENROLLMENTS (student) ────────────────────
const getMyEnrollments = async (req, res) => {
  try {
    const student = await prisma.student.findUnique({ where: { userId: req.user.id } });
    if (!student) return res.status(404).json({ success: false, message: 'Student profile not found' });

    const enrollments = await prisma.sectionEnrollment.findMany({
      where: { studentId: student.id },
      include: {
        section: {
          include: {
            course: { select: { id: true, code: true, title: true, credits: true } },
            instructor: { include: { user: { select: { name: true } } } },
          },
        },
      },
      orderBy: { enrolledAt: 'desc' },
    });

    return res.status(200).json({ success: true, data: enrollments });
  } catch (error) {
    console.error('Get my enrollments error:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ─── SMART ASSIGN STUDENTS ────────────────────────────────────
const smartAssign = async (req, res) => {
  try {
    const { id } = req.params;
    const { criteria } = req.body;

    const result = await smartAssignStudents(id, criteria || {});
    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    console.error('Smart assign error:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ─── BULK ASSIGN STUDENTS ──────────────────────────────────────
const bulkAssignStudents = async (req, res) => {
  try {
    const { assignments } = req.body; // [{ studentId, sectionId }, ...]

    const results = [];
    for (const assignment of assignments) {
      try {
        const enrollment = await prisma.sectionEnrollment.create({
          data: {
            id: crypto.randomUUID(),
            studentId: assignment.studentId,
            sectionId: assignment.sectionId,
          },
          include: {
            student: { include: { user: { select: { name: true } } } },
            section: { include: { course: { select: { code: true } } } },
          },
        });
        results.push({ success: true, data: enrollment });
      } catch (error) {
        results.push({ success: false, error: error.message, assignment });
      }
    }

    return res.status(200).json({ success: true, data: results });
  } catch (error) {
    console.error('Bulk assign error:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ─── GET SECTION SUGGESTIONS FOR STUDENT ──────────────────────
const getSectionSuggestions = async (req, res) => {
  try {
    const { id } = req.params;
    const { studentId } = req.query;

    const section = await prisma.section.findUnique({
      where: { id },
      include: { course: true, department: true },
    });

    if (!section) return res.status(404).json({ success: false, message: 'Section not found' });

    const student = await prisma.student.findUnique({
      where: { id: studentId },
      include: { department: true, program: true },
    });

    if (!student) return res.status(404).json({ success: false, message: 'Student not found' });

    // Students may only request suggestions for their own profile; staff
    // (registrar/admin/instructor workflows) may query any student.
    if (req.user.role === 'STUDENT' && student.userId !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Not authorized for this student' });
    }

    // Calculate match score based on department, program, etc.
    let score = 0;
    if (section.departmentId === student.departmentId) score += 30;
    if (section.course.departmentId === student.departmentId) score += 20;
    // Add more scoring logic as needed

    const suggestions = {
      sectionId: id,
      matchScore: score,
      reasons: [],
    };

    if (section.departmentId === student.departmentId) {
      suggestions.reasons.push('Same department');
    }

    return res.status(200).json({ success: true, data: suggestions });
  } catch (error) {
    console.error('Get suggestions error:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ─── VALIDATE SECTION CONFIGURATION ───────────────────────────
const validateSection = async (req, res) => {
  try {
    const { instructorId, schedules, semesterId, excludeSectionId } = req.body;

    // Instructors may only validate their own timetable.
    if (req.user.role === 'INSTRUCTOR') {
      const { getInstructorForUser } = require('../services/authorization.service');
      const instructor = await getInstructorForUser(req.user.id);
      if (!instructor || instructorId !== instructor.id) {
        return res.status(403).json({ success: false, message: 'Not authorized for this instructor' });
      }
    }

    const conflicts = await checkScheduleConflicts(instructorId, schedules, excludeSectionId, semesterId);

    return res.status(200).json({
      success: true,
      data: {
        isValid: conflicts.length === 0,
        conflicts,
      },
    });
  } catch (error) {
    console.error('Validate section error:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = {
  createSection,
  getSections,
  getOptimizationAnalysis,
  getSection,
  updateSection,
  deleteSection,
  enrollInSection,
  assignGrade,
  getMyStudents,
  getMySections,
  getMyEnrollments,
  smartAssign,
  bulkAssignStudents,
  getSectionSuggestions,
  validateSection,
};
