const express = require('express');
const router = express.Router();
const { authenticateToken, authorizeRoles } = require('../middleware/auth.middleware');
const {
  getMinistryReadiness,
  getIntegrationLogs,
  prepareMinistrySync,
} = require('../controllers/integration.controller');

router.use(authenticateToken);
router.use(authorizeRoles('ADMIN'));

router.get('/ministry/readiness', getMinistryReadiness);
router.get('/logs', getIntegrationLogs);
router.post('/ministry/prepare-sync', prepareMinistrySync);

module.exports = router;
