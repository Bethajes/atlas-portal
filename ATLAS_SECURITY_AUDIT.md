# ATLAS_SECURITY_AUDIT.md

**System:** Atlas College Management Portal
**Baseline:** `main` @ `6c04874` (clean tree)
**Audit date:** 2026-12-13 / 2026-12-14
**Method:** Source review of authentication, authorization, file serving, uploads, payment handlers, and logging; live API probes with seeded student accounts against a local server (port 5099); database inspection; dependency audit.
**Not tested:** TLS termination, production network configuration, penetration testing, malware behavior, social engineering.

---

## 1. Scope and threat model

| Actor | Capability assumed |
|---|---|
| Anonymous internet user | Can reach public admissions, login, health, and public academic GETs |
| Authenticated student | Valid JWT; can enumerate IDs and call any route not role-gated |
| Authenticated instructor | Valid JWT; may or may not be assigned to a course/department |
| Registrar sub-role | Valid JWT with a configurable permission matrix |
| Admin sub-role | Valid JWT with `adminRole` |
| Insider with DB/repo access | Can read PII, hashes, and financial records |
| Payment provider / attacker knowing a reference | Can POST public webhooks |

**Assets:** student and applicant PII (identity documents, transcripts, contact data, grades, finances), staff credentials, payment/invoice integrity, academic records, and the audit trail.

**Trust boundaries:** browser ↔ API, API ↔ PostgreSQL, API ↔ payment providers, API ↔ Ministry, API ↔ local disk, repository ↔ deployment.

---

## 2. Control summary

| Control area | Status | Summary |
|---|---|---|
| Authentication | PARTIAL | JWT + bcrypt + auth rate limit; no lockout, MFA, or revocation |
| Session/token management | PARTIAL | 15-minute access token, 30-day unrotated refresh token; tokens in localStorage |
| Role checks | PARTIAL | Coarse roles enforced; admin/registrar matrices only partly applied |
| Object-level authorization | **FAIL** | Uploads, student profiles, course/section rosters, grades, assignments |
| Input validation | PARTIAL | Zod only on registration draft; many controllers trust body fields |
| Output encoding | PARTIAL | React and document templates escape; uploads may be served as HTML |
| File-upload safety | **FAIL** | MIME-only checks, no AV/retention, absolute path stored, IDOR |
| Secrets management | OK | Env-based; no secret `.env` found in git history |
| PII handling | **FAIL** | PII in logs and in tracked upload files |
| Transport/headers | PARTIAL | Helmet on API; no CSP/headers on frontend |
| Rate limiting | PARTIAL | `/api` global + auth limiter; `/uploads` unlimited |
| Dependency hygiene | PARTIAL | Known critical/high advisories |
| Audit logging | PARTIAL | Some actions logged; grade changes and document access are not |
| Backups / recovery | **FAIL** | No backup configuration in the repository |

---

## 3. Findings

---

### S-01 · Public department endpoint exposes bcrypt password hashes and instructor PII
- **Severity:** **P0 Critical**
- **Module:** Academic API (`academic.controller.js:128-139`; `academic.routes.js:65`)
- **Evidence:** `GET /api/academic/departments/:id` is unauthenticated and includes `instructors: { include: { user: true } }`. Live probe on the Computer Science department returned instructor `password` = `$2b$10$…`, `institutionalEmail`, `role`, and `recoveryEmail` field. The same `user: true` pattern appears in student/instructor profile creation and update responses (`academic.controller.js:225-267, 330-360`).
- **Business impact:** Offline cracking of staff credentials, account takeover of instructor/admin accounts (including department heads), phishing using real emails, and regulatory exposure. This is exploitable by anyone on the internet with no account.
- **Recommended correction:** Never return the `User` model directly. Use explicit `select` DTOs (`id, name, institutionalEmail, role, profileImage`) in every endpoint; require authentication for instructor lists; add a serialization guard that strips `password`, `recoveryEmail`, `resetToken`, and similar fields globally.
- **Required verification test:** Automated regression test for every academic endpoint asserting the JSON contains no `password`, `recoveryEmail`, or hash-like value; anonymous probe of `GET /api/academic/departments/:id` returns only public fields.

