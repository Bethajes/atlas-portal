const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
require('dotenv').config();
const { authenticateToken } = require('./src/middleware/auth.middleware');

const app = express();
app.disable('x-powered-by');
if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}
// 1. Import ALL routes at the top
const authRoutes = require('./src/routes/auth.routes');
const academicRoutes = require('./src/routes/academic.routes');
const registrarRoutes = require('./src/routes/registrar.routes');
const gradeRoutes = require('./src/routes/grade.routes');
const dashboardRoutes = require('./src/routes/dashboard.routes');
const studentRoutes = require('./src/routes/student.routes');
const announcementRoutes = require('./src/routes/announcement.routes');
const courseRoutes = require('./src/routes/course.routes');
const assignmentRoutes = require('./src/routes/assignment.routes');
const departmentHeadRoutes = require('./src/routes/departmentHead.routes');
const paymentRoutes = require('./src/routes/payment.routes');
const userRoutes = require('./src/routes/user.routes');
const registrationRoutes = require('./src/routes/registration.routes');
const adminRoutes = require('./src/routes/admin.routes');
const sectionRoutes = require('./src/routes/section.routes');
const reportsRoutes = require('./src/routes/reports.routes');
const integrationRoutes = require('./src/routes/integration.routes');
const { getPrograms } = require('./src/controllers/academic.controller');


// 2. Middleware
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
}));

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.API_RATE_LIMIT_MAX || 300),
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many requests. Please try again later.' },
});
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.AUTH_RATE_LIMIT_MAX || 30),
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many authentication attempts. Please try again later.' },
});

const _normalizeOrigin = (val, fallback) => {
  if (!val) return fallback;
  if (val.startsWith('http://') || val.startsWith('https://')) return val;
  if (val.includes('localhost') || val.includes('127.0.0.1')) return `http://${val}`;
  return `https://${val}`;
};
const configuredOrigin = _normalizeOrigin(process.env.FRONTEND_URL, 'http://localhost:5173');
const allowedOrigins = new Set([
  configuredOrigin,
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:5175',
  'http://localhost:5176',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:5174',
  'http://127.0.0.1:5175',
  'http://127.0.0.1:5176',
]);
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.has(origin)) return callback(null, true);
      return callback(new Error(`CORS blocked for origin: ${origin}`));
    },
    credentials: true, // Recommended for Auth/JWT cookies
  })
);
app.use(express.json({ limit: process.env.JSON_BODY_LIMIT || '1mb' }));
app.use(express.urlencoded({ extended: true, limit: process.env.JSON_BODY_LIMIT || '1mb' }));

// Authenticated file access (replaces public static uploads).
const UPLOADS_ROOT = path.join(__dirname, 'uploads');
const authenticateTokenOrQuery = (req, res, next) => {
  if (!req.headers.authorization && req.query?.token) {
    req.headers.authorization = `Bearer ${String(req.query.token)}`;
  }
  return authenticateToken(req, res, next);
};
app.use('/uploads', authenticateTokenOrQuery, (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).json({ success: false, message: 'Method not allowed' });
  }
  let raw;
  try {
    raw = decodeURIComponent(req.path || '');
  } catch {
    return res.status(400).json({ success: false, message: 'Invalid file path' });
  }
  const normalized = path.normalize(raw).replace(/^(\.\.[/\\])+/, '');
  const resolved = path.resolve(UPLOADS_ROOT, '.' + normalized);
  if (resolved !== UPLOADS_ROOT && !resolved.startsWith(UPLOADS_ROOT + path.sep)) {
    return res.status(400).json({ success: false, message: 'Invalid file path' });
  }
  fs.stat(resolved, (err, stat) => {
    if (err || !stat.isFile()) {
      return res.status(404).json({ success: false, message: 'File not found' });
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=300');
    return res.sendFile(resolved);
  });
});
app.use((req, res, next) => {
  if (process.env.NODE_ENV === 'production') {
    // In production: log errors only (done in global error handler)
    return next();
  }
  const start = Date.now();
  console.log(`➡️ ${req.method} ${req.originalUrl}`);
  res.on('finish', () => {
    console.log(`⬅️ ${req.method} ${req.originalUrl} ${res.statusCode} (${Date.now() - start}ms)`);
  });
  next();
});

// 3. Consolidated API Routes
app.use('/api', apiLimiter);
app.use('/api/auth', authLimiter, authRoutes);
app.use('/api/academic', academicRoutes);
app.use('/api/registrar', registrarRoutes);
app.use('/api/grades', gradeRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/student', studentRoutes);
app.use('/api/announcements', announcementRoutes);
app.use('/api/courses', courseRoutes);
app.use('/api/assignments', assignmentRoutes);
app.use('/api/department-head', departmentHeadRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/pay', paymentRoutes);
app.use('/api/webhooks', paymentRoutes);
app.use('/api/users', userRoutes);
app.use('/api/registration', registrationRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/sections', sectionRoutes);
app.use('/api/reports', reportsRoutes);
app.use('/api/integrations', integrationRoutes);
// Alias endpoint for clients expecting /api/programs
app.get('/api/programs', getPrograms);
// 4. Utility Routes
app.get('/api/health', (req, res) => {
  res.json({ 
    success: true, 
    message: 'Atlas Portal API is running',
    timestamp: new Date().toISOString()
  });
});

app.get('/', (req, res) => {
  res.json({ message: 'Welcome to Atlas Health College Portal API' });
});

// 5. 404 handler (Must be AFTER routes)
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: `Route ${req.originalUrl} not found`
  });
});

// 6. Global error handler (Must be the LAST middleware)
app.use((err, req, res, next) => {
  const isCorsError = typeof err.message === 'string' && err.message.startsWith('CORS blocked');
  const status = isCorsError ? 403 : (err.status || 500);
  const isProduction = process.env.NODE_ENV === 'production';
  const message = status >= 500 && isProduction
    ? 'Something went wrong on the server'
    : (err.message || 'Something went wrong on the server');

  if (status >= 500) {
    console.error('Global error stack:', err.stack);
  } else if (!isProduction) {
    console.warn(`Request error ${status}: ${err.message}`);
  }

  res.status(status).json({
    success: false,
    message,
    ...(isProduction ? {} : { error: err.message }),
  });
});

const PORT = process.env.PORT || 5000;
const HOST = '0.0.0.0';

const server = app.listen(PORT, HOST, () => {
  const isProduction = process.env.NODE_ENV === 'production';
  if (isProduction) {
    console.log(`🚀 Server running on port ${PORT}`);
  } else {
    console.log(`🚀 Server running on http://localhost:${PORT}`);
    console.log(`📚 Health check: http://localhost:${PORT}/api/health`);
  }
});

// Handle server startup errors (like EADDRINUSE)
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`❌ Port ${PORT} is already in use. Please kill the process or use a different port.`);
  } else {
    console.error('❌ SERVER ERROR:', err);
  }
  process.exit(1);
});
