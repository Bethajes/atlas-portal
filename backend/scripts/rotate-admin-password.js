#!/usr/bin/env node
/**
 * Emergency administrator password rotation (operator-run only).
 *
 * Usage (from backend/, with production DATABASE_URL etc. configured):
 *   ADMIN_ROTATE_EMAIL="admin@ngu.edu.et" \
 *   ADMIN_ROTATE_CONFIRM="admin@ngu.edu.et" \
 *   ADMIN_ROTATE_PASSWORD="<new strong unique password>" \
 *   npm run admin:rotate-password
 *
 * Normal password changes should use the authenticated change-password
 * flow. This script is for lockout/compromise recovery when the operator
 * already has authenticated server/database access. The new password is
 * read only from the environment, is never printed, and the account is
 * flagged for a forced change at next login. Unset ADMIN_ROTATE_* after
 * use. See DEPLOYMENT.md (including the JWT rotation caveat).
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const prisma = require('../src/services/prisma');
const {
  rotateAdminPassword,
  readRotationCredentialsFromEnv,
} = require('../src/services/adminProvisioning.service');

async function main() {
  const { email, password } = readRotationCredentialsFromEnv(process.env);
  const { admin } = await rotateAdminPassword({
    client: prisma,
    env: process.env,
    email,
    newPassword: password,
  });

  console.log(`Administrator password rotated: ${admin.institutionalEmail} (${admin.id})`);
  console.log('The administrator must change this password at next login.');
}

main()
  .catch((error) => {
    console.error(`Rotation failed: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
