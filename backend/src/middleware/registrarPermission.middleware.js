const prisma = require('../services/prisma');
const {
  getRegistrarPermissionMatrix,
  effectiveRegistrarRole,
  hasRegistrarPermission,
} = require('../services/settings.service');

async function loadActor(req) {
  if (!req.user) return null;
  if (req.user.role === 'ADMIN') return req.user;

  const dbUser = await prisma.user.findUnique({
    where: { id: req.user.id },
    select: { id: true, role: true, registrarRole: true },
  });
  if (!dbUser) return null;

  req.user = {
    ...req.user,
    role: dbUser.role,
    registrarRole: dbUser.role === 'REGISTRAR' ? effectiveRegistrarRole(dbUser) : null,
  };
  return dbUser;
}

function deny(res, message, details = {}) {
  return res.status(403).json({ success: false, message, ...details });
}

/**
 * Require a configurable registrar permission.
 * ADMIN always passes. Existing registrar accounts without an assigned
 * sub-role are treated as SENIOR_REGISTRAR for backward compatibility.
 */
function requireRegistrarPermission(permission, options = {}) {
  return async (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }
    if (req.user.role === 'ADMIN') return next();
    if (req.user.role !== 'REGISTRAR') {
      return options.allowNonRegistrar ? next() : deny(res, 'Insufficient permissions');
    }

    try {
      const actor = await loadActor(req);
      if (!actor) {
        return res.status(401).json({ success: false, message: 'User not found' });
      }
      if (actor.role === 'ADMIN') return next();
      if (actor.role !== 'REGISTRAR') {
        return options.allowNonRegistrar ? next() : deny(res, 'Insufficient permissions');
      }

      const matrix = await getRegistrarPermissionMatrix();
      const registrarRole = effectiveRegistrarRole(actor);
      if (!hasRegistrarPermission(matrix, registrarRole, permission)) {
        return deny(res, 'Insufficient permissions for this registrar action', {
          requiredPermission: permission,
          registrarRole,
        });
      }
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

function requireRegistrationDecisionPermission(req, res, next) {
  const permission = req.body?.status === 'REJECTED'
    ? 'registrations.reject'
    : 'registrations.approve';
  return requireRegistrarPermission(permission)(req, res, next);
}

function requireAdmissionsDecisionPermission(req, res, next) {
  const permission = req.body?.status === 'ACCEPTED'
    ? 'admissions.accept'
    : 'admissions.review';
  return requireRegistrarPermission(permission)(req, res, next);
}

module.exports = {
  requireRegistrarPermission,
  requireRegistrationDecisionPermission,
  requireAdmissionsDecisionPermission,
  effectiveRegistrarRole,
};
