# ATLAS_SYSTEM_INVENTORY.md

**System:** Atlas College Management Portal (New Generation University College)
**Repository:** `/home/bethel/atlas-portal`
**Audit baseline:** `main` @ `6c04874` ("Implement department transfer, withdrawal and readmission workflows"), working tree clean
**Audit date:** 2026-12-13 / 2026-12-14
**Method:** Direct source inspection, live API probes against a local backend on port 5099 backed by the local PostgreSQL database, test/build execution, dependency audit, and database introspection. No code was modified during this audit.

---

## 1. Executive snapshot

| Attribute | Value |
|---|---|
| Application type | Multi-role college management portal (SPA + REST API) |
| Backend | Node.js 20, Express 5, Prisma 5, PostgreSQL |
| Frontend | React 19, Vite 8, React Router 7, Tailwind, Axios |
| Roles | `STUDENT`, `INSTRUCTOR`, `ADMIN`, `REGISTRAR` (plus admin sub-roles and registrar sub-roles) |
| Backend size | 25 controllers, 20 service modules, 17 route files, 6 middleware modules |
| Frontend size | 36 pages, 51 components |
| Data model | 41 Prisma models, 26 enums, 1,146 schema lines |
| Migrations | 24 applied migrations |
| Tests | 14 backend test files; 21 frontend test files |
| Deployment | Backend on Render (`render.yaml`, free plan), frontend on Vercel |
| Production readiness verdict | **NOT READY** — see `ATLAS_PRODUCTION_READINESS.md` |

---

## 2. Repository layout

```
atlas-portal/
├── backend/
│   ├── server.js                 # Express bootstrap, /uploads, route mounting, CORS, errors
│   ├── prisma/
│   │   ├── schema.prisma         # 41 models, 26 enums (1,146 lines)
│   │   ├── migrations/           # 24 migrations
│   │   └── seed.js               # demo data; upserts known-password accounts
│   ├── src/
│   │   ├── controllers/          # 25 controllers
│   │   ├── services/             # 20 service modules (incl. prisma client)
│   │   ├── routes/               # 17 routers
│   │   ├── middleware/           # auth, role, adminRole, registrarPermission, error, validate
│   │   ├── utils/                # jwt, upload, gpa, audit, registrationWindow, payment.utils
│   │   └── ...
│   ├── tests/                    # 14 node:test files
│   └── uploads/                  # runtime files; 76 files (~21 MB) tracked in git
├── frontend/
│   ├── src/
│   │   ├── pages/                # 36 pages
│   │   ├── components/           # 51 components
│   │   ├── context/              # AuthContext, ThemeContext
│   │   ├── api/                  # axios instance with refresh interceptor
│   │   ├── utils/                # authenticatedFile (JWT in query string), downloadDocument
│   │   └── routes/ProtectedRoute.jsx
│   ├── vercel.json               # SPA rewrite only; no security headers
│   └── .env                      # tracked; contains only VITE_API_URL
├── render.yaml                   # Render blueprint; production seed on deploy
├── SYSTEM_STATUS.md              # status claims (partly stale)
├── IMPLEMENTATION_SUMMARY.md     # "100% complete" / "PRODUCTION READY" claims
├── CLASS_SECTION_ASSIGNMENT_DOCUMENTATION.md
├── ATLAS_SYSTEM_INVENTORY.md     # this document
├── ATLAS_FUNCTIONAL_AUDIT.md
├── ATLAS_SECURITY_AUDIT.md
├── ATLAS_DATABASE_AUDIT.md
├── ATLAS_TESTING_AUDIT.md
└── ATLAS_PRODUCTION_READINESS.md
```

---

## 3. Runtime architecture

```
Browser (React SPA, Vercel)
   │  HTTPS + Bearer JWT (access token 15m, refresh token 30d)
   ▼
Express API (Render)
   ├── /api/auth             authLimiter + auth routes
   ├── /api/academic         public + authenticated academic data
   ├── /api/registrar        registrar/admin workflows (permission matrix)
   ├── /api/student          student self-service
   ├── /api/payments, /api/pay, /api/webhooks   (same router mounted 3×)
   ├── /api/sections         section management
   ├── /api/courses, /api/grades, /api/assignments
   ├── /api/admin            admin academic setup
   ├── /api/reports          ADMIN/REGISTRAR reports
   ├── /api/integrations     ADMIN-only integration placeholders
   └── /uploads              authenticated file serving (any logged-in user)
   ▼
PostgreSQL (Render managed)          Local disk uploads (ephemeral on Render free plan)
```

