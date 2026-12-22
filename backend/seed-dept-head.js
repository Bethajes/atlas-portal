#!/usr/bin/env node
/**
 * DEPRECATED - disabled. This legacy script created a department-head
 * instructor with a hardcoded, publicly known password.
 *
 * Create instructors through the registrar/admin workflows, or use
 * npm run seed:demo in development/test only. See DEPLOYMENT.md.
 */
console.error(
  'seed-dept-head.js is disabled: it contained a hardcoded password. ' +
    'Use the registrar workflows or npm run seed:demo (development/test only).'
);
process.exit(1);
