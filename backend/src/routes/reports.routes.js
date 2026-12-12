const express = require('express');
const router = express.Router();
const { authenticateToken, authorizeRoles } = require('../middleware/auth.middleware');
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

router.get('/summary', getReportSummary);
router.get('/enrollments', getEnrollmentReport);
router.get('/students', getStudentReport);
router.get('/admissions', getAdmissionsReport);
router.get('/finance', getFinanceReport);
router.get('/grades', getGradesReport);

module.exports = router;
