# ATLAS_TESTING_AUDIT.md

**System:** Atlas College Management Portal
**Baseline:** `main` @ `6c04874` (clean tree)
**Audit date:** 2026-12-13 / 2026-12-14
**Method:** Executed the existing backend and frontend suites, the frontend linter, and the production build; inventoried every test file; mapped tests to features and to the findings in the other audit documents.
**Environment:** Node 20, local PostgreSQL for backend services, Vitest/jsdom for frontend.

---

## 1. Baseline results (executed)

| Check | Command | Result |
|---|---|---|
| Backend tests | `cd backend && npm test` | **PASS** — 101/101 tests, 14 files, 0 failed |
| Frontend tests | `cd frontend && npm test` | **PASS** — 88/88 tests, 21 files, 0 failed |
| Frontend lint | `cd frontend && npm run lint` | **FAIL** — 98 problems (85 errors, 13 warnings) |
| Frontend build | `cd frontend && npm run build` | **PASS** — but the main JS chunk is 1,346.44 kB (344.44 kB gzip), which triggers Vite's >500 kB warning |
| Backend syntax | `node --check` over `backend/src/**/*.js` | **PASS** |
| Database migration state | `npx prisma migrate status` | **PASS** — 24 migrations, up to date |

The passing suites are real and useful, but they do not cover the paths where the P0/P1 defects live (§3).

---

## 2. Test inventory

### 2.1 Backend (14 files, `node:test`, Prisma mocked per test)

| File | Area covered |
|---|---|
| `admissions.test.js` | Admission acceptance flow |
| `deficiency-late-request.test.js` | Deficiency reports, late registration requests |
| `document.service.test.js` | Document generation |
| `grading.test.js` | Grade scale, GPA computation |
| `integration.service.test.js` | Ministry integration placeholder |
| `lifecycle.test.js` | Progression/graduation logic |
| `notification.service.test.js` | Notification service |
| `prerequisite.test.js` | Prerequisite checks |
| `registrar-permissions.test.js` | Registrar permission matrix and decision middleware |
| `registration.approval.test.js` | Approval idempotency/state guards |
| `registration.validation.test.js` | Registration policy validation |
| `registration.window.test.js` | Registration window state machine |
| `transfer-withdrawal-readmission.test.js` | Lifecycle request workflows |
| `warning-exitexam.test.js` | Warnings and exit exams |

**Not covered by any backend test:** authentication/token lifecycle, payment controllers, webhooks, `/uploads` access, course/section controllers, academic controller DTOs, assignment/submission authorization, reports, dashboard, admin sub-roles, settings, department head.

### 2.2 Frontend (21 files, Vitest)

Property/unit tests for admin UI components (Button, Input, Pagination, Breadcrumb, BulkToolbar, charts), admin soft delete / duplicate code / audit log / toast, analytics controller, payment helpers, registration-window state, semester activation exclusivity and date constraints, `authenticatedFile`, `exportCsv`, `useAdminRole`, `RequestStatusBadge`.

**Not covered:** login/registration/student/payment page behavior, route guards, role-based navigation, file upload, API error handling, or any browser E2E journey.

---

## 3. Coverage map by domain

| Domain | Existing coverage | Risk |
|---|---|---|
| Admissions | Backend service test | Low-medium |
| Registration policy | Three backend test files | Good logic coverage; no SQL/concurrency |
| Registration approval | Idempotency test with mocked transaction | Capacity race untested |
| Lifecycle requests | Backend test | Good for state guards |
| Grading computation | Backend test | Good for the math; authorization untested |
| Documents | Backend test | Good |
| Notifications | Backend test | Good |
| Registrar permissions | Backend test | Good |
| **Authentication / tokens** | None | High |
| **Payments / webhooks / invoices** | Frontend helper only | **Critical** |
| **Object-level authorization** | None | **Critical** |
| **Uploads** | None | **Critical** |
| **Courses / sections / assignments** | None | High |
| **Reports / dashboards** | None | Medium |
| **Concurrency** | None | High |
| **Migrations / restore** | None | High |

---

## 4. Findings

---

