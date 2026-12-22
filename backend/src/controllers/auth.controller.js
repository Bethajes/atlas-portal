const prisma = require('../services/prisma');
const { hashPassword, comparePassword } = require('../utils/hash');
const { 
  generateAccessToken, 
  generateRefreshToken, 
  verifyRefreshToken,
  passwordVersion,
} = require('../utils/jwt');

const crypto = require('crypto');
const { sendPasswordResetEmail } = require('../services/email.service');
const { sanitizeUserGraph } = require('../utils/safeUser');
const { validatePasswordStrength } = require('../utils/passwordPolicy');

const passwordPolicyError = (password) => {
  const { valid, issues } = validatePasswordStrength(password);
  return valid ? null : `Password must meet the security policy: ${issues.join('; ')}`;
};

// The portal has used more than one institutional domain over time. Accept
// either domain (and legacy mixed-case addresses) so existing accounts keep
// working after the rebrand to @ngu.edu.et.
const INSTITUTIONAL_EMAIL_DOMAINS = ['ngu.edu.et', 'atlas.edu.et', 'atlas.edu'];

const normalizeInstitutionalEmail = (value) =>
  String(value ?? '').trim().toLowerCase();

/**
 * Find a user by login email, tolerating case differences and legacy domains.
 */
const findUserForLogin = async (email, select) => {
  const normalizedEmail = normalizeInstitutionalEmail(email);
  if (!normalizedEmail) return null;

  const findExact = (candidate) =>
    prisma.user.findUnique({ where: { institutionalEmail: candidate }, select });

  const findCaseInsensitive = (candidate) =>
    prisma.user.findFirst({
      where: { institutionalEmail: { equals: candidate, mode: 'insensitive' } },
      select,
    });

  // Fast path: the address is already stored exactly as entered.
  let user = await findExact(normalizedEmail);
  if (user) return user;

  // Legacy rows may contain uppercase letters.
  user = await findCaseInsensitive(normalizedEmail);
  if (user) return user;

  // Try the same local-part on the other institutional domains.
  const atIndex = normalizedEmail.lastIndexOf('@');
  if (atIndex <= 0) return null;

  const localPart = normalizedEmail.slice(0, atIndex);
  const domain = normalizedEmail.slice(atIndex + 1);

  for (const aliasDomain of INSTITUTIONAL_EMAIL_DOMAINS) {
    if (aliasDomain === domain) continue;
    user = await findCaseInsensitive(`${localPart}@${aliasDomain}`);
    if (user) return user;
  }

  return null;
};

/**
 * @desc    Login user
 * @route   POST /api/auth/login
 * @access  Public
 */
const login = async (req, res) => {
  try {
    const { institutionalEmail, email, password } = req.body;
    const loginEmail = institutionalEmail || email;

    console.log('🔑 LOGIN ATTEMPT:', normalizeInstitutionalEmail(loginEmail));

    if (!loginEmail || !password) {
      return res.status(400).json({
        success: false,
        message: 'Email and password are required',
      });
    }

    let user;
    try {
      user = await findUserForLogin(loginEmail, {
        id: true,
        name: true,
        institutionalEmail: true,
        password: true,
        role: true,
        adminRole: true,
        registrarRole: true,
        profileImage: true,
        isFirstLogin: true,
      });
    } catch (error) {
      // Fallback for older DB snapshots missing newer columns (e.g. isFirstLogin)
      if (error.code === 'P2022') {
        user = await findUserForLogin(loginEmail, {
          id: true,
          name: true,
          institutionalEmail: true,
          password: true,
          role: true,
          adminRole: true,
          registrarRole: true,
          profileImage: true,
        });
      } else {
        throw error;
      }
    }

    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Invalid credentials',
      });
    }

    const isPasswordValid = await comparePassword(password, user.password);
    if (!isPasswordValid) {
      return res.status(401).json({
        success: false,
        message: 'Invalid credentials',
      });
    }

    const adminRole = user.adminRole ?? null;
    const registrarRole = user.role === 'REGISTRAR' ? (user.registrarRole || 'SENIOR_REGISTRAR') : null;
    const accessToken = generateAccessToken(user.id, user.role, adminRole, registrarRole);
    const refreshToken = generateRefreshToken(user.id, user.password);

    console.log('✅ LOGIN SUCCESS:', user.institutionalEmail);

    // Fetch studentId if the user is a student
    let studentId = null;
    if (user.role === 'STUDENT') {
      const student = await prisma.student.findUnique({
        where: { userId: user.id },
        select: { studentId: true },
      });
      studentId = student?.studentId || null;
    }

    res.status(200).json({
      success: true,
      accessToken,
      refreshToken,
      token: accessToken,
      expiresIn: 900,
      user: {
        id: user.id,
        name: user.name,
        institutionalEmail: user.institutionalEmail,
        role: user.role,
        adminRole: user.role === 'ADMIN' ? adminRole : null,
        registrarRole,
        profileImage: user.profileImage,
        isFirstLogin: typeof user.isFirstLogin === 'boolean' ? user.isFirstLogin : (user.role === 'STUDENT'),
        studentId,
      },
    });
  } catch (error) {
    console.error('❌ LOGIN ERROR:', error.message);
    res.status(500).json({
      success: false,
      message: 'Internal server error during login',
    });
  }
};

