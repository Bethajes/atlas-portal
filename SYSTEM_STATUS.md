# Atlas Portal — System Status

**Institution:** New Generation University College (NGU)  
**Canonical email domain:** `@ngu.edu.et`  
**Legacy login aliases:** `@atlas.edu` / `@atlas.edu.et` remain valid for seeded/demo accounts  
**Last updated:** 2026-12-12 — Phase 0 stabilization + Phase 1 documents + Phase 2 notifications + Phase 3 registrar access

---

## ✅ Verified Status

| Check | Result |
|---|---|
| Backend unit tests (`cd backend && npm test`) | 85 passing |
| Frontend tests (`cd frontend && npm test`) | 82 passing / 19 files |
| Frontend production build (`npm run build`) | Passing |
| Backend syntax check (all `src/**/*.js`) | Passing |
| Database migrations | Up to date |

Phase 0 focused on correctness and policy enforcement without rebuilding the
existing application or deleting historical records. Phase 1 adds server-generated
printable official documents from the same live records. Phase 2 hardens
notifications and adds probation/grade-posted events. Phase 3 adds configurable
registrar sub-roles and permissions.

---

## 🔐 CREDENTIALS — NO PUBLISHED DEFAULTS

No passwords are documented in this repository. Demo accounts exist only in
development/test and only when an operator explicitly runs
`npm run seed:demo` with a strong `SEED_DEMO_PASSWORD` from the environment;
the seed refuses to run in staging/production and never overwrites existing
passwords. Production administrators are provisioned separately with
`npm run admin:bootstrap`. See `DEPLOYMENT.md`.

Accounts created through the admission workflow receive an institutional address
on the canonical domain, e.g. `first.father@ngu.edu.et`, with a temporary
password shown once to the registrar and changed at first login.

---

## 🎯 PHASE 0 CHANGES

### 1. Configurable Institutional Policy
- New `SystemSetting` model (JSON values) plus additive migration
  `20261212091301_add_system_settings`.
- `backend/src/services/settings.service.js` centralizes defaults and reads.
- Seeding calls `ensureDefaultSettings()`; existing values are preserved.
- Configurable values include:
  - registration min/max credits per semester
  - financial-clearance requirement and grace amount
  - progression credits by year and minimum progression CGPA
  - graduation minimum CGPA and passing grade/score

### 2. Admissions Lifecycle
- `POST /api/registrar/admissions/apply` stores the application only and
  notifies reviewers. It no longer creates a user, student, or password.
- Student accounts are created only when a registrar accepts an application
  (`PUT /api/registrar/admissions/:id/process`).
- Acceptance is transactional and idempotent: exactly one user + student is
  created even if the request is retried or races. Credentials are returned
  once and displayed once in the registrar UI.
- Self-registration is disabled: `POST /api/auth/register` returns `403`.
  Frontend routes `/register` and `/student-registration` redirect to `/apply`.
- Student IDs use `DEPT-YY-####`; institutional emails use `@ngu.edu.et`.

### 3. Course Registration
- New shared service `backend/src/services/registration.service.js` enforces:
  - registration window state (open/upcoming/closed)
  - lifecycle eligibility (suspended/withdrawn/dropped/applicant/admitted)
  - curriculum membership for the student's year and semester
  - duplicate and previously-completed course checks
  - prerequisites (passing grade required, configurable threshold)
  - minimum/maximum semester credits
  - section availability and capacity
  - prior-balance financial hold
- Students can select a section per course; `RegistrationCourse.sectionId`
  was added with additive migration `20261212091634_add_registration_section`.
- `POST /api/registration/confirm` accepts `selections` and keeps a curriculum
  fallback for older clients.
- Registrar approval uses the same validation service and creates section +
  legacy enrollment records exactly once (idempotent on repeat approval).
- Receipt upload stores `proofUrl` and a unique payment reference.

### 4. Grading and GPA
- One 4.0 grade scale in `backend/src/utils/gpa.js`, used by all writers.
- `backend/src/services/grading.service.js` provides score bands, grade
  application, weighted CGPA, and earned-credit calculation.
