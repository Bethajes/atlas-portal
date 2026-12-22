# Atlas Portal — Deployment Guide

**Status:** Increment 3 (R-06) removes production auto-seeding. The
configuration in this repository has been tested locally (see the "Deployment
verification" section). **Production deployment is not claimed safe until a
real staging/production deploy completes the checklist at the end of this
document** against a backed-up database.

## Environment separation

| Environment | `APP_ENV` | `NODE_ENV` | Demo seed allowed? | Notes |
|---|---|---|---|---|
| Development | `development` | `development` | Yes — `npm run seed:demo` with `SEED_DEMO_PASSWORD` | Local machine only |
| Test | `test` | `test` | Yes — same command, same guard | CI / throwaway databases |
| Staging | `staging` | `production` (recommended) | **No** | Production-like runtime, disposable copy of data rules |
| Production | `production` | `production` | **No — refused by code** | Institutional records; never seeded |

Rules enforced in code (`backend/src/config/environment.js`,
`backend/prisma/seed.js`):

- `APP_ENV`/`NODE_ENV` must be set explicitly; contradictory values are
  refused (except `APP_ENV=staging` with `NODE_ENV=production`).
- Staging/production boot (`server.js`) **fails closed** if any required
  variable is missing, is a placeholder, or is too weak/repetitive.
- The demo seed refuses to run outside development/test, before any
  database connection is opened, and requires a strong `SEED_DEMO_PASSWORD`
  (≥12 chars, upper/lower/digit/symbol). There is no default password.
- The demo seed only **creates missing** users
  (`backend/prisma/seedSupport.js`). It never updates an existing account,
  so it cannot reset an administrator's password even if run accidentally
  in development/test.

## Required production environment variables

| Variable | Required | Source / guidance |
|---|---|---|
| `APP_ENV` | Yes | `production` (set in `render.yaml`) |
| `NODE_ENV` | Yes | `production` (set in `render.yaml`) |
| `DATABASE_URL` | Yes | Injected from the linked Render database (`render.yaml`) |
| `JWT_SECRET` | Yes | `generateValue: true` in `render.yaml`; unique random ≥32 chars |
| `REFRESH_SECRET` | Yes | `generateValue: true`; must differ from `JWT_SECRET` |
| `FRONTEND_URL` | Yes | Public HTTPS frontend origin (no localhost in prod) |
| `PORT` | Platform | Set by Render |
| `EMAIL_USER`, `EMAIL_PASS` | For email features | Dashboard secrets (`sync: false`) |
| `CHAPA_SECRET_KEY`, `CHAPA_WEBHOOK_SECRET` | For Chapa | Dashboard secrets |
| `ARIFPAY_API_KEY`, `ARIFPAY_WEBHOOK_SECRET` | For ArifPay | Dashboard secrets |

Generate fresh secrets with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

**Never set in production:** `SEED_DEMO_PASSWORD` (unused there and the seed
refuses to run regardless) and never commit a real `.env`. Bootstrap
variables below are supplied only for the one provisioning command and
removed afterwards.

## Deployment & migration procedure

The Render build command is intentionally limited to:

```bash
npm install && npx prisma generate && npx prisma migrate deploy
```

1. **Back up first** (see Backup requirements). Free-plan databases have no
   automatic backup/PITR — take a manual dump before every deploy.
2. Confirm `APP_ENV=production`, `NODE_ENV=production`, and that all
   required variables above are set in the Render dashboard.
3. Deploy. `prisma migrate deploy` applies pending migrations only. It
   does **not** run any seed: the `prisma.seed` hook has been removed from
   `backend/package.json`, so `prisma db seed`/`migrate reset` cannot
   execute `prisma/seed.js` either.
4. `server.js` validates the environment at startup and exits non-zero on
   incomplete configuration, so Render will surface a failed deploy
   instead of serving a misconfigured instance. Check `/api/health`.
5. **Never** run `prisma migrate reset`, `prisma db push`, or
   `npm run seed:demo` against production. Migrations must be additive /
   forward-fixable; Prisma generates no down-migrations.

## Initial administrator provisioning

No administrator is created by deployment or seeding. Provision exactly one
initial administrator with an operator-controlled, audited command
(`backend/scripts/bootstrap-admin.js`):

```bash
cd backend
BOOTSTRAP_ADMIN_NAME="Institution Administrator" \
BOOTSTRAP_ADMIN_EMAIL="admin@ngu.edu.et" \
BOOTSTRAP_ADMIN_PASSWORD="<strong unique password, ≥12 chars>" \
npm run admin:bootstrap
```

- Credentials come **only** from the environment — never CLI arguments
  (they leak into shell history/process lists) and never source code.
- The password is stored bcrypt-hashed (cost 12) and the account is
  flagged `isFirstLogin`, so the first login forces a password change.
- The action is recorded in `AuditLog` (`ADMIN_BOOTSTRAPPED`).
- Re-running is a **safe no-op**: if the email exists, nothing is created
  or modified; an `ADMIN_BOOTSTRAP_SKIPPED` audit row is written instead.
- Unset all `BOOTSTRAP_ADMIN_*` variables immediately afterwards
  (`unset BOOTSTRAP_ADMIN_NAME BOOTSTRAP_ADMIN_EMAIL BOOTSTRAP_ADMIN_PASSWORD`).
- In development/test the same command works for local admin accounts;
  production additionally requires the complete secure configuration.

## Credential rotation

Normal rotation: the signed-in administrator uses
`POST /api/auth/change-password` (forces knowledge of the current password).

Emergency/lockout rotation (operator with authenticated server shell):

```bash
cd backend
ADMIN_ROTATE_EMAIL="admin@ngu.edu.et" \
ADMIN_ROTATE_CONFIRM="admin@ngu.edu.et" \
ADMIN_ROTATE_PASSWORD="<new strong unique password>" \
npm run admin:rotate-password
unset ADMIN_ROTATE_EMAIL ADMIN_ROTATE_CONFIRM ADMIN_ROTATE_PASSWORD
```

- Refuses non-admin accounts, unknown emails, weak passwords, and reuse of
  the current password; revokes unused password-reset tokens; writes an
  `ADMIN_PASSWORD_ROTATED` audit row; forces a change at next login.
- **Caveat:** access tokens are stateless (15 min) and refresh tokens last
  30 days. If compromise is suspected, also rotate `JWT_SECRET` and
  `REFRESH_SECRET` in the Render dashboard and redeploy — that invalidates
  all outstanding tokens.
- Rotate any credential that was ever published (the pre-R-06 demo
  passwords in old docs/deploy history) and delete or re-password any
  demo users that exist in the production database. Prefer deleting demo
  accounts from production entirely.

## Development/test demo seeding

```bash
cd backend
SEED_DEMO_PASSWORD="<strong local-only password>" npm run seed:demo
```

Creates departments, programs, courses, and demo users only if missing.
Existing users keep their current passwords. Development/test only — the
command exits non-zero in staging/production and without
`SEED_DEMO_PASSWORD`.

## Backup requirements

- **Current risk:** `render.yaml` uses the Render **free** database plan,
  which provides no automated backups or point-in-time recovery. This must
  be upgraded (or an external `pg_dump` schedule added) before production
  holds institutional records that cannot be recreated.
- Minimum: scheduled `pg_dump` of the production database to encrypted,
  off-platform storage; retain ≥30 days; **test a restore** into a scratch
  database quarterly and before major migrations.
- Back up uploaded documents (`/uploads` is currently local-disk on the
  service — move to durable object storage before relying on it).
- A backup that has never been restored is not a backup.

## Rollback procedure

Prisma migrations have no down-migrations; rollback is by redeploy and/or
restore, not by reversing DDL blindly.

1. **Bad deploy, migrations fine:** redeploy the previous git commit /
   Render build. No seed runs, so nothing resets.
2. **Migration failed mid-deploy:** `migrate deploy` runs each migration
   in a transaction where PostgreSQL allows; check
   `npx prisma migrate status`. Fix forward with a new migration rather
   than editing an applied migration file.
3. **Data damage suspected:** stop the service, restore the pre-deploy
   backup into the database (or a fresh database and repoint
   `DATABASE_URL`), redeploy the last known-good commit, verify counts
   (users, students, payments) and `/api/health`, then resume.
4. Never use `prisma migrate reset` or `db push` as a recovery shortcut on
   production — both can destroy institutional records.

## Recovery procedures

- **Server will not boot:** read the startup error; it names the missing
  variables (never their values). Set them in the dashboard and redeploy.
- **Accidental demo seed against a non-production database:** existing
  passwords were not changed (create-if-missing), but treat the copy as
  tainted; reset demo-only data by recreating the disposable database.
- **Suspected credential compromise:** rotate the affected password
  (above), rotate `JWT_SECRET`/`REFRESH_SECRET`, review `AuditLog` for
  `ADMIN_*` actions, and check for unknown `ADMIN` users.
- **Database loss without backup:** there is no recovery path on the free
  plan — this is why the backup requirement above is a launch blocker.

## Deployment verification (must pass before calling prod "safe")

Locally (automated): `cd backend && npm test` includes
`tests/deployment-security.test.js` proving production seed refusal,
no-overwrite behavior, fail-closed missing secrets, and that migrations
cannot trigger seeds. `npx prisma validate`, `npx prisma migrate status`,
and `npx prisma migrate diff` must be clean.

On staging/production, after a real deploy:

1. Build log shows `prisma migrate deploy` and **no** seed step.
2. `GET /api/health` returns success; an intentionally broken secret
   causes a loud startup failure (test on staging only).
3. The old published demo password cannot log in to any account.
4. The bootstrapped admin can log in and is forced to change password.
5. `npx prisma migrate status` in a one-off shell shows all migrations applied.
6. A verified backup exists and a restore drill has succeeded.

## Known remaining risks

- Free-plan database: no backups/PITR (launch blocker above).
- Local-disk uploads are ephemeral on Render free instances.
- JWT sessions are stateless; password rotation alone does not revoke
  already-issued refresh tokens (rotate `REFRESH_SECRET` for compromise).
- Historical docs/commits contain the retired demo password strings as
  audit evidence; they are not valid credentials for any environment
  provisioned under this procedure, and production must be checked for
  any accounts still using them.