---

### S-02 · Student profile endpoint is an IDOR returning another student's password hash and PII
- **Severity:** **P0 Critical**
- **Module:** Academic API (`academic.routes.js:75`; `academic.controller.js:269-281`)
- **Evidence:** `GET /api/academic/students/:id` requires only authentication and includes `user: true`. Live probe with a student token for another student returned a `user.password` hash, institutional email, program, department, and enrollments.
- **Business impact:** Cross-student account cracking, disclosure of academic records, and lateral movement if the hash is cracked.
- **Recommended correction:** Authorize self, registrar, or admin only; return a minimal self DTO; use `select` to exclude credential fields.
- **Required verification test:** Student B requesting student A → 403/404; self → 200 without credentials; registrar → 200 with a documented projection.

---

### S-03 · `/uploads` has no document-level authorization: any logged-in user can read every uploaded document
- **Severity:** **P0 Critical**
- **Module:** File serving (`server.js:86-117`)
- **Evidence:** The middleware authenticates the JWT and then streams any file under `backend/uploads`. There is no ownership, role, purpose, or document-record check. Live probe: a student token fetched `admissions/idDocument-…jpg` (52,151 bytes, `image/jpeg`); the same file without a token returned 401. Directories include admission ID documents, transcripts, student photos, withdrawal documents, and receipts.
- **Business impact:** Mass disclosure of identity documents, transcripts, photos, and payment receipts across all applicants and students. A single compromised student account can exfiltrate the entire document store by enumerating filenames (filenames are timestamp-based and partially guessable, and are exposed in API responses).
- **Recommended correction:** Introduce a `Document`/file metadata record (owner, purpose, related entity, retention). Authorize each request against the document owner or a privileged role. Prefer short-lived signed URLs or cookie-authenticated downloads over a global `/uploads` mount. Serve with `Content-Disposition: attachment` for non-images.
- **Required verification test:** Student A cannot fetch student B's admission ID, transcript, withdrawal document, or receipt (404/403); the owner can; registrar with `documents.download` can; path traversal (`../`, encoded variants) is rejected; anonymous is 401.

---

### S-04 · Access tokens are accepted in the query string
- **Severity:** **P0 Critical** (credential leakage vector)
- **Module:** Auth / files (`server.js:88-93`; `frontend/src/utils/authenticatedFile.js:20-29`)
- **Evidence:** When no Authorization header is present, `?token=` is promoted to a Bearer header. The frontend appends the full access token to every file URL. Live probe confirmed `?token=<JWT>` returns 200. Tokens therefore appear in browser history, Referer headers, server logs, proxy logs, screenshots, and shared links.
- **Business impact:** Long-lived credential leakage (the refresh token is separate, but the access token grants 15 minutes of full API access and can be replayed from logs). Combined with S-03, a leaked URL yields document access.
- **Recommended correction:** Never accept access tokens in URLs. Use an `HttpOnly`, `Secure`, `SameSite` cookie for file downloads, or issue one-time signed file URLs (short TTL, bound to the file and user) from an authorized endpoint.
- **Required verification test:** `GET /uploads/...?token=<JWT>` returns 401; no access token appears in any URL generated by the frontend; Referrer-Policy is `no-referrer` (or equivalent); logs contain no JWTs.

---

### S-05 · Production deploy re-seeds demo accounts with known passwords
- **Severity:** **P0 Critical**
- **Module:** Deployment / seed (`render.yaml:7`; `prisma/seed.js:13-27, 142-144`; `SYSTEM_STATUS.md` credentials table)
- **Evidence:** The Render build command runs `npm run seed` on every deploy. The seed upserts `admin@atlas.edu`, `registrar@atlas.edu`, instructors, and students with `Test123!`, and the `update` branch **resets the password** of existing accounts. The demo credentials are published in `SYSTEM_STATUS.md`.
- **Business impact:** Anyone who reaches a deployed instance can log in as SUPER_ADMIN with a publicly documented password. A deploy silently reverts any password change made by those accounts.
- **Recommended correction:** Never seed in production. Split `seed:demo` from migrations, gate it on `NODE_ENV !== 'production'`, and remove credentials from documentation. Force first-login password changes and rotate any deployed credentials immediately.
- **Required verification test:** CI asserts the production build command contains no seed; a production-mode seed run exits non-zero; login with `Test123!` fails against a production-configured database; documentation contains no working credentials.