### T-01 · No HTTP/API integration tests
- **Severity:** P1 High
- **Module:** Test strategy
- **Evidence:** All backend tests exercise services with patched Prisma delegates. No test starts the Express app (no `supertest` dependency), and no test asserts status codes, middleware order, or serialized responses. The P0 DTO leaks (password hashes) are exactly the class an HTTP response test would catch.
- **Business impact:** Route wiring, middleware, and response shapes are unverified; regressions reach production silently.
- **Recommended correction:** Add an in-process API test layer (`supertest` + a test database or transaction rollback) covering auth, the sensitive academic GETs, uploads, and payment routes.
- **Required verification test:** A CI suite that boots the app and asserts status + JSON shape for each documented endpoint, including a negative "no credential fields" assertion.

---

### T-02 · No authorization regression tests for object-level access
- **Severity:** P1 High
- **Module:** Security testing
- **Evidence:** No test asserts that student A cannot read student B's profile/documents, that an unassigned instructor cannot grade a course, or that a student cannot read a course roster. These are the defects in `ATLAS_SECURITY_AUDIT.md` S-02, S-03, S-08, S-09, S-10.
- **Business impact:** IDOR and privilege-escalation bugs can be reintroduced by any refactor without a failing test.
- **Recommended correction:** Build a role × resource access matrix test suite, seeded with two students, two instructors, a registrar sub-role without finance, and an admin.
- **Required verification test:** For each protected route, assert the allowed role gets 200 and every other role gets 403/404; the suite fails if a new route is added without a matrix entry.

---

### T-03 · No backend payment or webhook tests
- **Severity:** P1 High
- **Module:** Payments
- **Evidence:** There is no backend test importing `payment.controller.js` or `paymentService.js`. The mock bank verifier, unsigned webhook, invoice reconciliation, status vocabulary, and duplicate routes are untested (F-18 to F-29).
- **Business impact:** The highest-value fraud paths have zero automated protection; any change can silently break or weaken settlement.
- **Recommended correction:** Unit-test amount reconciliation and signature verification, and integration-test the settlement state machine with a fake provider.
- **Required verification test:** Tests assert: fabricated bank IDs rejected; unsigned webhook rejected; partial payment leaves a correct due amount; replay is idempotent; every status maps consistently.

---

### T-04 · No concurrency or race-condition tests
- **Severity:** P2 Medium
- **Module:** Registration, lifecycle, finance
- **Evidence:** Capacity (F-01), progression (F-08), and invoice generation (F-35) are all check-then-write patterns with no concurrency test. Existing approval tests mock the transaction serially.
- **Business impact:** Oversubscription, double promotion, and duplicate invoices appear only under real concurrent use.
- **Recommended correction:** Add parallel-execution tests against a real test database (two connections racing the same operation).
- **Required verification test:** For each race, run N concurrent operations and assert exactly one committed effect and the documented loser response.

---

### T-05 · No tests for `/uploads` access control
- **Severity:** P1 High
- **Module:** File serving
- **Evidence:** No backend test requests `/uploads`; the IDOR (S-03) and query-token behavior (S-04) were found only by live probing.
- **Business impact:** The document store's confidentiality is unverified by the suite.
- **Recommended correction:** Test anonymous 401, owner 200, non-owner 403, privileged role per document type, and traversal rejection.
- **Required verification test:** A test fixture with two students and one admission document asserts the matrix above.

---

### T-06 · No end-to-end browser tests of critical journeys
- **Severity:** P2 Medium
- **Module:** Frontend
- **Evidence:** Vitest runs jsdom component/property tests only; there is no Playwright/Cypress suite. Journeys such as apply → accept → first login → register → approve → pay → grade → transcript are untested in a browser.
- **Business impact:** Integration breaks between pages/API (e.g., the shadowed payment status, department-head redirect) are invisible to unit tests.
- **Recommended correction:** Add a small Playwright smoke suite for the five critical journeys against a seeded environment.
- **Required verification test:** The suite runs in CI on every PR and fails on console errors or unexpected network 5xx.

---

### T-07 · Lint fails and is not enforced
- **Severity:** P2 Medium
- **Module:** Frontend quality
- **Evidence:** `npm run lint` reports 98 problems: 85 errors, 13 warnings. Examples: unused variables across tests, empty blocks, and `process is not defined` in `vite.config.js`. The build passes, so nothing blocks on it.
- **Business impact:** Dead code and latent mistakes accumulate; `process is not defined` signals a real config portability issue.
- **Recommended correction:** Fix or explicitly disable the findings, then make lint a CI gate.
- **Required verification test:** `npm run lint` exits 0 in CI.

---

