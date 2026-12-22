const express = require('express');
const router = express.Router();
const { authenticateToken: protect } = require('../middleware/auth.middleware');
const { allowRoles, isDepartmentHead } = require('../middleware/role.middleware');
const {
  getMyDepartment,
  getDepartmentInstructors,
  getDepartmentCourses,
  assignInstructorToCourse,
  getUnassignedCourses,
  getInstructorWorkload,
  promoteToDepartmentHead,
} = require('../controllers/departmentHead.controller');

// All routes require authentication
router.use(protect);

// Department-head routes: INSTRUCTOR must actually head a department
// (Department.headId); ADMIN bypasses for oversight. Controllers keep
// their own headId scoping as defense in depth.
router.get('/my-department', isDepartmentHead, getMyDepartment);
router.get('/instructors', isDepartmentHead, getDepartmentInstructors);
router.get('/courses', isDepartmentHead, getDepartmentCourses);
router.get('/courses/unassigned', isDepartmentHead, getUnassignedCourses);
router.post('/courses/:courseId/assign', isDepartmentHead, assignInstructorToCourse);
router.get('/instructors/workload', isDepartmentHead, getInstructorWorkload);
router.put('/promote/:instructorId', allowRoles('ADMIN'), promoteToDepartmentHead);

module.exports = router;