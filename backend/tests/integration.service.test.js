const test = require('node:test');
const assert = require('node:assert/strict');

const prisma = require('../src/services/prisma');
const { prepareMinistrySync, getMinistryIntegrationConfig } = require('../src/services/integration.service');

function patch(t, target, key, value) {
  const original = target[key];
  target[key] = value;
  t.after(() => { target[key] = original; });
}

test('ministry sync is skipped when integration is disabled and logs the attempt', async (t) => {
  patch(t, prisma.systemSetting, 'findUnique', async ({ where }) => {
    if (where.key === 'integration.ministry.enabled') return { key: where.key, value: false };
    if (where.key === 'integration.ministry.baseUrl') return { key: where.key, value: '' };
    if (where.key === 'integration.ministry.authMode') return { key: where.key, value: 'NONE' };
    return null;
  });
  let created = null;
  patch(t, prisma.integrationLog, 'create', async ({ data }) => {
    created = data;
    return { id: 'log-1', ...data };
  });

  const result = await prepareMinistrySync({
    action: 'GRADUATION_REPORT',
    referenceType: 'Student',
    referenceId: 'student-1',
    payload: { studentId: 'NGU-1' },
    triggeredById: 'admin-1',
  });

  assert.equal(result.sent, false);
  assert.equal(result.skipped, true);
  assert.equal(created.provider, 'MINISTRY_OF_EDUCATION');
  assert.equal(created.status, 'SKIPPED');
  assert.equal(created.action, 'GRADUATION_REPORT');
  assert.match(created.errorMessage, /disabled/i);
});

test('ministry readiness reports configured-but-not-live when enabled with base URL', async (t) => {
  patch(t, prisma.systemSetting, 'findUnique', async ({ where }) => {
    if (where.key === 'integration.ministry.enabled') return { key: where.key, value: true };
    if (where.key === 'integration.ministry.baseUrl') return { key: where.key, value: 'https://example.gov.et/api' };
    if (where.key === 'integration.ministry.authMode') return { key: where.key, value: 'API_KEY' };
    return null;
  });

  const config = await getMinistryIntegrationConfig();
  assert.equal(config.enabled, true);
  assert.equal(config.configured, true);
  assert.equal(config.readiness, 'CONFIGURED_PENDING_CREDENTIALS_AND_SPEC');
});