- Final grades update both `SectionEnrollment` and legacy `Enrollment`, then
  recalculate and persist `Student.cumulativeGPA` and `Student.totalCredits`.
- Student profile, grades, lifecycle, and transcript endpoints now compute from
  the same live record instead of averaging grade rows differently.

### 5. Student Lifecycle
- Progression and graduation thresholds come from `SystemSetting`.
- `progressStudent` and `graduateStudent` run transactionally, update
  `currentSemesterId`, and write audit entries when a real user performs them.
- Graduation eligibility always returns a complete payload: eligibility,
  reason, completed/required credits, CGPA, and missing-required counts.
- Low-credit/low-CGPA progression sets `PROBATION`.

### 6. Section Optimization
- Mock analysis was removed. `GET /api/sections/optimization` computes real
  overcrowding, underfill, instructor workload, and schedule/room conflicts.
- Recommendations are read-only; there are no fake "Apply" actions.

### 7. Tests and Documentation
- Backend: 85 `node:test` tests covering admissions helpers, registration, warnings, and exit exams
  validation, approval idempotency, prerequisites, grading boundaries,
  registration windows, promotion, probation, graduation, documents,
  notification ownership/validation, and registrar permissions.
- Frontend suite remains green (82 tests) and the production build passes.
- Added `npm test` to the backend package.

---

## 🎯 PHASE 1 CHANGES — DOCUMENT GENERATION

- New `backend/src/services/document.service.js` builds documents from live
  student, grading, and registration records and renders escaped, printable
  HTML with NGU branding.
- Download endpoints (authenticated; downloads are audit-logged):
  - `GET /api/student/academic-record/document`
  - `GET /api/student/transcript/document` (graduates only)
  - `GET /api/registrar/students/:studentId/academic-record/document`
  - `GET /api/registrar/students/:studentId/transcript/document`
  - `GET /api/registration/my-slip/document`
  - `GET /api/registrar/registrations/:id/slip/document`
  - `GET /api/registrar/admissions/:id/letter/document` (accepted applicants; never includes the temporary password)
- Frontend download actions are wired in the student dashboard, transcript
  page, registration slip, registrar student directory (academic record and,
  for graduates, official transcript), registrar semester approvals (slip),
  and the one-time admission credentials panel (admission letter).
- Documents are generated HTML that can be printed or saved as PDF in the
  browser; no sample/static document data is used.

---

## 🎯 PHASE 2 CHANGES — NOTIFICATIONS

- Notification writes validate recipient, title, message, and type
  (`INFO`, `SUCCESS`, `WARNING`, `ERROR`).
- Read-state changes are scoped to the current user; another user cannot mark
  someone else’s notification read.
- New endpoints:
  - `GET /api/users/notifications/unread-count`
  - `PUT /api/users/notifications/read-all`
- `GET /api/users/notifications` supports `limit` and `unreadOnly` and returns
  unread metadata.
- Academic events now notify students: probation placement, promotion,
  graduation (existing), registration submitted/approved/rejected (existing),
  and final grades posted through instructor/grade entry.
- The student portal notification dropdown includes “Mark all read” and only
  updates local state after the server confirms. Admin and registrar dashboards
  also expose mark-all-read.
- Per-user preferences (`NotificationPreference`, migration
  `20261212134000_add_notification_preferences`) control in-app and email
  delivery: `GET/PUT /api/users/notifications/preferences`, with toggles on the
  student profile page.
- When SMTP credentials are configured, notifications also send a best-effort
  email copy to the user’s institutional address (never blocks the main flow).
- Applicant emails: application received confirmations and non-acceptance
  decisions (rejected/waitlisted/documents pending/under review) are emailed.
- Payment events notify students/reviewers: invoice generated, payment
  recorded/verified/rejected, and payment proof submitted.
- Notifications carry optional internal deep links (`Notification.link`,
  migration `20261212141000_add_notification_link`; only absolute internal
  paths are accepted) — e.g. grades/probation → dashboard, registration
  decisions → registration, payments → payments, graduation → transcript.
- Students have a full notification center at `/student/notifications`
  (all/unread filters, mark read/all, link navigation), linked from the
  portal sidebar and dropdown (“View all notifications”).

