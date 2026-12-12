const asyncHandler = require('../utils/asyncHandler');
const integrationService = require('../services/integration.service');

const getMinistryReadiness = asyncHandler(async (req, res) => {
  const config = await integrationService.getMinistryIntegrationConfig();
  return res.status(200).json({ success: true, data: config });
});

const getIntegrationLogs = asyncHandler(async (req, res) => {
  const { provider, status, limit } = req.query;
  const logs = await integrationService.listIntegrationLogs({ provider, status, limit });
  return res.status(200).json({ success: true, data: logs, count: logs.length });
});

const prepareMinistrySync = asyncHandler(async (req, res) => {
  const { action, referenceType, referenceId, payload } = req.body || {};
  const result = await integrationService.prepareMinistrySync({
    action,
    referenceType,
    referenceId,
    payload,
    triggeredById: req.user.id,
  });
  return res.status(202).json({ success: true, data: result });
});

module.exports = {
  getMinistryReadiness,
  getIntegrationLogs,
  prepareMinistrySync,
};
