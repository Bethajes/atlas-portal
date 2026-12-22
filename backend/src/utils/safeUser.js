/**
 * Central safety helpers for user-bearing API payloads.
 *
 * The Prisma `User` model contains credential material (`password`) and
 * recovery contact data (`recoveryEmail`). No controller should ever return
 * the model directly or use `include: { user: true }` in a response path.
 * These helpers provide explicit, least-privilege projections instead.
 */

const PUBLIC_USER_SELECT = Object.freeze({
  id: true,
  name: true,
  profileImage: true,
});

const DIRECTORY_USER_SELECT = Object.freeze({
  id: true,
  name: true,
  institutionalEmail: true,
  role: true,
  profileImage: true,
});

const SELF_USER_SELECT = Object.freeze({
  id: true,
  name: true,
  institutionalEmail: true,
  role: true,
  adminRole: true,
  registrarRole: true,
  profileImage: true,
  isFirstLogin: true,
  emailVerified: true,
  createdAt: true,
});

const STAFF_USER_SELECT = Object.freeze({
  id: true,
  name: true,
  institutionalEmail: true,
  role: true,
  registrarRole: true,
  adminRole: true,
  profileImage: true,
});

const FORBIDDEN_USER_FIELDS = Object.freeze([
  'password',
  'recoveryEmail',
  'resetToken',
  'resetTokenHash',
  'tokenHash',
]);

/**
 * Remove credential/recovery fields from a plain user-shaped object.
 * Returns a shallow copy; callers that need to preserve other nested data
 * should apply this only to the user object itself.
 */
function sanitizeUser(user) {
  if (!user || typeof user !== 'object') return user;
  const safe = { ...user };
  for (const field of FORBIDDEN_USER_FIELDS) delete safe[field];
  return safe;
}

/**
 * Recursively strip credential fields from an object graph. This is a
 * defense-in-depth helper for response shapes that contain nested user
 * records (for example `student.user`).
 */
function sanitizeUserGraph(value, seen = new WeakSet()) {
  if (!value || typeof value !== 'object') return value;
  if (value instanceof Date) return value;
  if (seen.has(value)) return value;
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeUserGraph(entry, seen));
  }

  const safe = {};
  for (const [key, entry] of Object.entries(value)) {
    if (FORBIDDEN_USER_FIELDS.includes(key)) continue;
    safe[key] = sanitizeUserGraph(entry, seen);
  }
  return safe;
}

/**
 * Wrap a Prisma `findMany`/`findUnique` `include` so that the nested `user`
 * relation is always projected through an explicit safe select.
 */
function withSafeUser(include = {}, select = DIRECTORY_USER_SELECT) {
  return { ...include, user: { select: { ...select } } };
}

module.exports = {
  PUBLIC_USER_SELECT,
  DIRECTORY_USER_SELECT,
  SELF_USER_SELECT,
  STAFF_USER_SELECT,
  FORBIDDEN_USER_FIELDS,
  sanitizeUser,
  sanitizeUserGraph,
  withSafeUser,
};