---

## 🎯 PHASE 3 CHANGES — REGISTRAR ROLES & PERMISSIONS

- Additive migration `20261212132000_add_registrar_roles` adds
  `User.registrarRole` (`SENIOR_REGISTRAR`, `ADMISSIONS_OFFICER`,
  `REGISTRATION_OFFICER`, `FINANCE_OFFICER`, `RECORDS_OFFICER`).
- The permission matrix is stored in `SystemSetting`
  (`registrar.permissions`) with safe defaults; existing registrar accounts
  without a sub-role are treated as `SENIOR_REGISTRAR`.
- Registrar routes enforce granular permissions (admissions, registrations,
  students, finance, semesters, documents, notifications, dashboard).
- Admin endpoints:
  - `GET /api/registrar/permissions`
  - `PUT /api/registrar/permissions`
  - `PUT /api/registrar/users/:userId/registrar-role`
- Admin UI: `/admin/registrar-access` (linked as “Registrar Access”).

---

## 🔁 CORE WORKFLOWS

### New Student Admission
1. Applicant submits the form at `/apply` (documents optional/uploaded as before).
2. Application is stored with status `SUBMITTED`; no account exists yet.
3. Registrar reviews the application in Admissions.
4. On **Accept**, the system transactionally:
   - creates the `User` and `Student`
   - assigns institutional email and student ID
   - sets program, department, year 1, active status
   - marks the application `ENROLLED`
5. Registrar receives the temporary password once and gives it to the student.
6. Student signs in and changes the password on first login.

### Semester Registration
1. Registrar activates the semester and registration window.
2. Student opens **Course Registration**, selects courses and sections
   (eligible courses are preselected; blocked courses show the reason).
3. Student confirms; policy validation runs server-side.
4. Registrar approves or rejects; approval creates enrollments idempotently.
5. Student sees the registration slip and approved courses.

---

## 📡 KEY API ENDPOINTS

### Public
- `GET /api/health`
- `GET /api/academic/departments`
- `GET /api/academic/programs`
- `GET /api/academic/semesters`
- `GET /api/academic/semesters/active`
- `POST /api/registrar/admissions/apply`

### Auth
- `POST /api/auth/login`
- `POST /api/auth/register` → **403 (self-registration disabled)**
- `POST /api/auth/change-password`
- `GET /api/auth/me`

### Notifications
- `GET /api/users/notifications`
- `GET /api/users/notifications/unread-count`
- `PUT /api/users/notifications/read-all`
- `PUT /api/users/notifications/:id/read`
- `GET /api/users/notifications/preferences`
- `PUT /api/users/notifications/preferences`

### Student Documents
- `GET /api/student/academic-record/document`
- `GET /api/student/transcript/document` (graduates only)

### Student Registration
- `GET /api/registration/available-courses`
- `GET /api/registration/my-draft`
- `GET /api/registration/my-slip/document`
- `POST /api/registration/draft`
- `POST /api/registration/confirm`
- `POST /api/registration/:id/receipt`

### Registrar
- `GET /api/registrar/admissions`
- `PUT /api/registrar/admissions/:id/process`
- `GET /api/registrar/admissions/:id/letter/document`
- `GET /api/registrar/registrations/pending`
- `PUT /api/registrar/registrations/:id/status`
- `GET /api/registrar/students`
- `GET /api/registrar/students/:studentId/academic-record/document`
- `GET /api/registrar/students/:studentId/transcript/document`
- `GET /api/registrar/registrations/:id/slip/document`
- `POST /api/registrar/students/:studentId/progress`
- `POST /api/registrar/students/:studentId/graduate`
- `POST /api/registrar/students/bulk-progress`
- `GET /api/registrar/dashboard/stats`
- `GET /api/registrar/permissions`
- `PUT /api/registrar/permissions` (Admin)
- `PUT /api/registrar/users/:userId/registrar-role` (Admin)

### Sections / Optimization
- `GET /api/sections`
- `GET /api/sections/optimization` (Admin/Registrar)

---

## 🗄️ DATABASE ADDITIONS

