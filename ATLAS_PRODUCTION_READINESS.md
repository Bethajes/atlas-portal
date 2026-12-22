# ATLAS_PRODUCTION_READINESS.md

**System:** Atlas College Management Portal
**Baseline:** `main` @ `6c04874` (clean tree)
**Audit date:** 2026-12-13 / 2026-12-14
**Scope:** Evidence-based readiness assessment based on the five companion audits (`ATLAS_SYSTEM_INVENTORY.md`, `ATLAS_FUNCTIONAL_AUDIT.md`, `ATLAS_SECURITY_AUDIT.md`, `ATLAS_DATABASE_AUDIT.md`, `ATLAS_TESTING_AUDIT.md`).

---

## 1. Verdict

> ## **NOT PRODUCTION READY**
>
> The application is a substantial, working academic-management system with real tests and well-designed registrar permissions, but it has multiple independently exploitable P0 defects: password hashes exposed on a public endpoint, cross-student PII exposure, a document IDOR on `/uploads`, access tokens in URLs, a mock bank verifier, an unsigned payment webhook, and a production deploy that re-seeds known demo passwords. Financial records can be forged and applicant identity documents can be downloaded by any logged-in user.

The existing claims in `IMPLEMENTATION_SUMMARY.md` ("100% ✅", "PRODUCTION READY") and `SYSTEM_STATUS.md` are not supported by the evidence. `SYSTEM_STATUS.md` is also stale on test counts (85/82 claimed vs 101/88 measured).

---

## 2. Readiness scorecard

| Area | Status | Basis |
|---|---|---|
| Authentication | AMBER | JWT + bcrypt + rate limit; no lockout, revocation, or MFA |
| Authorization | **RED** | Object-level checks missing on uploads, rosters, grades, assignments; payment admin bypass |
| Payments & finance integrity | **RED** | Mock verification, unsigned webhook, partial-payment force-close, disconnected online flows |
| Data confidentiality | **RED** | Password hashes public; PII to any authenticated user; 76 identity files in git |
| Data integrity | AMBER | Schema in sync and referentially clean; key invariants only in app code; counters wrong by semantics |
| Academic workflows | AMBER | Registration/transfer/withdrawal/readmission core logic is good; add/drop and capacity gaps |
| File handling | **RED** | No document-level authorization; MIME-only validation; no malware scan or retention |
| Testing | AMBER | 189 passing tests; zero coverage of the critical areas; lint failing |
| CI/CD | **RED** | No pipeline, no audit gate, no migration test |
| Deployment safety | **RED** | Free plan, seed-on-deploy, ephemeral uploads, no backups, no monitoring |
| Documentation accuracy | AMBER | Good audit trail of past work; overstates readiness and has stale numbers |
| Ministry integration | GRAY | Honest placeholder; cannot be verified without external specs |

**Overall: RED.** Production traffic would expose PII and financial records.

---

## 3. P0–P4 remediation roadmap

### Priority definitions

| Priority | Meaning | Release rule |
|---|---|---|
| **P0** | Exploitable now or corrupts money/credentials; stop-ship | Block all production traffic |
| **P1** | High risk or core correctness; required for a trustworthy launch | Block general availability |
| **P2** | Medium risk, operational quality, defense in depth | Fix before scale / within first stabilization sprints |
| **P3** | Low risk, UX and efficiency | Scheduled backlog |
| **P4** | Informational/cleanup | Opportunistic |

### Roadmap