---

### S-06 · Public legacy payment webhook trusts caller-supplied status
- **Severity:** **P0 Critical**
- **Module:** Payments (`payment.routes.js:39`; `payment.controller.js:373-391`)
- **Evidence and full analysis:** see `ATLAS_FUNCTIONAL_AUDIT.md` F-19. The route has no auth or signature and marks payments `SUCCESSFUL` and invoices `PAID` from the body.
- **Business impact:** Forged payment settlement and financial record corruption.
- **Recommended correction:** Disable the route or require provider signature + server-side verification + amount reconciliation.
- **Required verification test:** Unsigned request with a valid reference → 401 and no state change; replayed signed webhook is idempotent; mismatched amount rejected.

---

### S-07 · Bank verification is mocked and can be satisfied with fabricated transaction IDs
- **Severity:** **P0 Critical**
- **Module:** Payments (`payment.controller.js:256-265, 334-365`)
- **Evidence and full analysis:** see `ATLAS_FUNCTIONAL_AUDIT.md` F-18.
- **Business impact:** Tuition fraud by any student.
- **Recommended correction:** Remove the mock from production, integrate real provider verification, reconcile amounts.
- **Required verification test:** Fabricated `AWB-12345` rejected in production config; only provider-confirmed settlements succeed.

---

### S-08 · Course and section rosters are readable by any authenticated user
- **Severity:** P1 High
- **Module:** Courses / sections (`course.routes.js:21`; `course.controller.js:100-142`; `section.routes.js:36`; `section.controller.js:474-516`)
- **Evidence:** Live student-token probes returned course enrollment records with names/emails and a section roster with names, emails, departments, programs, and latest payment status. Only instructor access is ownership-checked.
- **Business impact:** Institution-wide PII and financial-status disclosure; enables targeted phishing.
- **Recommended correction:** Enforce role and ownership; split projections by role; remove payment fields from academic rosters.
- **Required verification test:** Student → 403 or self-only projection; assigned instructor → 200; unrelated instructor → 403; registrar → 200.

---

### S-09 · Grade entry and gradebook reads lack course ownership checks
- **Severity:** P1 High
- **Module:** Grades (`grade.routes.js:10,13`; `grade.controller.js:65-184`)
- **Evidence and full analysis:** see `ATLAS_FUNCTIONAL_AUDIT.md` F-11.
- **Business impact:** Grade tampering and disclosure.
- **Recommended correction:** Course/section ownership guard plus immutable grade audit.
- **Required verification test:** Unassigned instructor → 403; every grade write produces an audit row with old/new values.

---

### S-10 · Assignment operations lack ownership and enrollment checks
- **Severity:** P1 High
- **Module:** Assignments (`assignment.routes.js:19-22`; `assignment.controller.js:7-45,150-300`)
- **Evidence and full analysis:** see `ATLAS_FUNCTIONAL_AUDIT.md` F-12.
- **Business impact:** Unauthorized grading, PII exposure, invalid submissions.
- **Recommended correction:** Instructor ownership middleware; student enrollment check.
- **Required verification test:** Unassigned instructor 403; unenrolled student 403; authorized users succeed.

---

### S-11 · Payment administration bypasses registrar finance permissions
- **Severity:** P1 High
- **Module:** Payments authorization (`payment.routes.js:49-58`)
- **Evidence and full analysis:** see `ATLAS_FUNCTIONAL_AUDIT.md` F-25.
- **Business impact:** Privilege escalation within the registrar role to settle payments and issue discounts.
- **Recommended correction:** `requireRegistrarPermission('finance.manage'/'finance.view')`.
- **Required verification test:** Matrix test: `ADMISSIONS_OFFICER` 403, `FINANCE_OFFICER` 200.

---

