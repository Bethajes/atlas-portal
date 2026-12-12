const prisma = require('../services/prisma');
const logAction = require('../utils/audit');
const {
  REGISTRAR_ROLES,
  REGISTRAR_PERMISSIONS,
  getRegistrarPermissionMatrix,
  setSetting,
  effectiveRegistrarRole,
} = require('../services/settings.service');

const getRegistrarPermissionConfig = async (req, res) => {
  try {
    if (req.user.role === 'REGISTRAR' && effectiveRegistrarRole(req.user) !== 'SENIOR_REGISTRAR') {
      return res.status(403).json({ success: false, message: 'Only a senior registrar can view registrar access settings' });
    }

    const [matrix, users] = await Promise.all([
      getRegistrarPermissionMatrix(),
      prisma.user.findMany({
        where: { role: 'REGISTRAR' },
        select: {
          id: true,
          name: true,
          institutionalEmail: true,
          registrarRole: true,
        },
        orderBy: { name: 'asc' },
      }),
    ]);

    return res.status(200).json({
      success: true,
      data: {
        roles: REGISTRAR_ROLES,
        permissions: REGISTRAR_PERMISSIONS,
        matrix,
        users: users.map((user) => ({
          ...user,
          registrarRole: effectiveRegistrarRole(user),
        })),
      },
    });
  } catch (error) {
    console.error('Get registrar permission config error:', error);
    return res.status(500).json({ success: false, message: 'Server error while fetching registrar access settings' });
  }
};

const updateRegistrarPermissionConfig = async (req, res) => {
  try {
    const rawMatrix = req.body?.permissions;
    if (!rawMatrix || typeof rawMatrix !== 'object' || Array.isArray(rawMatrix)) {
      return res.status(400).json({ success: false, message: 'permissions matrix is required' });
    }

    const cleaned = {};
    for (const role of REGISTRAR_ROLES) {
      const values = rawMatrix[role];
      if (!Array.isArray(values)) {
        return res.status(400).json({ success: false, message: `Permissions for ${role} must be an array` });
      }
      const invalid = values.filter((permission) => !REGISTRAR_PERMISSIONS.includes(permission));
      if (invalid.length > 0) {
        return res.status(400).json({
          success: false,
          message: `Invalid permissions for ${role}: ${invalid.join(', ')}`,
        });
      }
      cleaned[role] = [...new Set(values)];
    }

    await setSetting('registrar.permissions', cleaned, req.user.id);
    await logAction(req.user.id, 'UPDATE_REGISTRAR_PERMISSIONS', 'SystemSetting', {
      roles: REGISTRAR_ROLES,
      permissionCounts: Object.fromEntries(REGISTRAR_ROLES.map((role) => [role, cleaned[role].length])),
    });

    return res.status(200).json({
      success: true,
      message: 'Registrar permissions updated',
      data: { matrix: cleaned },
    });
  } catch (error) {
    console.error('Update registrar permission config error:', error);
    return res.status(500).json({ success: false, message: 'Server error while updating registrar permissions' });
  }
};

const assignRegistrarRole = async (req, res) => {
  try {
    const { userId } = req.params;
    const { registrarRole } = req.body || {};

    if (!REGISTRAR_ROLES.includes(registrarRole)) {
      return res.status(400).json({
        success: false,
        message: `Invalid registrar role. Expected one of: ${REGISTRAR_ROLES.join(', ')}`,
      });
    }

    const target = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true },
    });
    if (!target) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    if (target.role !== 'REGISTRAR') {
      return res.status(400).json({ success: false, message: 'Registrar roles can only be assigned to registrar users' });
    }

    const updated = await prisma.user.update({
      where: { id: userId },
      data: { registrarRole },
      select: {
        id: true,
        name: true,
        institutionalEmail: true,
        role: true,
        registrarRole: true,
      },
    });

    await logAction(req.user.id, 'ASSIGN_REGISTRAR_ROLE', 'User', {
      targetUserId: userId,
      registrarRole,
    });

    return res.status(200).json({
      success: true,
      message: 'Registrar role updated',
      data: updated,
    });
  } catch (error) {
    console.error('Assign registrar role error:', error);
    return res.status(500).json({ success: false, message: 'Server error while assigning registrar role' });
  }
};

module.exports = {
  getRegistrarPermissionConfig,
  updateRegistrarPermissionConfig,
  assignRegistrarRole,
};
