/**
 * Shared password policy.
 *
 * Applied to administrator bootstrap/rotation and demo seeding. The minimum
 * length is intentionally higher than the old six-character hints elsewhere
 * in the app because these credentials protect institutional PII and
 * financial records.
 */

const MIN_PASSWORD_LENGTH = 12;
// bcrypt only considers the first 72 bytes of a password.
const MAX_PASSWORD_BYTES = 72;

// Known demo/default passwords are rejected indirectly: they are short,
// missing character classes, or begin with one of these common weak words.
// Keeping the literal default passwords out of the codebase also keeps
// credential scanners from flagging this file as containing live secrets.
const COMMON_PREFIX = /^(password|admin|test|welcome|qwerty|letmein|changeme|registrar|instructor)/i;

class PasswordPolicyError extends Error {
  constructor(message, issues = []) {
    super(message);
    this.name = 'PasswordPolicyError';
    this.code = 'WEAK_PASSWORD';
    this.issues = issues;
  }
}

/**
 * Validate a plaintext password without retaining or logging it.
 * @param {unknown} password
 * @returns {{ valid: boolean, issues: string[] }}
 */
function validatePasswordStrength(password) {
  const issues = [];

  if (typeof password !== 'string' || password.length === 0) {
    return { valid: false, issues: ['password is required'] };
  }

  if (password.length < MIN_PASSWORD_LENGTH) {
    issues.push(`password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    issues.push(`password must be at most ${MAX_PASSWORD_BYTES} bytes`);
  }
  if (!/[a-z]/.test(password)) {
    issues.push('password must contain a lowercase letter');
  }
  if (!/[A-Z]/.test(password)) {
    issues.push('password must contain an uppercase letter');
  }
  if (!/[0-9]/.test(password)) {
    issues.push('password must contain a number');
  }
  if (!/[^A-Za-z0-9]/.test(password)) {
    issues.push('password must contain a symbol');
  }
  if (COMMON_PREFIX.test(password)) {
    issues.push('password must not begin with a common weak word');
  }

  return { valid: issues.length === 0, issues };
}

/**
 * Throw a typed error when a password does not meet the policy.
 * The thrown message never contains the password itself.
 */
function assertStrongPassword(password, { label = 'Password' } = {}) {
  const result = validatePasswordStrength(password);
  if (!result.valid) {
    throw new PasswordPolicyError(
      `${label} does not meet the security policy: ${result.issues.join('; ')}`,
      result.issues
    );
  }
  return password;
}

const PASSWORD_POLICY_SUMMARY =
  `at least ${MIN_PASSWORD_LENGTH} characters with uppercase, lowercase, number, and symbol`;

module.exports = {
  MIN_PASSWORD_LENGTH,
  MAX_PASSWORD_BYTES,
  PASSWORD_POLICY_SUMMARY,
  PasswordPolicyError,
  validatePasswordStrength,
  assertStrongPassword,
};