| ID | Priority | Findings | Increment | Exit criteria | Verification |
|---|---|---|---|---|---|
| R-01 | **P0** | S-01, S-02 | Replace `user: true` with explicit safe DTOs in academic endpoints; authenticate instructor listing | No endpoint returns `password`, `recoveryEmail`, or reset fields | API regression test asserting no credential keys; anonymous department probe returns public fields only |
| R-02 | **P0** | S-03 | Add document metadata (owner, purpose, related entity) and per-document authorization for `/uploads` | Student A cannot fetch student B's admission ID, transcript, withdrawal document, photo, or receipt | Ownership matrix test; traversal test; privileged-role test |
| R-03 | **P0** | S-04 | Stop accepting JWT in query strings; use a short-lived signed file URL or cookie-auth download | `?token=` returns 401; frontend generates no tokenized URLs | Unit test for URL builder; server test; grep for `token=` in file URLs |
| R-04 | **P0** | S-06 | Disable `/legacy-webhook` (and the `/api/pay`, `/api/webhooks` duplicates of it) or require provider signature + server verification | Unsigned request changes nothing | Unsigned request 401 + DB unchanged; signed replay idempotent |
| R-05 | **P0** | S-07 | Remove `mockBankVerify` from production; require provider-confirmed settlement; reconcile amounts | Fabricated `AWB-12345` cannot settle an invoice | Production-config test; partial/wrong amount test |
| R-06 | **P0** | S-05 | Remove `npm run seed` from the Render build; gate demo seeding to non-production; rotate deployed demo credentials; remove credentials from docs | Known demo password cannot log in to any deployed environment | CI assertion on build command; production login test; docs contain no working credentials |
| R-07 | P1 | S-08, S-09, S-10 | Course/section/grade/assignment ownership guards; student enrollment checks | Unassigned instructor and unenrolled student get 403 | Role × resource access matrix tests |
| R-08 | P1 | S-11, F-20, F-21, F-22, F-23 | One finance settlement service: validate amounts, transactional, canonical statuses; apply registrar finance permissions to payment admin routes | Partial payments leave correct due; no status drift; unauthorized registrar 403 | State-machine table test; 100 ETB against 1,000 ETB invoice → due 900; permission matrix test |
| R-09 | P1 | F-01, F-04, F-05, F-02 | One shared enrollment/add-drop service for both enrollment models; seat allocation; counter reconciliation | ADD/DROP keep SectionEnrollment, Enrollment, counter, and finance consistent; no oversubscription | Concurrency test; add/drop idempotency test; reconciliation query = 0 |
| R-10 | P1 | F-35, D-01 | Deduplicate (none today), add `Invoice @@unique([studentId, semesterId])`, upsert generation | One invoice per student/semester | Concurrent generation test; duplicate insert fails |
| R-11 | P1 | S-26 | Untrack `backend/uploads`, purge history, add pre-commit guard and retention policy | Repository and history contain no identity documents | `git ls-files backend/uploads` empty; history scan clean |
| R-12 | P1 | F-27, F-28 | Tie Chapa/Awash initiation to an invoice; verify amount server-side; raw-body webhook signature; settle invoice + registration transactionally | Sandbox payment settles the correct invoice exactly once | Sandbox E2E; replay test; raw-body signature test |
| R-13 | P1 | D-12, D-13 | Enable backups/PITR, document RPO/RTO, rehearse restore, add pre-deploy snapshot | Restore into scratch DB succeeds within RTO | Restore drill with integrity probes |
| R-14 | P1 | T-08 | CI pipeline: backend tests, frontend tests, lint, build, Prisma validate, production dependency audit | PRs blocked on failure | Deliberate failing PR blocked |
| R-15 | P2 | F-03, F-08, F-09 | Lifecycle/semester-state corrections: conditional updates, semester set only on approval, best-effort notifications | Concurrent promotion advances once; rejection leaves semester unchanged | Concurrency test; notification-failure test |
| R-16 | P2 | F-32 | ADMIN settings API + UI with validation and audit | Policies change without code deploy | Setting change affects registration validation; audit row |
| R-17 | P2 | D-02, D-03, D-04, D-05 | Additive DB hardening: partial unique active semester, hot-path indexes (`CONCURRENTLY`), counter reconciliation, fee-structure key/mode | Zero invariant violations; query plans improved | Shadow-DB migration test; duplicate active insert fails; `EXPLAIN` shows index scans |
| R-18 | P2 | S-14 | Redact PII logging; structured logger with allowlist | No PII in logs | Log-capture sentinel test; grep rule |
| R-19 | P2 | S-13 | Password policy ≥12 with breach check, lockout/backoff, token version, refresh rotation, HttpOnly cookie option | Weak/reset tokens invalidated | Policy tests; old refresh token rejected after password change |
| R-20 | P2 | S-12, S-18, S-19, S-20 | Upload hardening (magic bytes, forced extension, relative path, AV scan), frontend CSP/headers, dependency upgrades, retention | Unsafe file rejected; headers present; audit gate green | EICAR quarantine; header scan; `npm audit --omit=dev` gate |
| R-21 | P2 | F-14, F-15, F-17, F-30, F-31 | Authorization completion: department-head middleware + frontend guard, admin sub-role matrix, reports granular permissions, announcement ownership | Full matrix enforced | Route × role matrix tests |
| R-22 | P2 | F-06, F-10, F-33, F-34 | Registration state machine, add/drop policy reuse, active-semester transaction, fee mode | No bypass of policy engine | Table-driven transition tests; policy error tests |
| R-23 | P2 | T-01, T-02, T-03, T-05, T-09, T-10 | API integration layer, authorization matrix, payment tests, uploads tests, coverage report, repository tests | Critical modules covered | CI coverage thresholds; failing regression tests for every P0 |
| R-24 | P3 | F-16, F-36, F-37, F-38, F-39 | Materials API, N+1/pagination, admissions duplicate guard, frontend placeholders, provider-agnostic status page | UX and scale issues closed | Feature tests; query-count test; duplicate application 409 |
| R-25 | P3 | S-21, S-22, S-23, S-24, T-12 | Uploads rate limit, production-only localhost CORS, staff directory restriction, stable error codes, performance/accessibility budgets | Hardening complete | 429 test; CORS test; error-shape test; Lighthouse/load budgets |
| R-26 | P4 | S-25, docs | Untrack `frontend/.env`, correct `SYSTEM_STATUS.md` counts, replace readiness claims with evidence | Docs match reality | `git ls-files` check; doc review |
| R-27 | P4 | Ministry | Keep the integration explicitly disabled until specifications and credentials exist | No false success UI | Integration remains UNVERIFIED and labeled |