### 3.1 Backend middleware chain

| Middleware | File | Behavior |
|---|---|---|
| `authenticateToken` | `src/middleware/auth.middleware.js` | Verifies Bearer JWT with `JWT_SECRET`; normalizes `req.user.id`; 401 on missing/expired, 403 on invalid |
| `authorizeRoles(...)` | same file | Coarse role gate (`STUDENT`, `INSTRUCTOR`, `ADMIN`, `REGISTRAR`) |
| `allowRoles(...)` | `src/middleware/role.middleware.js` | Alias of `authorizeRoles` |
| `isDepartmentHead` | `src/middleware/role.middleware.js` | Loads instructor + headed department; **not used by the department-head router** (router comment: "we'll use allowRoles temporarily") |
| `requireAdminRole(min)` | `src/middleware/adminRole.middleware.js` | ADMIN sub-role gate; **missing `adminRole` defaults to `SUPER_ADMIN`** |
| `requireRegistrarPermission(p)` | `src/middleware/registrarPermission.middleware.js` | Matrix-based registrar permission; ADMIN always passes |
| `requireRegistrationDecisionPermission` | same file | Chooses approve/reject permission from body status |
| `requireAdmissionsDecisionPermission` | same file | Chooses accept/review permission from body status |

### 3.2 Authorization model summary

- Authentication is a stateless JWT; there is no server-side session or token revocation list.
- Authorization is a mixture of coarse role checks, a registrar permission matrix, and an admin sub-role check.
- The registrar matrix is meaningful and enforced on most registrar routes.
- Admin sub-role checks are applied only to audit logs, deleted lists, restore, and student deletion; most admin mutations are open to any `ADMIN`.
- Department-head authorization is enforced inside controller queries (`Department.headId`), not by the dedicated middleware, and the routes admit every instructor.
- Several academic read endpoints admit **any authenticated role**, including students, to full course/section rosters.

---

## 4. Backend route inventory

The full route list is in `backend/src/routes/*.js`. The table below records every router, its base mount, and its authorization posture.

| Mount | Router | Auth posture | Notes |
|---|---|---|---|
| `/api/auth` | `auth.routes.js` | Public login/refresh/forgot/reset; authenticated change-password/me | `register` is deliberately disabled (403) |
| `/api/academic` | `academic.routes.js` | Mixed: semesters/departments/programs GET are public; writes and student/instructor lists are role-gated | **`GET /departments/:id` is public** and includes instructor `user` rows |
| `/api/registrar` | `registrar.routes.js` | Public admission apply; then `protect` + `REGISTRAR/ADMIN` + per-route permission | Most complete authorization design in the codebase |
| `/api/grades` | `grade.routes.js` | `STUDENT` for own grades; `INSTRUCTOR/ADMIN` for enter/read | No course-ownership check |
| `/api/dashboard` | `dashboard.routes.js` | Authenticated; role-specific payload | |
| `/api/student` | `student.routes.js` | `STUDENT` only | Self-scoped by `req.user.id` |
| `/api/announcements` | `announcement.routes.js` | Authenticated; author roles for create | |
| `/api/courses` | `course.routes.js` | Authenticated for list/get; `ADMIN/REGISTRAR` for writes | **`GET /:id` returns full roster to any authenticated user** |
| `/api/assignments` | `assignment.routes.js` | `STUDENT` for own; `INSTRUCTOR/ADMIN` for course operations | No course ownership or enrollment checks |
| `/api/department-head` | `departmentHead.routes.js` | `protect` + `INSTRUCTOR/ADMIN` | Controller-scoped by `headId`; middleware unused |
| `/api/payments` | `payment.routes.js` | Student flows; public webhooks; ADMIN/REGISTRAR admin flows | Mounted also at `/api/pay` and `/api/webhooks`; duplicate paths shadow earlier handlers |
| `/api/users` | `user.routes.js` | Authenticated | Notification preferences and read state |
| `/api/registration` | `registration.routes.js` | `STUDENT` after protect; registrar notify | Registrar permission on notify |
| `/api/admin` | `admin.routes.js` | `ADMIN` | Sub-role checks only on a subset |
| `/api/sections` | `section.routes.js` | Authenticated for list/get; role-gated writes | **`GET /:id`, `/:id/suggestions`, `/validate` open to any authenticated user** |
| `/api/reports` | `reports.routes.js` | `ADMIN/REGISTRAR` | Ignores registrar granular permissions |
| `/api/integrations` | `integration.routes.js` | `ADMIN` | Ministry sync is a placeholder |
| `/api/health` | `server.js` | Public | Health probe used by Render |

