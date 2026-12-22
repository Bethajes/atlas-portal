const express = require('express');
const router = express.Router();
const { authenticateToken, authorizeRoles } = require('../middleware/auth.middleware');
const requireAdminRole = require('../middleware/adminRole.middleware');
const {
  createDepartment,
  getDepartments,
  getDeletedDepartments,
  restoreDepartment,
  updateDepartment,
  deleteDepartment,
  createProgram,
  getPrograms,
  getDeletedPrograms,
  restoreProgram,
  updateProgram,
  deleteProgram,
  getAuditLogs,
  updateStudentAdmin,
  deleteStudentAdmin,
} = require('../controllers/adminAcademic.controller');
const { getAnalytics } = require('../controllers/analytics.controller');

// Router-level: ADMIN with a missing/unrecognized adminRole is denied
// everywhere (fail closed, F-30). Per-route minima below refine further:
// structure mutations require STAFF+, destructive/restore/audit actions
// require SUPER_ADMIN.
router.use(authenticateToken, authorizeRoles('ADMIN'), requireAdminRole('REGISTRAR_ADMIN'));

// Departments
router.post('/departments', requireAdminRole('STAFF'), createDepartment);
router.get('/departments', getDepartments);
router.get('/departments/deleted', requireAdminRole('SUPER_ADMIN'), getDeletedDepartments);
router.put('/departments/:id/restore', requireAdminRole('SUPER_ADMIN'), restoreDepartment);
router.put('/departments/:id', requireAdminRole('STAFF'), updateDepartment);
router.delete('/departments/:id', requireAdminRole('SUPER_ADMIN'), deleteDepartment);

// Programs
router.post('/programs', requireAdminRole('STAFF'), createProgram);
router.get('/programs', getPrograms);
router.get('/programs/deleted', requireAdminRole('SUPER_ADMIN'), getDeletedPrograms);
router.put('/programs/:id/restore', requireAdminRole('SUPER_ADMIN'), restoreProgram);
router.put('/programs/:id', requireAdminRole('STAFF'), updateProgram);
router.delete('/programs/:id', requireAdminRole('SUPER_ADMIN'), deleteProgram);

// Students (admin maintenance)
router.put('/students/:id', requireAdminRole('STAFF'), updateStudentAdmin);
router.delete('/students/:id', requireAdminRole('SUPER_ADMIN'), deleteStudentAdmin);

// Audit
router.get('/audit-logs', requireAdminRole('SUPER_ADMIN'), getAuditLogs);

// Analytics
router.get('/analytics', getAnalytics);

module.exports = router;
