const jwt = require('jsonwebtoken');
const crypto = require('crypto');

const generateAccessToken = (id, role, adminRole = null, registrarRole = null) => {
  const payload = { id, role };
  if (adminRole != null) payload.adminRole = adminRole;
  if (registrarRole != null) payload.registrarRole = registrarRole;
  return jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '15m' });
};

// Binds a refresh token to the current password, so changing it signs out old sessions.
const passwordVersion = (passwordHash) =>
  crypto.createHash('sha256').update(String(passwordHash)).digest('hex').slice(0, 16);

const generateRefreshToken = (id, passwordHash) => {
  return jwt.sign({ id, pv: passwordVersion(passwordHash) }, process.env.REFRESH_SECRET, { expiresIn: '30d' });
};

const verifyAccessToken = (token) => {
  return jwt.verify(token, process.env.JWT_SECRET);
};

const verifyRefreshToken = (token) => {
  return jwt.verify(token, process.env.REFRESH_SECRET);
};

const generateResetToken = () => {
  return crypto.randomBytes(32).toString('hex');
};

const hashResetToken = (token) => {
  return crypto.createHash('sha256').update(token).digest('hex');
};

module.exports = {
  generateAccessToken,
  generateRefreshToken,
  passwordVersion,
  verifyAccessToken,
  verifyRefreshToken,
  generateResetToken,
  hashResetToken,
};