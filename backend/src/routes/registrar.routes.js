const express = require('express');
const router = express.Router();
const {
  openSemesterRegistration,
  closeSemesterRegistration,
  createFeeStructure,
  generateInvoice,
  recordPayment,
  verifyPaymentProof,
  reversePaymentProof,
  getPendingRegistrations,
  updateRegistrationStatus,
  approveRegistrationWithCourses,
  submitApplication,
  getApplications,
  processApplication,
  getStudents,
  getUnpaidStudents,
  getDashboardStats,
  progressStudentHandler,
  graduateStudentHandler,
  checkGraduationHandler,
  bulkProgressHandler,
} = require('../controllers/registrar.controller');
const {
  downloadStudentAcademicRecordDocument,
  downloadStudentTranscriptDocument,
  downloadRegistrationSlipDocument,
  downloadAdmissionLetterDocument,
} = require('../controllers/document.controller');
const {
  getRegistrarPermissionConfig,
  updateRegistrarPermissionConfig,
  assignRegistrarRole,
} = require('../controllers/registrarAccess.controller');
const {
  issueWarning,
  listWarnings,
  resolveWarning,
} = require('../controllers/warning.controller');
const {
  recordExitExam,
  listExitExamRecords,
} = require('../controllers/exitExam.controller');
const { getStudentDeficiencies, listDeficiencyReports } = require('../controllers/deficiency.controller');
const {
  listLateRegistrationRequests,
  reviewLateRegistrationRequest,
  listCourseChangeRequests,
  reviewCourseChangeRequest,
} = require('../controllers/registrationRequest.controller');
const {
  listTransfers,
  getTransfer,
  reviewTransferCurrentDepartment,
  reviewTransferReceivingDepartment,
  getTransferEquivalencyCandidates,
  evaluateTransferEquivalencies,
  decideTransfer,
  finalizeTransfer,
  listWithdrawals,
  getWithdrawal,
  reviewWithdrawalDepartment,
  reviewWithdrawalClearance,
  decideWithdrawal,
  listReadmissions,
  getReadmission,
  verifyReadmission,
  reviewReadmissionDepartment,
  reviewReadmissionClearance,
  decideReadmission,
} = require('../controllers/academicRequest.controller');
const { authenticateToken: protect, authorizeRoles } = require('../middleware/auth.middleware');
const { allowRoles } = require('../middleware/role.middleware');
const {
  requireRegistrarPermission,
  requireRegistrationDecisionPermission,
  requireAdmissionsDecisionPermission,
} = require('../middleware/registrarPermission.middleware');
const upload = require('../utils/upload');

// Public routes (admissions)
router.post('/admissions/apply', upload.fields([
  { name: 'photo', maxCount: 1 },
  { name: 'transcript', maxCount: 1 },
  { name: 'idDocument', maxCount: 1 }
]), submitApplication);

// Protected routes
router.use(protect);

// Registrar/Admin only routes
router.use(allowRoles('REGISTRAR', 'ADMIN'));

// Registrar access configuration (admin-managed)
router.get('/permissions', getRegistrarPermissionConfig);
router.put('/permissions', authorizeRoles('ADMIN'), updateRegistrarPermissionConfig);
router.put('/users/:userId/registrar-role', authorizeRoles('ADMIN'), assignRegistrarRole);

// Dashboard
router.get('/dashboard/stats', requireRegistrarPermission('dashboard.view'), getDashboardStats);

// Semester management — static paths before parameterized ones
router.put('/semesters/close-registration', requireRegistrarPermission('semesters.manage'), closeSemesterRegistration);
router.put('/semesters/:id/open-registration', requireRegistrarPermission('semesters.manage'), openSemesterRegistration);

// Fee management
router.post('/fee-structures', requireRegistrarPermission('finance.manage'), createFeeStructure);
router.post('/invoices/generate', requireRegistrarPermission('finance.manage'), generateInvoice);
router.post('/payments', requireRegistrarPermission('finance.manage'), recordPayment);
router.put('/payments/:id/verify', requireRegistrarPermission('finance.manage'), verifyPaymentProof);
router.post('/payments/:id/reverse', requireRegistrarPermission('finance.manage'), reversePaymentProof);

// Registration management
router.get('/registrations/pending', requireRegistrarPermission('registrations.view'), getPendingRegistrations);
router.get('/registrations/:id/slip/document', requireRegistrarPermission('documents.download'), downloadRegistrationSlipDocument);
router.put('/registrations/:id/approve', requireRegistrarPermission('registrations.approve'), approveRegistrationWithCourses);
router.put('/registrations/:id/status', requireRegistrationDecisionPermission, updateRegistrationStatus);

