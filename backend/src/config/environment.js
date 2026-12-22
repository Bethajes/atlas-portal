/**
 * Environment and deployment safety gates.
 *
 * This module is deliberately side-effect free. It never starts a database
 * connection and never prints secret values. Production/staging startup and
 * administrator provisioning call these checks before doing any work, so a
 * misconfigured deployment fails closed instead of running with placeholders.
 */

const { validatePasswordStrength } = require('../utils/passwordPolicy');

const SUPPORTED_ENVIRONMENTS = ['development', 'test', 'staging', 'production'];
const SECURE_ENVIRONMENTS = ['staging', 'production'];
const DEMO_SEED_ENVIRONMENTS = ['development', 'test'];

const WEAK_SECRET_PATTERNS = [
  /^change[-_ ]?me/i,
  /^replace[-_ ]?me/i,
  /^your[-_ ]/i,
  /^example/i,
  /^secret$/i,
  /^password$/i,
  /^test$/i,
  /^dev$/i,
];

class ConfigurationError extends Error {
  constructor(message, issues = []) {
    super(message);
    this.name = 'ConfigurationError';
    this.code = 'CONFIGURATION_ERROR';
    this.issues = issues;
  }
}

function normalize(value) {
  return String(value ?? '').trim().toLowerCase();
}

function isSecureEnvironment(env = process.env) {
  return SECURE_ENVIRONMENTS.includes(resolveEnvironment(env));
}

/**
 * Resolve the application environment from APP_ENV, falling back to NODE_ENV.
 * APP_ENV is authoritative when both are present, but contradictory values
 * are rejected so a staging deployment cannot accidentally run with
 * development-only safeguards.
 */
function resolveEnvironment(env = process.env) {
  const appEnv = normalize(env.APP_ENV);
  const nodeEnv = normalize(env.NODE_ENV);

  for (const [name, value] of [
    ['APP_ENV', appEnv],
    ['NODE_ENV', nodeEnv],
  ]) {
    if (value && !SUPPORTED_ENVIRONMENTS.includes(value)) {
      throw new ConfigurationError(
        `${name} must be one of: ${SUPPORTED_ENVIRONMENTS.join(', ')}`
      );
    }
  }

  if (appEnv && nodeEnv && appEnv !== nodeEnv) {
    // Staging is allowed to run with Node's production behavior so error
    // masking, proxy trust, and third-party libraries behave like production.
    const stagingWithProductionRuntime =
      appEnv === 'staging' && nodeEnv === 'production';
    if (!stagingWithProductionRuntime) {
      throw new ConfigurationError(
        `APP_ENV (${appEnv}) and NODE_ENV (${nodeEnv}) disagree; refusing to guess the runtime environment`
      );
    }
  }

  return appEnv || nodeEnv || 'development';
}

function assertExplicitEnvironment(env = process.env) {
  if (!normalize(env.APP_ENV) && !normalize(env.NODE_ENV)) {
    throw new ConfigurationError(
      'APP_ENV or NODE_ENV must be set explicitly before running this command'
    );
  }
  return resolveEnvironment(env);
}

function isWeakSecret(value) {
  if (typeof value !== 'string' || value.length < 32) return true;
  if (WEAK_SECRET_PATTERNS.some((pattern) => pattern.test(value.trim()))) return true;
  // A long but highly repetitive value is still predictable.
  if (new Set(value).size < 10) return true;
  return false;
}

function validateDatabaseUrl(value) {
  if (!value) return 'DATABASE_URL is required';
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return 'DATABASE_URL must be a valid PostgreSQL URL';
  }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
    return 'DATABASE_URL must use postgres:// or postgresql://';
  }
  if (!parsed.hostname || !parsed.username || !parsed.password) {
    return 'DATABASE_URL must include host, username, and password';
  }
  if (/^(user|password|change-me|changeme)$/i.test(parsed.password)) {
    return 'DATABASE_URL still contains a placeholder password';
  }
  return null;
}

function validateFrontendUrl(value) {
  if (!value) return 'FRONTEND_URL is required';
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return 'FRONTEND_URL must be a valid absolute URL';
  }
  if (parsed.protocol !== 'https:') {
    return 'FRONTEND_URL must use https in staging/production';
  }
  if (['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)) {
    return 'FRONTEND_URL must not point to localhost in staging/production';
  }
  return null;
}