---

## 4. Recommended execution order

1. **Freeze the baseline.** Save a database dump and a git tag; do not start remediation without the user's approval.
2. **P0 security (R-01 to R-06)** as six small, independently verifiable changes, each with a failing regression test first. R-01/R-03 are frontend+backend; R-02 needs a document metadata design; R-04/R-05 are payment-path changes; R-06 is deployment config.
3. **P1 authorization and finance (R-07 to R-14)** after the P0s are green.
4. **P2 hardening (R-15 to R-23)** in the listed order, with CI from R-14 enforcing every subsequent change.
5. **P3/P4 cleanup (R-24 to R-27).**

Each increment must be a separate, reviewable change with: a failing test first, the fix, the test passing, and the relevant build/test output pasted into the PR. No increment may delete historical, student, financial, or document records.

---

## 5. Go/No-Go checklist

| # | Requirement | Status | Evidence |
|---|---|---|---|
| 1 | No public endpoint exposes credentials | **NO** | S-01 |
| 2 | No IDOR on documents or profiles | **NO** | S-02, S-03 |
| 3 | Access tokens never appear in URLs/logs | **NO** | S-04 |
| 4 | Payment settlement cannot be forged | **NO** | S-06, S-07 |
| 5 | Production deploy cannot reset known passwords | **NO** | S-05 |
| 6 | Object-level authorization on academic records | **NO** | S-08, S-09, S-10 |
| 7 | Finance statuses and amounts reconcile | **NO** | F-20 to F-25 |
| 8 | CI gates tests, lint, build, and audit | **NO** | T-08 |
| 9 | Backups + restore drill | **NO** | D-12 |
| 10 | No PII in logs or git | **NO** | S-14, S-26 |
| 11 | Migration and concurrency safety proven | **NO** | D-08, T-04, T-11 |
| 12 | All critical journeys covered by E2E tests | **NO** | T-06 |
| 13 | Core workflows pass existing tests | **YES** | 101 backend, 88 frontend |
| 14 | Schema and migrations in sync | **YES** | `prisma migrate status` |
| 15 | Registrar permission matrix enforced | **PARTIAL** | Enforced on registrar router; bypassed on payments/reports |

**Gate:** items 1–12 must be YES before production. Today only 13–14 are YES.

---

## 6. Blocked / unverifiable items

| Item | Why blocked | What would unblock it |
|---|---|---|
| Chapa/Awash live settlement | No sandbox credentials in this environment | Provider sandbox keys + a test merchant |
| Ministry synchronization | No API specification or credentials | Official spec, credentials, and a test environment |
| Load and concurrency behavior at scale | No staging environment or load tooling | Staging deployment + k6 plan |
| Backup restore drill | No backup exists yet | Enable backups (R-13) |
| Production deployment exercise | Requires the user's infrastructure authorization | Explicit deployment approval |
| Malware scanning behavior | Not implemented | Scanner integration (R-20) |

---

## 7. Deployment configuration review

| Setting | Current | Risk | Recommendation |
|---|---|---|---|
| Backend plan | Render free | Sleeps/spins down, limited resources, ephemeral disk | Paid instance for production |
| Database plan | Render free | Limited retention/backup capability | Paid plan with backups/PITR |
| Build command | Includes `npm run seed` | **P0**: resets demo passwords on every deploy | Remove seed; migrations only |
| Uploads | Local disk | Documents lost on redeploy/restart | Object storage + document metadata |
| Secrets | Render-generated JWT secrets; provider keys via dashboard | Reasonable | Confirm rotation policy and per-environment isolation |
| CORS | Explicit allowlist + localhost always | Low risk | Exclude localhost in production |
| Frontend headers | None | XSS/clickjacking exposure | Add CSP and security headers |
| Monitoring | Health endpoint only | Blind to errors and abuse | Uptime, error tracking, audit alerts |
| Log retention | Provider default | PII retention risk | Redact and set retention |
| CI/CD | None | Regressions reach main | Add pipeline |

---

## 8. Documentation corrections required

- `IMPLEMENTATION_SUMMARY.md`: replace "100% ✅" and "PRODUCTION READY ✅" with a status that reflects this audit (NOT READY, open P0/P1 items) or remove the claims.
- `SYSTEM_STATUS.md`: update test counts to the measured values (101 backend, 88 frontend, 21 files) and remove working demo credentials.
- `CLASS_SECTION_ASSIGNMENT_DOCUMENTATION.md`: mark "coming soon" UI actions and non-DB-enforced capacity honestly.
- Add this audit set to the repository index and reference it from the README/status docs.

---

## 9. Proposed first increments (awaiting approval)

I recommend starting with **R-01 + R-03** (small, high impact, independently verifiable), then **R-02** (design-heavy), then **R-04/R-05** (payment), then **R-06** (deployment). Each will be delivered as a separate change with a failing test first and actual test/build output.

**No remediation has been started.** The repository remains at `6c04874` with a clean tree. Please confirm which P0 items to begin with (or approve the recommended order) before I change any code.
