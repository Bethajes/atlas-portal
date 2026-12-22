/**
 * Controlled, auditable initial-administrator provisioning and rotation.
 *
 * Rules enforced here (see DEPLOYMENT.md):
 *  - No passwords in source code, defaults, or audit details. Credentials
 *    come only from the operator's environment.
 *  - Production/staging require a complete, non-placeholder server config
 *    (assertSecureConfiguration) and an explicit environment selection.
 *  - Provisioning is create-if-missing only. An existing account is never
 *    silently recreated, re-roled, or re-passworded by bootstrap; password
 *    changes go through rotateAdminPassword or the normal change-password
 *    flow, both of which are audited.
 *  - New/rotated passwords are bcrypt-hashed at cost 12 (utils/hash) and
 *    the account is flagged isFirstLogin so the holder must set a fresh
 *    password through the authenticated change-password flow.
 *  - Every create/skip/rotation writes an AuditLog row. AuditLog.userId is
 *    required, so the target administrator is recorded as the actor for
 *    bootstrap (the account being created) - the row itself proves the
 *    provisioning event, its environment, and the target email.
 */

const crypto = require('crypto');
const prisma = require('./prisma');
const { hashPassword, comparePassword } = require('../utils/hash');
const { assertStrongPassword, PasswordPolicyError } = require('../utils/passwordPolicy');
const {
  ConfigurationError,
  assertExplicitEnvironment,
  assertSecureConfiguration,
  resolveEnvironment,
  isSecureEnvironment,
} = require('../config/environment');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

class AdminProvisioningError extends Error {
  constructor(message, code = 'ADMIN_PROVISIONING_ERROR') {
    super(message);
    this.name = 'AdminProvisioningError';
    this.code = code;
  }
}

function normalizeEmail(email) {
  return String(email ?? '').trim().toLowerCase();
}

function assertValidEmail(email) {
  const normalized = normalizeEmail(email);
  if (!normalized || normalized.length > 254 || !EMAIL_PATTERN.test(normalized)) {
    throw new AdminProvisioningError(
      'A valid administrator email address is required',
      'INVALID_ADMIN_EMAIL'
    );
  }
  return normalized;
}

function assertValidName(name) {
  const trimmed = String(name ?? '').trim();
  if (!trimmed || trimmed.length > 120) {
    throw new AdminProvisioningError(
      'Administrator name is required (max 120 characters)',
      'INVALID_ADMIN_NAME'
    );
  }
  return trimmed;
}

/**
 * Gate used by both provisioning paths. Secure environments must have a
 * complete server configuration; every environment must be explicit.
 */
function assertProvisioningEnvironment(env) {
  const environment = assertExplicitEnvironment(env);
  if (isSecureEnvironment(env)) {
    assertSecureConfiguration(env);
  }
  return environment;
}

async function writeAudit(client, { userId, action, details }) {
  if (!client?.auditLog?.create) return null;
  return client.auditLog.create({
    data: {
      id: crypto.randomUUID(),
      userId,
      action,
      resource: 'User',
      details,
    },
  });
}

async function withTransaction(client, work) {
  if (typeof client.$transaction === 'function') {
    return client.$transaction(work);
  }
  return work(client);
}

function toSafeAdmin(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    institutionalEmail: user.institutionalEmail,
    role: user.role,
    adminRole: user.adminRole ?? null,
    isFirstLogin: Boolean(user.isFirstLogin),
    emailVerified: Boolean(user.emailVerified),
    createdAt: user.createdAt ?? null,
  };
}

/**
 * Create the initial SUPER_ADMIN if (and only if) the email is unused.
 *
 * @param {object} args
 * @param {object} [args.client] Prisma client (injectable for tests)
 * @param {object} [args.env] environment object (defaults to process.env)
 * @param {string} args.name
 * @param {string} args.email
 * @param {string} args.password plaintext from the operator environment;
 *   never logged, audited, or returned
 * @param {string} [args.recoveryEmail]
 * @returns {Promise<{created: boolean, admin: object}>}
 */
async function provisionInitialAdmin({
  client = prisma,
  env = process.env,
  name,
  email,
  password,
  recoveryEmail,
} = {}) {
  const environment = assertProvisioningEnvironment(env);
  const adminName = assertValidName(name);
  const adminEmail = assertValidEmail(email);
  assertStrongPassword(password, { label: 'Bootstrap administrator password' });
  const recovery = recoveryEmail ? assertValidEmail(recoveryEmail) : null;

  const existing = await client.user.findUnique({
    where: { institutionalEmail: adminEmail },
  });

  if (existing) {
    // Idempotent no-op: never modify an existing account during bootstrap.
    await writeAudit(client, {
      userId: existing.id,
      action: 'ADMIN_BOOTSTRAP_SKIPPED',
      details: {
        method: 'bootstrap-admin',
        environment,
        targetEmail: adminEmail,
        reason: 'account already exists; no changes made',
        existingRole: existing.role,
      },
    });
    return { created: false, admin: toSafeAdmin(existing) };
  }

  const hashedPassword = await hashPassword(password);
  const adminId = crypto.randomUUID();

  const created = await withTransaction(client, async (tx) => {
    const user = await tx.user.create({
      data: {
        id: adminId,
        name: adminName,
        institutionalEmail: adminEmail,
        recoveryEmail: recovery,
        password: hashedPassword,
        role: 'ADMIN',
        adminRole: 'SUPER_ADMIN',
        emailVerified: true,
        isFirstLogin: true,
      },
    });
    await writeAudit(tx, {
      userId: user.id,
      action: 'ADMIN_BOOTSTRAPPED',
      details: {
        method: 'bootstrap-admin',
        environment,
        targetEmail: adminEmail,
      },
    });
    return user;
  });

  return { created: true, admin: toSafeAdmin(created) };
}