/**
 * @desc    Get current user profile
 * @route   GET /api/auth/me
 * @access  Private
 */
const getMe = async (req, res) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: {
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
        student: {
          select: {
            id: true,
            studentId: true,
            firstName: true,
            fatherName: true,
            email: true,
            profileCompleted: true,
            cumulativeGPA: true,
            totalCredits: true,
            status: true,
            currentYear: true,
            currentSemester: true,
            program: { select: { name: true, code: true } },
            department: { select: { name: true, code: true } },
          },
        },
        instructor: {
          select: {
            id: true,
            employeeId: true,
            title: true,
            department: { select: { name: true, code: true } },
          },
        },
      },
    });

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    res.status(200).json({ success: true, user: sanitizeUserGraph(user) });
  } catch (error) {
    console.error('❌ GET ME ERROR:', error.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
};

/**
 * @desc    Refresh access token
 * @route   POST /api/auth/refresh-token
 * @access  Public
 */
const refreshToken = async (req, res) => {
  try {
    const { refreshToken: tokenFromBody } = req.body;

    if (!tokenFromBody) {
      return res.status(400).json({
        success: false,
        message: 'Refresh token is required',
      });
    }

    const decoded = verifyRefreshToken(tokenFromBody);

    const user = await prisma.user.findUnique({
      where: { id: decoded.id },
      select: { id: true, role: true, adminRole: true, registrarRole: true, password: true },
    });

    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'User not found',
      });
    }

    // A password change rotates the version, invalidating older refresh tokens.
    if (decoded.pv !== passwordVersion(user.password)) {
      return res.status(401).json({
        success: false,
        message: 'Session expired. Please sign in again.',
      });
    }

    const adminRole = user.adminRole ?? null;
    const registrarRole = user.role === 'REGISTRAR' ? (user.registrarRole || 'SENIOR_REGISTRAR') : null;
    const accessToken = generateAccessToken(user.id, user.role, adminRole, registrarRole);

    res.status(200).json({
      success: true,
      accessToken,
      token: accessToken,
      expiresIn: 900,
    });
  } catch (error) {
    console.error('❌ REFRESH TOKEN ERROR:', error.message);
    res.status(401).json({
      success: false,
      message: 'Invalid or expired refresh token',
    });
  }
};

/**
 * @desc    Forgot password - send reset link
 * @route   POST /api/auth/forgot-password
 * @access  Public
 */