### 4.1 Sensitive endpoints verified live

| Probe | Result |
|---|---|
| `GET /api/academic/departments/:id` (no auth) | 200; instructor `user.password` = `$2b$10$…` (bcrypt hash), `institutionalEmail`, `role` |
| `GET /api/academic/students/:id` (student token) | 200; another student's `user` object including bcrypt `password` hash and email |
| `GET /uploads/admissions/<idDocument>.jpg` (student token) | 200, `image/jpeg`, 52,151 bytes |
| Same file, no auth | 401 |
| Same file with `?token=<JWT>` | 200 |
| `GET /api/courses/:id` (student token) | 200; 4 enrollment records with student names and institutional emails |
| `GET /api/sections/:id` (student token) | 200; roster with student name, email, latest payment status |
| `POST /api/payments/initiate` (student token) | 400 "Valid amount is required" → the **unified** handler is reached, not the legacy handler |
| `GET /api/pay/status/:reference` (student token) | 500 "Payment record not found" → the **unified** status handler is reached |
| `POST /api/webhooks/legacy-webhook` (no auth) | 404 "Reference not found" for an unknown reference; route is public |

---

## 5. Frontend inventory

### 5.1 Route guards (`frontend/src/App.jsx`, `routes/ProtectedRoute.jsx`)

`ProtectedRoute` checks authentication, first-login redirect, and an optional `allowedRoles` list. The role list is enforced per route. Exceptions and gaps:

| Route | Guard | Note |
|---|---|---|
| `/dashboard/department-head` | Auth only | **No role check**; any logged-in user can mount the page (backend still authorizes data) |
| `/payment-status` | `STUDENT` | Reuses `ChapaPaymentPage` |
| `/registrar/*` | `REGISTRAR` | ADMIN cannot use registrar UI except transfers/withdrawals/readmissions |
| `/admin/*` | `ADMIN` | |
| `/instructor` | `INSTRUCTOR` | Department heads are `INSTRUCTOR` and are redirected here, not to the department-head page |
| `/student/*` | `STUDENT` | |

### 5.2 Page inventory (36)

- **Public:** `Login`, `ForgotPassword`, `ResetPassword`, `Apply`
- **Student:** `StudentDashboard`, `StudentRegistration`, `StudentProfile`, `StudentTranscript`, `StudentNotifications`, `StudentWarnings`, `StudentExitExam`, `StudentDeficiencies`, `StudentTransfers`, `StudentWithdrawals`, `StudentReadmission`, `PaymentPage`, `ChapaPaymentPage`, `ArifPaymentPage`
- **Instructor / department head:** `InstructorDashboard`, `DepartmentHeadDashboard`
- **Admin:** `AdminDashboard`, `AnalyticsDashboard`, `RegistrarAccessSettings`, `AcademicSetup` (registrar route), `ReportsPage`
- **Registrar:** `RegistrarDashboard`, `RegistrarAdmissions`, `RegistrarApproval`, `RegistrarPayments`, `RegistrarStudents`, `RegistrarWarnings`, `RegistrarExitExams`, `RegistrarTransfers`, `RegistrarWithdrawals`, `RegistrarReadmissions`
- **Shared:** `ChangePassword`

### 5.3 Token handling

- Access and refresh tokens are stored in `localStorage` (remember me) or `sessionStorage` (session only).
- `frontend/src/utils/authenticatedFile.js` appends the access token to `/uploads` URLs as a query parameter.
- Axios refreshes on 401 and retries once; refresh tokens are not rotated.

---

## 6. Data model inventory (summary)

41 models / 26 enums. Grouped by domain:

