/**
 * No-overwrite helpers for the development/test demo seed.
 *
 * The previous seed used prisma.user.upsert with an `update` branch that
 * reset the password (and role fields) of every existing demo account on
 * every run. That is what made a production deploy dangerous: re-running
 * the seed silently reset real administrator credentials to a published
 * demo password.
 *
 * ensureSeedUser therefore NEVER updates an existing user. It returns the
 * existing row untouched, and only creates a row when the email is absent.
 * This keeps re-running the demo seed in development idempotent without
 * ever clobbering credentials an operator has already changed.
 */

const crypto = require('crypto');

function normalizeEmail(email) {
  return String(email ?? '').trim().toLowerCase();
}

/**
 * Return the user for `email`, creating it only if missing.
 *
 * @param {object} client Prisma client (or transaction client)
 * @param {object} input
 * @param {string} input.email
 * @param {string} input.name
 * @param {string} input.role
 * @param {string} input.passwordHash bcrypt hash of the demo password
 * @param {object} [input.extra] extra create-only fields (e.g. adminRole).
 *   A `password` key here is ignored; the hash argument always wins on create
 *   and is never applied to an existing row.
 * @returns {Promise<{user: object, created: boolean}>}
 */
async function ensureSeedUser(client, { email, name, role, passwordHash, extra = {} }) {
  const institutionalEmail = normalizeEmail(email);
  if (!institutionalEmail) {
    throw new Error('ensureSeedUser: email is required');
  }
  if (!passwordHash) {
    throw new Error('ensureSeedUser: passwordHash is required');
  }

  const existing = await client.user.findUnique({
    where: { institutionalEmail },
  });
  if (existing) {
    // No overwrite: password, role, and profile fields are preserved exactly.
    return { user: existing, created: false };
  }

  const { password: _ignored, ...createExtra } = extra;
  try {
    const user = await client.user.create({
      data: {
        id: crypto.randomUUID(),
        name,
        institutionalEmail,
        password: passwordHash,
        role,
        emailVerified: true,
        // Seeded demo accounts must change the demo password at first login;
        // the user record is only created once, so this never re-triggers.
        isFirstLogin: true,
        ...createExtra,
      },
    });
    return { user, created: true };
  } catch (error) {
    // Concurrent seed runs can race on the unique institutionalEmail.
    // Re-read and return the winner untouched instead of failing or
    // overwriting it.
    if (error && error.code === 'P2002') {
      const raced = await client.user.findUnique({
        where: { institutionalEmail },
      });
      if (raced) return { user: raced, created: false };
    }
    throw error;
  }
}

module.exports = {
  ensureSeedUser,
  normalizeEmail,
};