const forgotPassword = async (req, res) => {
  try {
    const { institutionalEmail, email } = req.body;
    const loginEmail = institutionalEmail || email;

    if (!loginEmail) {
      return res.status(400).json({
        success: false,
        message: 'Institutional email is required',
      });
    }

    const user = await findUserForLogin(loginEmail, {
      id: true,
      name: true,
      institutionalEmail: true,
      recoveryEmail: true,
    });

    if (!user) {
      // Security: Don't reveal whether the email exists
      return res.status(200).json({
        success: true,
        message: 'If an account exists, a password reset link has been sent to your recovery email.',
      });
    }

    // Generate secure reset token
    const resetToken = crypto.randomBytes(32).toString('hex');
    const hashedToken = crypto.createHash('sha256').update(resetToken).digest('hex');

    await prisma.passwordResetToken.create({
      data: {
        token: hashedToken,
        userId: user.id,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000), // 1 hour
      },
    });

    // Send email (fail silently for security)
    try {
      await sendPasswordResetEmail(user.recoveryEmail, resetToken, user.name);
      console.log('✅ Password reset email sent to:', user.recoveryEmail);
    } catch (emailError) {
      console.error('Failed to send password reset email:', emailError);
    }

    res.status(200).json({
      success: true,
      message: 'If an account exists, a password reset link has been sent to your recovery email.',
    });
  } catch (error) {
    console.error('❌ FORGOT PASSWORD ERROR:', error.message);
    res.status(500).json({
      success: false,
      message: 'Server error',
    });
  }
};

/**
 * @desc    Reset password with token
 * @route   POST /api/auth/reset-password/:token
 * @access  Public
 */
const resetPassword = async (req, res) => {
  try {
    const { token } = req.params;
    const { newPassword } = req.body;

    const passwordError = passwordPolicyError(newPassword);
    if (passwordError) {
      return res.status(400).json({ success: false, message: passwordError });
    }

    const hashedToken = crypto.createHash('sha256').update(token).digest('hex');

    const resetTokenRecord = await prisma.passwordResetToken.findFirst({
      where: {
        token: hashedToken,
        expiresAt: { gt: new Date() },
        used: false,
      },
      include: { user: { select: { institutionalEmail: true } } },
    });

    if (!resetTokenRecord) {
      return res.status(400).json({
        success: false,
        message: 'Invalid or expired reset token',
      });
    }

    const hashedPassword = await hashPassword(newPassword);

    await prisma.$transaction([
      prisma.user.update({
        where: { id: resetTokenRecord.userId },
        data: { password: hashedPassword, isFirstLogin: false },
      }),
      prisma.passwordResetToken.update({
        where: { id: resetTokenRecord.id },
        data: { used: true },
      }),
    ]);

    console.log('✅ PASSWORD RESET SUCCESSFUL for:', resetTokenRecord.user.institutionalEmail);

    res.status(200).json({
      success: true,
      message: 'Password has been reset successfully. You can now log in with your new password.',
    });
  } catch (error) {
    console.error('❌ RESET PASSWORD ERROR:', error.message);
    res.status(500).json({
      success: false,
      message: 'Server error',
    });
  }
};

/**
 * @desc    Change password (for first login or manual change)
 * @route   POST /api/auth/change-password
 * @access  Private
 */
const changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    const userId = req.user.id;

    if (!currentPassword || !newPassword) {
      return res.status(400).json({
        success: false,
        message: 'Current and new passwords are required',
      });
    }

    const passwordError = passwordPolicyError(newPassword);
    if (passwordError) {
      return res.status(400).json({ success: false, message: passwordError });
    }
    if (newPassword === currentPassword) {
      return res.status(400).json({
        success: false,
        message: 'New password must be different from the current password',
      });
    }

    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const isPasswordValid = await comparePassword(currentPassword, user.password);
    if (!isPasswordValid) {
      return res.status(401).json({ success: false, message: 'Invalid current password' });
    }

    const hashedPassword = await hashPassword(newPassword);

    await prisma.user.update({
      where: { id: userId },
      data: { 
        password: hashedPassword,
        isFirstLogin: false 
      },
    });

    res.status(200).json({
      success: true,
      message: 'Password changed successfully',
      refreshToken: generateRefreshToken(userId, hashedPassword),
    });
  } catch (error) {
    console.error('❌ CHANGE PASSWORD ERROR:', error.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
};

module.exports = {
  login,
  getMe,
  refreshToken,
  forgotPassword,
  resetPassword,
  changePassword,
};