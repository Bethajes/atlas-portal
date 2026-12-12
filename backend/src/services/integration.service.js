/**
 * External integration readiness layer.
 *
 * IMPORTANT: This does NOT call the Ethiopian Ministry of Education. Real
 * endpoints, credentials, payload contracts, and authorization must be
 * provided by the institution/Ministry before any live exchange is enabled.
 */

const prisma = require('./prisma');
const { getBooleanSetting, getSetting } = require('./settings.service');

const PROVIDERS = ['MINISTRY_OF_EDUCATION'];
const ACTIONS = [
  'STUDENT_IDENTITY_VERIFICATION',
  'GRADE12_RESULT_VERIFICATION',
  'ADMISSION_VERIFICATION',
  'ACADEMIC_RECORD_SYNC',
  'GRADUATION_REPORT',
  'EXIT_EXAM_REPORT',
];

function normalizeProvider(provider) {
  const value = String(provider || '').trim().toUpperCase();
  return PROVIDERS.includes(value) ? value : null;
}

async function getMinistryIntegrationConfig() {
  const [enabled, baseUrl, authMode] = await Promise.all([
    getBooleanSetting('integration.ministry.enabled'),
    getSetting('integration.ministry.baseUrl'),
    getSetting('integration.ministry.authMode'),
  ]);

  const normalizedBaseUrl = typeof baseUrl === 'string' ? baseUrl.trim() : '';
  return {
    provider: 'MINISTRY_OF_EDUCATION',
    enabled: Boolean(enabled),
    configured: Boolean(enabled && normalizedBaseUrl),
    baseUrlConfigured: Boolean(normalizedBaseUrl),
    authMode: typeof authMode === 'string' && authMode.trim() ? authMode.trim() : 'NONE',
    supportedActions: ACTIONS,
    readiness: !enabled
      ? 'DISABLED'
      : (normalizedBaseUrl ? 'CONFIGURED_PENDING_CREDENTIALS_AND_SPEC' : 'ENABLED_BUT_NOT_CONFIGURED'),
    note: 'No live Ministry API call is made by this system. Configure only with officially authorized endpoint and credentials.',
  };
}

async function logIntegrationEvent({
  provider,
  action,
  direction = 'OUTBOUND',
  status = 'PENDING',
  referenceType = null,
  referenceId = null,
  requestPayload = null,
  responsePayload = null,
  errorMessage = null,
  attemptCount = 1,
  triggeredById = null,
}) {
  const normalizedProvider = normalizeProvider(provider);
  if (!normalizedProvider) throw new Error('Unsupported integration provider');
  const cleanAction = String(action || '').trim().toUpperCase().slice(0, 120);
  if (!cleanAction) throw new Error('Integration action is required');

  return prisma.integrationLog.create({
    data: {
      provider: normalizedProvider,
      action: cleanAction,
      direction,
      status,
      referenceType: referenceType ? String(referenceType).slice(0, 80) : null,
      referenceId: referenceId ? String(referenceId).slice(0, 120) : null,
      requestPayload,
      responsePayload,
      errorMessage: errorMessage ? String(errorMessage).slice(0, 1000) : null,
      attemptCount: Number.isInteger(attemptCount) && attemptCount > 0 ? attemptCount : 1,
      triggeredById: triggeredById || null,
    },
  });
}

async function listIntegrationLogs({ provider, status, limit = 100 } = {}) {
  const where = {};
  const normalizedProvider = normalizeProvider(provider);
  if (provider && normalizedProvider) where.provider = normalizedProvider;
  if (status) where.status = String(status).trim().toUpperCase();
  const take = Math.min(200, Math.max(1, Number(limit) || 100));
  return prisma.integrationLog.findMany({
    where,
    include: { triggeredBy: { select: { id: true, name: true, role: true } } },
    orderBy: { createdAt: 'desc' },
    take,
  });
}

/**
 * Safe placeholder for future Ministry sync. It never makes an external call.
 * It records the intent and returns a SKIPPED result when not configured.
 */
async function prepareMinistrySync({ action, referenceType, referenceId, payload = null, triggeredById = null }) {
  const config = await getMinistryIntegrationConfig();
  const normalizedAction = String(action || '').trim().toUpperCase();

  if (!ACTIONS.includes(normalizedAction)) {
    const err = new Error('Unsupported Ministry integration action');
    err.statusCode = 400;
    throw err;
  }

  if (!config.enabled || !config.baseUrlConfigured) {
    const log = await logIntegrationEvent({
      provider: 'MINISTRY_OF_EDUCATION',
      action: normalizedAction,
      direction: 'OUTBOUND',
      status: 'SKIPPED',
      referenceType,
      referenceId,
      requestPayload: payload,
      errorMessage: config.enabled
        ? 'Ministry integration is enabled but base URL is not configured.'
        : 'Ministry integration is disabled. No external call was made.',
      triggeredById,
    });
    return { sent: false, skipped: true, reason: log.errorMessage, config, log };
  }

  // Configured but no live adapter/credentials/spec implemented by design.
  const log = await logIntegrationEvent({
    provider: 'MINISTRY_OF_EDUCATION',
    action: normalizedAction,
    direction: 'OUTBOUND',
    status: 'PENDING',
    referenceType,
    referenceId,
    requestPayload: payload,
    errorMessage: 'Integration configured but live Ministry adapter is not activated (official API spec/credentials required).',
    triggeredById,
  });
  return {
    sent: false,
    skipped: false,
    reason: log.errorMessage,
    config,
    log,
  };
}

module.exports = {
  PROVIDERS,
  ACTIONS,
  getMinistryIntegrationConfig,
  logIntegrationEvent,
  listIntegrationLogs,
  prepareMinistrySync,
};