### T-08 · No CI pipeline; tests and audits run manually
- **Severity:** P1 High
- **Module:** Engineering process
- **Evidence:** No workflow files exist in the repository. The security and database audits were manual. `npm audit` is not gated.
- **Business impact:** Nothing prevents merging failing tests, vulnerable dependencies, or a regression of the P0s.
- **Recommended correction:** Add CI for backend tests, frontend tests, lint, build, Prisma validate, and a production-dependency audit gate.
- **Required verification test:** A pull request with a failing test or a new high-severity production advisory is blocked.

---

### T-09 · Coverage is not measured
- **Severity:** P2 Medium
- **Module:** Test strategy
- **Evidence:** No coverage configuration or report exists for either package. The 189 passing tests cannot be translated into line/branch coverage of the critical modules.
- **Business impact:** Effort can be spent on well-covered UI helpers while payments and authorization remain at zero.
- **Recommended correction:** Enable coverage, publish the report, and set per-directory thresholds for `controllers/`, `services/`, and `middleware/`.
- **Required verification test:** CI publishes coverage and fails below the agreed thresholds.

---

### T-10 · Service tests mock Prisma and therefore validate no SQL, constraint, or serialization
- **Severity:** P2 Medium
- **Module:** Backend testing approach
- **Evidence:** Tests patch Prisma delegates (`patch(t, prisma.model, 'method', ...)`). They never execute real queries, so unique constraints, transaction semantics, and select/include projections are unverified.
- **Business impact:** Tests can pass while the real query is wrong or leaks fields; the DTO leak (S-01) lives in an `include` that a mock would never reveal.
- **Recommended correction:** Keep the fast unit tests, and add repository tests against a disposable PostgreSQL database plus API response-shape assertions.
- **Required verification test:** A repository test suite runs migrations on an ephemeral DB and exercises the actual queries for registration, invoices, and profile reads.

---

### T-11 · No migration, rollback, or restore tests
- **Severity:** P2 Medium
- **Module:** Database operations
- **Evidence:** Migrations are applied to the local DB but never replayed from scratch in a test; no restore drill exists.
- **Business impact:** Migration failures or data loss are discovered in production.
- **Recommended correction:** CI job: shadow DB → `migrate deploy` from zero → run seeds/integrity probes; plus a scheduled restore drill.
- **Required verification test:** A clean shadow database migrates from zero and passes integrity probes; restore drill meets RPO/RTO.

---

### T-12 · No performance, load, or accessibility testing
- **Severity:** P3 Low
- **Module:** Non-functional testing
- **Evidence:** No k6/artillery/Lighthouse/axe configuration. The 1.35 MB JS bundle is only noted as a Vite warning.
- **Business impact:** Unknown behavior under term-start load; accessibility and mobile performance unmeasured.
- **Recommended correction:** Add Lighthouse budgets, axe checks on key pages, and a small load test for login/registration/report endpoints.
- **Required verification test:** CI enforces bundle and Lighthouse budgets; the load test meets documented p95 latency without errors.

---

## 5. What the suite does well

- The registration policy suite (validation, window, approval idempotency) is a solid foundation and prevented duplicate enrollments.
- Lifecycle-request workflows have meaningful state-guard tests.
- Registrar permission middleware is tested with real matrix logic.
- Frontend property tests cover edge cases in utilities (file URLs, CSV export, pagination, charts) better than typical component tests.
- Both suites run fast (~1.3 s backend, ~14 s frontend) and are dependency-light.

---

## 6. Recommended test plan (mapped to remediation)

| Phase | Add | Protects |
|---|---|---|
| P0 regression | API tests for credential fields, `/uploads` ownership, unsigned webhook, fabricated bank ID | S-01..S-07 |
| P1 authorization | Role × resource matrix for courses, sections, grades, assignments, payment admin | S-08..S-11 |
| P1 finance | Settlement state-machine tests + amount reconciliation | F-20..F-28 |
| P1 registration | Concurrency tests for seats, progression, invoices | F-01, F-08, F-35 |
| P2 quality gates | CI (tests, lint, build, audit), coverage report | T-07..T-09 |
| P2 E2E | Playwright smoke for the five critical journeys | T-06 |
| P2 data | Shadow-DB migration + restore drill | T-10, T-11 |

---

## 7. Testing verdict

The project has **189 passing tests** and a real testing culture in the service layer, but coverage is concentrated where the system is already correct and absent where it is most dangerous: payments, object-level authorization, uploads, and concurrency. The passing suites must not be presented as evidence of production readiness. The first new tests should be failing regression tests for every P0 finding, written before the fixes.