### S-12 · Uploaded proofs can be stored and served as active HTML, and absolute paths are persisted
- **Severity:** P2 Medium
- **Module:** Uploads (`utils/upload.js:34-50`; `payment.controller.js:460`; `server.js:113-115`)
- **Evidence:** The proof branch validates only the MIME type, while the stored filename keeps `path.extname(originalname)`. A file named `x.html` with `image/png` MIME passes and is stored as `.html`; `/uploads` serves it with `res.sendFile`, which derives `text/html` from the extension. Proof uploads persist `req.file.path` (an absolute server path) as `proofUrl`.
- **Business impact:** Stored XSS on the API origin when a registrar opens a proof, disclosure of server filesystem layout, and broken file links if the deployment path changes.
- **Recommended correction:** Validate magic bytes, force a safe extension/Content-Type, store relative URLs, add `Content-Disposition: attachment` for non-image types, and run malware scanning before making files retrievable.
- **Required verification test:** `x.html` with image MIME is rejected or stored as `.png`; `proofUrl` starts with `/uploads/receipts/`; response carries `Content-Type: image/png` and nosniff; an EICAR test file is quarantined.

---

### S-13 · Weak password policy, no lockout, and no token revocation
- **Severity:** P2 Medium
- **Module:** Auth (`auth.controller.js:353, 411-441`; `utils/jwt.js:8,12`; `api/axios.js`)
- **Evidence:** Reset requires only 6 characters; change-password enforces no length or complexity. There is no failed-login lockout or backoff beyond a 30-request/15-minute auth limiter. Access tokens are 15 minutes and refresh tokens 30 days, are not rotated, and remain valid after a password change (no token version or denylist). Refresh tokens are stored in localStorage/sessionStorage.
- **Business impact:** Credential stuffing succeeds against weak passwords; a stolen refresh token survives password resets for up to 30 days; XSS can exfiltrate tokens.
- **Recommended correction:** Minimum 12+ characters with a breach check, per-account backoff/lockout, `tokenVersion` incremented on password change, refresh rotation with reuse detection, shorter refresh lifetime, and `HttpOnly` cookie storage with CSRF protection.
- **Required verification test:** 6-character password rejected; after N failed logins the account is throttled; a refresh token issued before a password change fails afterwards; reused rotated refresh token is rejected.

---

### S-14 · PII is written to application logs
- **Severity:** P2 Medium
- **Module:** Admissions, student profile, auth (`registrar.controller.js:513, 537, 563-568`; `student.controller.js:167-168, 202-203`; `auth.controller.js:70, 130`)
- **Evidence:** Full admission payloads (date of birth, phone, guardian, religion, ethnicity, marital status), student profile bodies and file metadata, and institutional emails are logged with `console.log`.
- **Business impact:** Sensitive data retained in Render log streams and accessible to anyone with log access; contradicts the "no PII in logs" requirement.
- **Recommended correction:** Remove payload logging; adopt a structured logger with an explicit redaction allowlist; log identifiers, not data.
- **Required verification test:** Log-capture test submits an admission with sentinel PII values and asserts none appear in output; CI grep rule for `console.log(req.body)`.

---

### S-15 · Reports ignore registrar granular permissions
- **Severity:** P2 Medium
- **Module:** Reports (`reports.routes.js:13-21`)
- **Evidence and full analysis:** see `ATLAS_FUNCTIONAL_AUDIT.md` F-31.
- **Business impact:** Any registrar can export finance/student/admissions data.
- **Recommended correction:** Per-report `requireRegistrarPermission`.
- **Required verification test:** Sub-role matrix over all report endpoints.

---

### S-16 · Admin sub-role enforcement is partial and defaults to SUPER_ADMIN
- **Severity:** P2 Medium
- **Module:** Admin (`admin.routes.js:24-47`; `adminRole.middleware.js:15`)
- **Evidence and full analysis:** see `ATLAS_FUNCTIONAL_AUDIT.md` F-30.
- **Business impact:** Lower-privileged admins can mutate academic structure; missing role grants maximum privilege.
- **Recommended correction:** Per-route minimum roles, fail closed on missing `adminRole`.
- **Required verification test:** Full route × sub-role matrix; missing `adminRole` denied on SUPER_ADMIN routes.

---

