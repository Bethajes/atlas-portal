const express = require('express');
const router = express.Router();
const { authenticateToken, authorizeRoles } = require('../middleware/auth.middleware');
const { requireRegistrarPermission } = require('../middleware/registrarPermission.middleware');
const {
  getReportSummary,
  getEnrollmentReport,
  getStudentReport,
  getAdmissionsReport,
  getFinanceReport,
  getGradesReport,
} = require('../controllers/reports.controller');

router.use(authenticateToken);
router.use(authorizeRoles('ADMIN', 'REGISTRAR'));

// Per-report granular permissions (F-31): role alone is not sufficient.
// ADMIN passes every check in requireRegistrarPermission.
router.get('/summary', requireRegistrarPermission('dashboard.view'), getReportSummary);
router.get('/enrollments', requireRegistrarPermission('registrations.view'), getEnrollmentReport);
router.get('/students', requireRegistrarPermission('students.view'), getStudentReport);
router.get('/admissions', requireRegistrarPermission('admissions.view'), getAdmissionsReport);
router.get('/finance', requireRegistrarPermission('finance.view'), getFinanceReport);
router.get('/grades', requireRegistrarPermission('students.view'), getGradesReport);

module.exports = router;