| Domain | Models |
|---|---|
| Identity & access | `User`, `PasswordResetToken`, `Notification`, `NotificationPreference` |
| Academic structure | `Department`, `Program`, `ProgramCourse`, `Course`, `CoursePrerequisites`, `AcademicSemester`, `Section`, `SectionSchedule`, `SectionEnrollment` |
| Students & lifecycle | `Student`, `Enrollment`, `SemesterRegistration`, `RegistrationCourse`, `Grade`, `AcademicWarning`, `ExitExamRecord`, `DeficiencyReport` |
| Admissions | `AdmissionApplication` |
| Finance | `FeeStructure`, `Invoice`, `Payment`, `StudentPayment` |
| Registration requests | `LateRegistrationRequest`, `CourseChangeRequest` |
| Lifecycle requests | `DepartmentTransferRequest`, `TransferApproval`, `CourseEquivalency`, `WithdrawalRequest`, `ReadmissionRequest` |
| Teaching | `Assignment`, `Submission`, `Material`, `Announcement` |
| Governance/ops | `AuditLog`, `IntegrationLog`, `SystemSetting` |

Every model is defined in `backend/prisma/schema.prisma`; no model was added or removed during this audit.

---

## 7. External integrations

| Integration | Implementation | Verified state |
|---|---|---|
| Chapa (payments) | `src/services/chapa.service.js` calls the real Chapa HTTP API when configured | Client-side code is real; **no sandbox credentials available**, so the live flow is UNVERIFIED |
| ArifPay / Awash (payments) | `src/services/providers/awashService.js` calls the configured ArifPay endpoint | UNVERIFIED; retry logic is defective (see functional audit) |
| Bank reference verification | `mockBankVerify` in `payment.controller.js` | **MOCK**; accepts any `AWB/TLB/CBE/BOA-\d{5,}` |
| Ministry of Education sync | `src/services/integration.service.js` | **Placeholder only**; never calls the Ministry. Readiness/prepare-sync endpoints only |
| Email | `src/services/email.service.js` via Nodemailer | Code present; SMTP credentials not configured in this environment |
| Document generation | `src/services/document.service.js` | Server-side HTML with escaping; downloadable via scoped endpoints |

---

## 8. Deployment and environment inventory

| Item | Current state | Evidence |
|---|---|---|
| Backend host | Render web service, **free plan** | `render.yaml:6` |
| Backend build | `npm install && npx prisma generate && npx prisma migrate deploy && npm run seed` | `render.yaml:7` |
| Database | Render PostgreSQL, **free plan** | `render.yaml` databases section |
| File storage | Local disk `backend/uploads` | `server.js:87`, `utils/upload.js:6` |
| Frontend host | Vercel with SPA rewrite | `frontend/vercel.json` |
| Security headers | Backend: Helmet. Frontend: none configured | `server.js:37`, `vercel.json` |
| CI/CD | None in repository | No workflow files |
| Backups | None configured in repository | `render.yaml` |
| Monitoring | None beyond `/api/health` | `server.js` |
| Tracked secrets | No `.env` with secrets found in git history; `backend/.env.example` only. `frontend/.env` is tracked but contains only `VITE_API_URL` | `git ls-files`, `git log -S` |
| Tracked PII | **76 files (~21 MB)** under `backend/uploads` committed despite `backend/.gitignore` containing `uploads/` | `git ls-files backend/uploads` |

---

## 9. Feature classification summary

Classification: **WORKING** (verified end-to-end at the tested scope), **PARTIAL** (implemented with material gaps), **BROKEN** (does not behave as intended), **MISSING** (not implemented), **UNVERIFIED** (cannot be established without external access or destructive testing).