### S-17 · Department-head page has no frontend role guard and the API gate is role-only
- **Severity:** P2 Medium
- **Module:** Department head (`App.jsx:63-67`; `departmentHead.routes.js:16-25`)
- **Evidence and full analysis:** see `ATLAS_FUNCTIONAL_AUDIT.md` F-17.
- **Business impact:** Broader attack surface; UI exposes the page to all roles.
- **Recommended correction:** Apply a working `isDepartmentHead` middleware and a frontend guard.
- **Required verification test:** Non-head instructor 403 on all routes; other roles redirected in the UI.

---

### S-18 · No security headers or CSP on the frontend
- **Severity:** P2 Medium
- **Module:** Frontend deployment (`frontend/vercel.json`)
- **Evidence:** `vercel.json` contains only SPA rewrites. There is no Content-Security-Policy, HSTS, frame-ancestors, Referrer-Policy, or Permissions-Policy. Tokens live in localStorage (S-13), so an XSS has direct impact.
- **Business impact:** No defense-in-depth against XSS, clickjacking, or token leakage via Referer.
- **Recommended correction:** Add headers at the Vercel edge (CSP with a nonce/hash strategy, `frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, HSTS, Permissions-Policy) and consider moving tokens to `HttpOnly` cookies.
- **Required verification test:** `curl -I` on the deployed frontend shows the headers; a CSP violation report is generated for an injected inline script.

---

### S-19 · Known vulnerable dependencies
- **Severity:** P2 Medium
- **Module:** Supply chain (`backend/package-lock.json`, `frontend/package-lock.json`)
- **Evidence:** `npm audit` against `registry.npmjs.org`:
  - Backend production (`--omit=dev`): **9 vulnerabilities** (1 moderate, 7 high, 1 critical). Critical: `proxy-addr` IP spoofing. High: `axios`, `body-parser`, `follow-redirects`, `form-data`, `multer`, `nodemailer`, `zod`.
  - Backend full tree: 12 (3 moderate, 8 high, 1 critical).
  - Frontend production: **5 vulnerabilities** (1 moderate, 4 high), including `react-router`/`react-router-dom`.
  - Frontend full tree: 23 (2 low, 5 moderate, 13 high, 3 critical), including build/test tooling.
- **Business impact:** Known exploitable issues in request parsing, IP handling (relevant to rate limiting/trust proxy), file uploads, email parsing, and routing.
- **Recommended correction:** Update within semver where possible, plan majors for `nodemailer`/`multer`/`react-router`, and add a CI audit gate for production dependencies.
- **Required verification test:** `npm audit --omit=dev` returns zero critical/high in CI; regression tests still pass after upgrades.

---

### S-20 · No malware scanning or retention policy for uploads
- **Severity:** P2 Medium
- **Module:** Uploads / operations
- **Evidence:** Files are accepted by MIME/extension checks and stored indefinitely on local disk. No antivirus, quarantine, retention, or deletion job exists.
- **Business impact:** Malware can be hosted and redistributed through the portal; documents (including ID scans) are retained forever with no legal basis or cleanup.
- **Recommended correction:** Scan uploads before availability (ClamAV or a scanning service), quarantine failures, define retention/legal-hold rules, and run periodic cleanup with audit records.
- **Required verification test:** EICAR upload is quarantined and never served; expired documents are deleted and logged after the retention window.

---

### S-21 · `/uploads` is outside the global rate limiter
- **Severity:** P3 Low
- **Module:** File serving (`server.js:94`; limiter applied to `/api` only)
- **Evidence:** `app.use('/api', apiLimiter)` does not cover `/uploads`; an authenticated client can request files without a rate limit.
- **Business impact:** Faster bulk exfiltration once a token is compromised; resource exhaustion.
- **Recommended correction:** Apply a per-user limiter to `/uploads` and log access.
- **Required verification test:** More than the configured number of file requests in the window returns 429.

---

### S-22 · Localhost origins are allowed in production CORS
- **Severity:** P3 Low
- **Module:** Server (`server.js:64-72`)
- **Evidence:** The allowlist always includes `localhost:5173-5176` and `127.0.0.1` variants regardless of `NODE_ENV`.
- **Business impact:** Low with header-based JWT, but broadens the origin policy unnecessarily and could interact with future cookie auth.
- **Recommended correction:** Include localhost origins only when `NODE_ENV !== 'production'`.
- **Required verification test:** Production-mode server rejects a request with `Origin: http://localhost:5173`.

---

### S-23 · Staff directory is exposed to any authenticated user
- **Severity:** P3 Low
- **Module:** Academic API (`academic.routes.js:78`; `academic.controller.js:347-365`)
- **Evidence:** `GET /api/academic/instructors` requires authentication only and returns all instructor names, institutional emails, titles, and departments.
- **Business impact:** Internal staff directory disclosure; enables phishing.
- **Recommended correction:** Restrict to ADMIN/REGISTRAR or return a minimal public directory.
- **Required verification test:** Student token → 403 or a minimal projection.

---

### S-24 · Error responses echo internal error messages
- **Severity:** P3 Low
- **Module:** API-wide error handling (`server.js:185-205`; controllers that return `error.message`)
- **Evidence:** Many controllers return `error.message` in 4xx/5xx bodies, and the global handler includes `error: err.message` outside production. In production, 5xx messages are replaced by a generic string, but 4xx messages and controller-level 500s (which bypass the global masking) still echo internals.
- **Business impact:** Schema, path, and provider details aid attackers.
- **Recommended correction:** Return stable error codes with correlation IDs; keep details in server logs.
- **Required verification test:** Production-mode responses contain no Prisma/provider internals; error codes map to documented messages.

---

### S-25 · Tracked frontend environment file
- **Severity:** P4 Informational
- **Module:** Repository (`frontend/.env`)
- **Evidence:** `frontend/.env` is tracked and contains `VITE_API_URL=http://localhost:5000` only. No secret is exposed, and Vite variables are public by design.
- **Business impact:** None today, but it normalizes committing env files and can invite secrets later.
- **Recommended correction:** Remove from tracking, use `.env.example`, and add env files to `.gitignore`.
- **Required verification test:** `git ls-files | grep .env` returns only `.env.example` files.

---

### S-26 · Tracked identity documents in git
- **Severity:** P1 High
- **Module:** Repository (`backend/uploads`, `backend/.gitignore`)
- **Evidence:** `git ls-files backend/uploads` returns 76 files (~21 MB) including admission ID documents, transcripts, and photos, even though `backend/.gitignore` contains `uploads/` (files were committed before the ignore rule).
- **Business impact:** Every clone contains applicant identity documents forever, including in history after deletion; hard to remediate and legally sensitive.
- **Recommended correction:** Untrack the files, purge history with `git filter-repo`/BFG in coordination with all clones, rotate any secrets they contain, add a pre-commit guard, and document a retention policy.
- **Required verification test:** `git ls-files backend/uploads` is empty; a fresh clone contains no uploads; history scan finds no document filenames.

---

## 4. Authorization map (route → declared gate → actual check)

| Route | Declared gate | Actual object-level check | Verdict |
|---|---|---|---|
| `GET /api/academic/departments/:id` | none (public) | none; returns `user: true` | **FAIL (S-01)** |
| `GET /api/academic/students/:id` | authenticated | none; returns `user: true` | **FAIL (S-02)** |
| `GET /uploads/*` | authenticated (+ query token) | none | **FAIL (S-03, S-04)** |
| `GET /api/courses/:id` | authenticated | none | **FAIL (S-08)** |
| `GET /api/sections/:id` | authenticated | instructor ownership only | **FAIL (S-08)** |
| `GET /api/sections/:id/suggestions` | authenticated | none | FAIL (read-only metadata) |
| `POST /api/sections/validate` | authenticated | none | PARTIAL |
| `POST /api/grades/enter` | INSTRUCTOR/ADMIN | none | **FAIL (S-09)** |
| `GET /api/grades/course/:id` | INSTRUCTOR/ADMIN | none | **FAIL (S-09)** |
| `POST /api/assignments` | INSTRUCTOR/ADMIN | none | **FAIL (S-10)** |
| `GET /api/assignments/:id/submissions` | INSTRUCTOR/ADMIN | none | **FAIL (S-10)** |
| `PUT /api/assignments/:id/grade` | INSTRUCTOR/ADMIN | none | **FAIL (S-10)** |
| `POST /api/assignments/submit` | STUDENT | none (no enrollment check) | **FAIL (S-10)** |
| `PUT /api/payments/admin/*` | ADMIN/REGISTRAR | role only | **FAIL (S-11)** |
| `GET /api/reports/*` | ADMIN/REGISTRAR | role only | PARTIAL (S-15) |
| `POST /api/admin/departments` etc. | ADMIN | role only | PARTIAL (S-16) |
| `GET /api/department-head/*` | INSTRUCTOR/ADMIN | controller `headId` scoping | PARTIAL (S-17) |
| `POST /api/payments/legacy-webhook` | none | none | **FAIL (S-06)** |
| `POST /api/payments/verify` | STUDENT | none (mock bank) | **FAIL (S-07)** |
| `POST /api/registrar/*` | REGISTRAR/ADMIN + matrix | per-route permission | PASS (with F-25 exception on payments router) |
| `GET /api/student/*` | STUDENT | self via `req.user.id` | PASS |
| `POST /api/registrar/admissions/apply` | public | n/a (intended public) | PASS with rate-limit gap |

---

## 5. Authentication and token lifecycle (detail)

```
Login ──► access token (15m, {id, role, adminRole?, registrarRole?})
      └─► refresh token (30d, {id})  ── stored in localStorage/sessionStorage
                │
                ▼
        POST /auth/refresh-token ──► new access token only
                │
                ▼
   Password change/reset ──► no token invalidation (no tokenVersion/denylist)
```

- Refresh tokens are signed with a separate secret (`REFRESH_SECRET`), which is good.
- There is no rotation, reuse detection, or server-side revocation; logout is client-only.
- Password reset tokens are random 32 bytes, stored SHA-256 hashed, single-use with a 1-hour expiry (`auth.controller.js:310-390`), which is good design.
- Login rate limiting exists (`30/15 min` by default) but no per-account lockout.

---

## 6. Data exposure summary

| Data | Where exposed | Authorization |
|---|---|---|
| Password hashes | Public department endpoint; any-auth student profile | **None** |
| Admission ID documents / transcripts / photos | `/uploads/admissions/*` | Any authenticated user |
| Withdrawal documents | `/uploads/withdrawals/*` | Any authenticated user |
| Payment receipts | `/uploads/receipts/*` | Any authenticated user |
| Student emails, grades, payment status | Course/section rosters | Any authenticated user |
| PII logs | Application logs | Log access |
| Applicant PII | Public admissions submission; registrar UI | Public write / registrar read |
| Financial data | Payment admin routes | Any REGISTRAR |

---

## 7. Security positives

- Passwords are bcrypt-hashed; the seed hash is `$2b$10$`.
- Reset tokens are hashed, single-use, and expire in one hour.
- Access tokens are short-lived (15 minutes) and refresh tokens use a distinct secret.
- Helmet is enabled on the API, with path-traversal protection and `nosniff` on `/uploads`.
- API and auth rate limiting are configured; CORS uses an explicit allowlist rather than `*`.
- The registrar permission matrix is a real, tested authorization layer.
- Production 5xx messages are masked by the global error handler.
- No secret-bearing `.env` was found in git history; `render.yaml` generates JWT secrets.
- Admission acceptance and registration approval use guarded transactions, limiting race-based duplication.
- Document generation escapes HTML and registrar document endpoints are permission-gated.

---

## 8. Security verdict

**Not acceptable for production.** Multiple independently exploitable P0 classes exist: credential-hash exposure on a public endpoint (S-01), cross-student credential exposure (S-02), document IDOR (S-03), access tokens in URLs (S-04), production seeding with known passwords (S-05), and forgeries in the payment path (S-06/S-07). The authorization architecture is sound in places (registrar matrix, student self-service) but applied unevenly at the object level.

**Minimum bar before any production traffic:** S-01, S-02, S-03, S-04, S-05, S-06, S-07 fixed and regression-tested; then S-08, S-09, S-10, S-11, S-26.