/**
 * Emergency administrator password rotation (operator-run, DB-shell access
 * required). Sets a new password and forces a change at next login.
 * Existing unused password-reset tokens for the account are revoked.
 *
 * Note: stateless JWTs already issued remain valid until expiry (access
 * tokens 15 minutes). For a suspected compromise, also rotate
 * REFRESH_SECRET and JWT_SECRET - see DEPLOYMENT.md.
 *
 * @returns {Promise<{admin: object}>}
 */
async function rotateAdminPassword({
  client = prisma,
  env = process.env,
  email,
  newPassword,
  actorId,
} = {}) {
  const environment = assertProvisioningEnvironment(env);
  const adminEmail = assertValidEmail(email);
  assertStrongPassword(newPassword, { label: 'New administrator password' });

  const existing = await client.user.findUnique({
    where: { institutionalEmail: adminEmail },
  });
  if (!existing) {
    throw new AdminProvisioningError(
      `No account exists for ${adminEmail}; refusing to create one via rotation`,
      'ADMIN_NOT_FOUND'
    );
  }
  if (existing.role !== 'ADMIN') {
    throw new AdminProvisioningError(
      `Account ${adminEmail} is not an administrator (role: ${existing.role}); rotation refused`,
      'NOT_AN_ADMIN'
    );
  }
  if (await comparePassword(newPassword, existing.password)) {
    throw new AdminProvisioningError(
      'New password must differ from the current administrator password',
      'PASSWORD_UNCHANGED'
    );
  }

  const hashedPassword = await hashPassword(newPassword);
  // AuditLog.userId is a required FK. Self-rotation is recorded against the
  // target admin when no explicit operator account is supplied.
  const auditActorId = actorId || existing.id;

  const updated = await withTransaction(client, async (tx) => {
    const user = await tx.user.update({
      where: { id: existing.id },
      data: { password: hashedPassword, isFirstLogin: true },
    });
    if (tx.passwordResetToken?.deleteMany) {
      await tx.passwordResetToken.deleteMany({
        where: { userId: existing.id, used: false },
      });
    }
    await writeAudit(tx, {
      userId: auditActorId,
      action: 'ADMIN_PASSWORD_ROTATED',
      details: {
        method: 'rotate-admin-password',
        environment,
        targetEmail: adminEmail,
        targetUserId: existing.id,
      },
    });
    return user;
  });

  return { admin: toSafeAdmin(updated) };
}

/**
 * Read bootstrap credentials from the environment. Throws a
 * ConfigurationError listing missing VARIABLES (never values).
 */
function readBootstrapCredentialsFromEnv(env = process.env) {
  const missing = ['BOOTSTRAP_ADMIN_NAME', 'BOOTSTRAP_ADMIN_EMAIL', 'BOOTSTRAP_ADMIN_PASSWORD']
    .filter((key) => !String(env[key] ?? '').trim());
  if (missing.length > 0) {
    throw new ConfigurationError(
      `Missing required bootstrap variables: ${missing.join(', ')}`
    );
  }
  return {
    name: env.BOOTSTRAP_ADMIN_NAME,
    email: env.BOOTSTRAP_ADMIN_EMAIL,
    password: env.BOOTSTRAP_ADMIN_PASSWORD,
    recoveryEmail: env.BOOTSTRAP_ADMIN_RECOVERY_EMAIL || undefined,
  };
}

function readRotationCredentialsFromEnv(env = process.env) {
  const missing = ['ADMIN_ROTATE_EMAIL', 'ADMIN_ROTATE_PASSWORD', 'ADMIN_ROTATE_CONFIRM']
    .filter((key) => !String(env[key] ?? '').trim());
  if (missing.length > 0) {
    throw new ConfigurationError(
      `Missing required rotation variables: ${missing.join(', ')}`
    );
  }
  const email = normalizeEmail(env.ADMIN_ROTATE_EMAIL);
  if (normalizeEmail(env.ADMIN_ROTATE_CONFIRM) !== email) {
    throw new ConfigurationError(
      'ADMIN_ROTATE_CONFIRM must exactly match ADMIN_ROTATE_EMAIL to prevent accidental rotation'
    );
  }
  return { email, password: env.ADMIN_ROTATE_PASSWORD };
}

module.exports = {
  AdminProvisioningError,
  provisionInitialAdmin,
  rotateAdminPassword,
  readBootstrapCredentialsFromEnv,
  readRotationCredentialsFromEnv,
  assertProvisioningEnvironment,
  resolveEnvironment,
  PasswordPolicyError,
};