| Feature | Classification | Basis |
|---|---|---|
| Login, refresh, change password | WORKING (basic) | Live login and token issuance; policy gaps noted in security audit |
| Password reset by email | PARTIAL | Code complete; SMTP not configured here; weak 6-char minimum |
| Admissions apply / accept | WORKING | Transactional acceptance with idempotency guard; code inspection + tests |
| Student registration (draft/confirm/approve) | PARTIAL | Transactional approval and policy validation exist; capacity race and add/drop gaps |
| Add/drop/late registration | PARTIAL | Requests and review exist; late fee never invoiced; DROP leaves legacy enrollment |
| Invoicing / recording payments | PARTIAL | Works for manual registrar entry; no amount validation; non-transactional |
| Bank-reference payment verification | BROKEN | Mock verifier accepts fabricated IDs |
| Public legacy webhook | BROKEN | Unsigned, trusts caller-supplied status |
| Chapa payment flow | PARTIAL / UNVERIFIED | Real client code, but payment is not tied to an invoice and status endpoints are shadowed |
| Awash / unified payment flow | PARTIAL / UNVERIFIED | Real provider call; retry bug; no invoice linkage |
| Grading & GPA computation | WORKING | 4.0 scale service, transactional grade application, tests |
| Grade entry authorization | BROKEN | Any instructor can grade any course |
| Section management | PARTIAL | CRUD, validation, optimization; capacity races; broad read access |
| Assignments/submissions | PARTIAL | Core submit/grade works; no ownership or enrollment checks |
| Documents (slip, letter, record, transcript) | WORKING | Scoped endpoints, HTML escaping, registrar permission `documents.download` |
| Notifications / email | WORKING (service) | Tests exist; delivery depends on SMTP configuration |
| Student lifecycle (progress/graduate) | PARTIAL | Transactional write, but read-then-update race; notifications after commit |
| Warnings / exit exams / deficiencies | WORKING | Registrar and student endpoints; tests |
| Transfers / withdrawals / readmissions | WORKING | Guarded `updateMany` state transitions and transactions preserve history |
| Reports | PARTIAL | Role-gated at router level; ignores registrar granular permissions |
| Department-head dashboard | PARTIAL | Controller scoped by `headId`, but any instructor reaches routes; no frontend role guard |
| Admin academic setup | PARTIAL | CRUD works; sub-role enforcement incomplete; soft-delete/restore present |
| Registrar access matrix | WORKING | Enforced on registrar routes; tested |
| Settings/policy administration | MISSING | Defaults exist in code/DB; **no API or UI to change them** |
| Ministry integration | MISSING | Honest placeholder; no live API |
| `/uploads` document authorization | BROKEN | Authenticated but not authorized per document |
| Production deployment safety | BROKEN | Seed on every deploy resets demo passwords |

---

## 10. Documentation claims vs evidence

| Document | Claim | Evidence |
|---|---|---|
| `IMPLEMENTATION_SUMMARY.md` | "PROJECT COMPLETION STATUS: 100%", "PRODUCTION READY" | Not supported: P0 authorization, payment, and deployment defects are open |
| `SYSTEM_STATUS.md` | Backend 85 tests, frontend 82 tests | **Stale**: current run is 101 backend / 88 frontend |
| `SYSTEM_STATUS.md` | "Database migrations up to date" | Confirmed: 24 migrations, schema up to date |
| `SYSTEM_STATUS.md` | Discloses seeded demo credentials (`Test123!`) | Confirmed, and the same accounts are re-seeded on production deploy |
| `CLASS_SECTION_ASSIGNMENT_DOCUMENTATION.md` | Section assignment system "implementation complete" | Partly supported; UI has "coming soon" actions and capacity is not DB-enforced |

---

## 11. Scope verified and not verified

**Verified directly:** repository structure; route/middleware wiring; authorization behavior on the probed endpoints; database connectivity, migration status, counts, and index inventory; backend/frontend tests; frontend build; frontend lint; dependency audit; payment/registration/lifecycle code paths; deployment configuration.

**Not verified (blocked):**
- Live payment-provider transactions (no sandbox credentials).
- Live Ministry API synchronization (no specifications or credentials).
- Backup/restore drill (no backup exists).
- Load and concurrency behavior under production traffic.
- Production deployment and rollback.
- Malware scanning of uploads (not implemented).
- Frontend browser E2E flows (no E2E suite).

---

## 12. Audit limitations

- Findings are evidence-based but the audit is time-boxed; some rarely used controllers were reviewed statically rather than exercised.
- Live probes ran against a seeded local database, not production. Authorization defects are structural and independent of data volume.
- Severity reflects current deployment context (student PII and financial records in the same database).
- No destructive database operations were performed. `Course.currentEnrollment` was reconciled read-only against `Enrollment` rows.