// Admissions management
router.get('/admissions', requireRegistrarPermission('admissions.view'), getApplications);
router.get('/admissions/:id/letter/document', requireRegistrarPermission('documents.download'), downloadAdmissionLetterDocument);
router.put('/admissions/:id/process', requireAdmissionsDecisionPermission, processApplication);

// Students — static paths MUST come before parameterized ones
router.get('/students', requireRegistrarPermission('students.view'), getStudents);
router.get('/students/unpaid', requireRegistrarPermission('finance.view'), getUnpaidStudents);
router.post('/students/bulk-progress', requireRegistrarPermission('students.progress'), bulkProgressHandler);

// Academic warnings
router.get('/warnings', requireRegistrarPermission('students.view'), listWarnings);
router.post('/warnings', requireRegistrarPermission('students.progress'), issueWarning);
router.put('/warnings/:id/resolve', requireRegistrarPermission('students.progress'), resolveWarning);

// Exit exams
router.get('/exit-exams', requireRegistrarPermission('students.view'), listExitExamRecords);
router.post('/exit-exams', requireRegistrarPermission('students.progress'), recordExitExam);

// Deficiencies (read-only academic reports)
router.get('/deficiencies', requireRegistrarPermission('students.view'), listDeficiencyReports);

// Late registration requests
router.get('/late-registration-requests', requireRegistrarPermission('registrations.view'), listLateRegistrationRequests);
router.put('/late-registration-requests/:id/review', requireRegistrarPermission('registrations.approve'), reviewLateRegistrationRequest);

// Course add/drop requests
router.get('/course-change-requests', requireRegistrarPermission('registrations.view'), listCourseChangeRequests);
router.put('/course-change-requests/:id/review', requireRegistrarPermission('registrations.approve'), reviewCourseChangeRequest);

// Department transfers
router.get('/transfers', requireRegistrarPermission('transfers.view'), listTransfers);
router.get('/transfers/:id', requireRegistrarPermission('transfers.view'), getTransfer);
router.put('/transfers/:id/current-department-review', requireRegistrarPermission('transfers.review'), reviewTransferCurrentDepartment);
router.put('/transfers/:id/receiving-department-review', requireRegistrarPermission('transfers.review'), reviewTransferReceivingDepartment);
router.get('/transfers/:id/equivalency-candidates', requireRegistrarPermission('transfers.evaluate'), getTransferEquivalencyCandidates);
router.put('/transfers/:id/equivalencies', requireRegistrarPermission('transfers.evaluate'), evaluateTransferEquivalencies);
router.put('/transfers/:id/decision', requireRegistrarPermission('transfers.approve'), decideTransfer);
router.put('/transfers/:id/finalize', requireRegistrarPermission('transfers.finalize'), finalizeTransfer);

// Withdrawals
router.get('/withdrawals', requireRegistrarPermission('withdrawals.view'), listWithdrawals);
router.get('/withdrawals/:id', requireRegistrarPermission('withdrawals.view'), getWithdrawal);
router.put('/withdrawals/:id/department-review', requireRegistrarPermission('withdrawals.review'), reviewWithdrawalDepartment);
router.put('/withdrawals/:id/clearance', requireRegistrarPermission('finance.clearance'), reviewWithdrawalClearance);
router.put('/withdrawals/:id/decision', requireRegistrarPermission('withdrawals.approve'), decideWithdrawal);

// Readmissions
router.get('/readmissions', requireRegistrarPermission('readmissions.view'), listReadmissions);
router.get('/readmissions/:id', requireRegistrarPermission('readmissions.view'), getReadmission);
router.put('/readmissions/:id/verify-records', requireRegistrarPermission('readmissions.review'), verifyReadmission);
router.put('/readmissions/:id/department-review', requireRegistrarPermission('readmissions.review'), reviewReadmissionDepartment);
router.put('/readmissions/:id/clearance', requireRegistrarPermission('finance.clearance'), reviewReadmissionClearance);
router.put('/readmissions/:id/decision', requireRegistrarPermission('readmissions.approve'), decideReadmission);

// Lifecycle management (parameterized — must be after static routes above)
router.post('/students/:studentId/progress', requireRegistrarPermission('students.progress'), progressStudentHandler);
router.post('/students/:studentId/graduate', requireRegistrarPermission('students.graduate'), graduateStudentHandler);
router.get('/students/:studentId/graduation-check', requireRegistrarPermission('students.view'), checkGraduationHandler);
router.get('/students/:studentId/deficiencies', requireRegistrarPermission('students.view'), getStudentDeficiencies);
router.get('/students/:studentId/academic-record/document', requireRegistrarPermission('documents.download'), downloadStudentAcademicRecordDocument);
router.get('/students/:studentId/transcript/document', requireRegistrarPermission('documents.download'), downloadStudentTranscriptDocument);

module.exports = router;