- `SystemSetting` — key/value JSON policy configuration.
- `RegistrationCourse.sectionId` — optional section choice; relation to
  `Section.registrationCourses`.
- Migration `20261212091301_add_system_settings`
- Migration `20261212091634_add_registration_section`
- Migration `20261212132000_add_registrar_roles` (`User.registrarRole`)
- Migration `20261212134000_add_notification_preferences` (`NotificationPreference`)
- Migration `20261212141000_add_notification_link` (`Notification.link`)

### Phase 4 (warnings + exit exams)
- Additive models/migration: `20261212150000_add_warnings_and_exit_exams` (`AcademicWarning`, `ExitExamRecord` + enums).
- Registrar/Admin can issue, list, and resolve academic warnings (`/api/registrar/warnings`); students can view/acknowledge their warnings (`/api/student/warnings`).
- Registrar/Admin can record/list exit exam results (`/api/registrar/exit-exams`); students can view status (`/api/student/exit-exam`).
- Graduation eligibility respects configurable exit-exam policy (`academic.exitExamRequired`, `academic.exitExamName`, `academic.exitExamPassScore`) when enabled (default off).
- Warning/exit-exam events create audit/notification records (with deep links).

### Phase 5 (reporting)
- Read-only reporting API (`/api/reports/*`, ADMIN/REGISTRAR): summary, students, enrollments, admissions, finance, grades.
- Supports JSON (default) and CSV export (`?format=csv`) for offline analysis.
- Frontend reports page at `/admin/reports` and `/registrar/reports` (live table + CSV download).

### Phase 6 (Ministry integration readiness)
- Additive migration `20261212170000_add_integration_logs` (`IntegrationLog` + enums).
- Integration-readiness service (`backend/src/services/integration.service.js`): config/status, integration log storage, and safe `prepareMinistrySync` that **never calls external Ministry APIs**. Unsupported/unconfigured integrations are logged as SKIPPED/PENDING with reason.
- Admin endpoints (`/api/integrations/ministry/readiness`, `/api/integrations/logs`, `/api/integrations/ministry/prepare-sync`) for readiness checks and audit/log visibility.
- Config keys: `integration.ministry.enabled` (default false), `integration.ministry.baseUrl`, `integration.ministry.authMode`. Real Ministry endpoints/credentials/spec remain required before live exchange.

### Phase 8 (security hardening - initial pass)
- `helmet` enabled (with cross-origin resource policy compatible with uploads), `x-powered-by` disabled.
- API rate limiting added (`/api` general limit; stricter `/api/auth` limit; env-tunable).
- JSON/urlencoded body size limits added (`1mb` default, env-tunable).
- Removed hardcoded JWT secret fallback in auth middleware; auth now uses `utils/jwt` verification and fails safely when secret is missing.
- Global error handler no longer leaks internal 500 messages in production; CORS violations return 403.
- Remaining hardening (needs separate pass): account lockout/password policy, CSRF strategy for cookie-based flows (JWT bearer used), upload storage access control, backup/recovery runbook, secrets rotation, and end-to-end security tests.

No historical records were deleted or rewritten by these migrations.

---

## 🚀 RUNNING AND TESTING

```bash
cd backend
npm run dev        # API on http://localhost:5000
npm test           # 85 node:test tests
SEED_DEMO_PASSWORD="<strong local password>" npm run seed:demo   # dev/test only; see DEPLOYMENT.md

cd ../frontend
npm run dev        # Vite dev server
npm test           # 82 tests
npm run build      # production build
```

To inspect data: `cd backend && npx prisma studio`.

---

## ⚠️ NOTES AND NEXT PHASES

- `npm run seed:demo` is development/test-only, requires `SEED_DEMO_PASSWORD`,
  and never overwrites existing accounts. Production deploys run migrations
  only (`prisma migrate deploy`); see `DEPLOYMENT.md` for bootstrap, rotation,
  backup, and rollback procedures.
- Optional property tests listed in `.kiro/specs/sis-lifecycle/tasks.md` are
  being tracked separately; the current suite uses focused unit tests.
- Remaining master-prompt scope (later phases): warnings/exit exams, reporting,
  Ministry integration readiness, and security hardening.