/**
 * Collect all unsafe/missing production configuration issues.
 * @returns {{ environment: string, issues: Array<{variable: string, reason: string}> }}
 */
function collectSecureConfigurationIssues(env = process.env) {
  const environment = resolveEnvironment(env);
  const nodeEnv = normalize(env.NODE_ENV);
  const issues = [];

  if (environment === 'production' && nodeEnv !== 'production') {
    issues.push({
      variable: 'NODE_ENV',
      reason: 'must be "production" when APP_ENV=production',
    });
  }
  if (environment === 'staging' && !['staging', 'production'].includes(nodeEnv)) {
    issues.push({
      variable: 'NODE_ENV',
      reason: 'must be "staging" or "production" when APP_ENV=staging',
    });
  }

  const databaseIssue = validateDatabaseUrl(env.DATABASE_URL);
  if (databaseIssue) {
    issues.push({ variable: 'DATABASE_URL', reason: databaseIssue });
  }

  for (const variable of ['JWT_SECRET', 'REFRESH_SECRET']) {
    if (!env[variable] || isWeakSecret(env[variable])) {
      issues.push({
        variable,
        reason: 'must be a unique random secret of at least 32 characters, not a placeholder',
      });
    }
  }

  if (
    env.JWT_SECRET &&
    env.REFRESH_SECRET &&
    env.JWT_SECRET === env.REFRESH_SECRET
  ) {
    issues.push({
      variable: 'REFRESH_SECRET',
      reason: 'must be different from JWT_SECRET',
    });
  }

  const frontendIssue = validateFrontendUrl(env.FRONTEND_URL);
  if (frontendIssue) {
    issues.push({ variable: 'FRONTEND_URL', reason: frontendIssue });
  }

  return { environment, issues };
}

/**
 * Refuse to start staging/production when required configuration is missing
 * or still contains development placeholders.
 */
function assertSecureConfiguration(env = process.env) {
  const { environment, issues } = collectSecureConfigurationIssues(env);
  if (issues.length > 0) {
    const variables = [...new Set(issues.map((issue) => issue.variable))];
    throw new ConfigurationError(
      `Missing or unsafe ${environment} configuration: ${variables.join(', ')}. ` +
        'Refusing to run with incomplete or placeholder secrets.',
      issues
    );
  }
  return environment;
}

/**
 * Startup gate used by server.js. Development/test are allowed to run with
 * local defaults, but staging and production must pass the strict checks.
 */
function assertServerStartupEnvironment(env = process.env) {
  const environment = resolveEnvironment(env);
  if (SECURE_ENVIRONMENTS.includes(environment)) {
    assertSecureConfiguration(env);
  }
  return environment;
}

/**
 * Demo seed policy: only development/test, only with an explicit runtime
 * environment and a strong caller-supplied password. No default password is
 * ever built into the application.
 *
 * @returns {string} the validated demo password (never logged by callers)
 */
function assertDemoSeedAllowed(env = process.env) {
  const environment = assertExplicitEnvironment(env);

  if (!DEMO_SEED_ENVIRONMENTS.includes(environment)) {
    throw new ConfigurationError(
      `Demo seeding is disabled in ${environment}. Use the administrator bootstrap procedure instead.`
    );
  }

  const password = env.SEED_DEMO_PASSWORD;
  if (!password) {
    throw new ConfigurationError(
      'SEED_DEMO_PASSWORD is required for demo seeding; no default password is provided'
    );
  }

  const result = validatePasswordStrength(password);
  if (!result.valid) {
    throw new ConfigurationError(
      `SEED_DEMO_PASSWORD does not meet the security policy: ${result.issues.join('; ')}`
    );
  }

  return password;
}

module.exports = {
  SUPPORTED_ENVIRONMENTS,
  SECURE_ENVIRONMENTS,
  DEMO_SEED_ENVIRONMENTS,
  ConfigurationError,
  resolveEnvironment,
  assertExplicitEnvironment,
  isSecureEnvironment,
  isWeakSecret,
  collectSecureConfigurationIssues,
  assertSecureConfiguration,
  assertServerStartupEnvironment,
  assertDemoSeedAllowed,
};
