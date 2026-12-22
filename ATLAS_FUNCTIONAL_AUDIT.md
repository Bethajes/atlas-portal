# ATLAS_FUNCTIONAL_AUDIT.md

**System:** Atlas College Management Portal
**Baseline:** `main` @ `6c04874` (clean tree)
**Audit date:** 2026-12-13 / 2026-12-14
**Companion documents:** `ATLAS_SYSTEM_INVENTORY.md`, `ATLAS_SECURITY_AUDIT.md`, `ATLAS_DATABASE_AUDIT.md`, `ATLAS_TESTING_AUDIT.md`, `ATLAS_PRODUCTION_READINESS.md`

---

## 1. Method and classification

Features were traced from UI page → API route → middleware → controller → service → database, then exercised where safe. Live probes used seeded accounts against a local backend (port 5099) and the local PostgreSQL database. No write probes were performed against production-like data; destructive paths were verified by code inspection and existing tests.

| Classification | Meaning |
|---|---|
| **WORKING** | Implemented and verified at the tested scope; no material defect found |
| **PARTIAL** | Implemented, but a material requirement or safeguard is missing |
| **BROKEN** | Behaves incorrectly or can be abused to produce a wrong outcome |
| **MISSING** | No implementation |
| **UNVERIFIED** | Cannot be established without external access (provider sandbox, Ministry API, production) |

Severity uses the roadmap scale: **P0** (stop-ship, exploitable now), **P1** (high, must fix before production), **P2** (medium), **P3** (low), **P4** (informational).

Every finding below records: finding, evidence, severity, affected module, business impact, recommended correction, and required verification test.

---

## 2. Feature matrix

| # | Feature | Classification | Key evidence |
|---|---|---|---|
| 1 | Login / token refresh / logout | WORKING (basic) | Live login; refresh interceptor |
| 2 | Password reset / change | PARTIAL | Email path present; 6-char minimum; no revocation |
| 3 | Admissions application (public) | WORKING | Form → API → documents stored |
| 4 | Admission acceptance → student account | WORKING | Transactional, idempotent (`registrar.controller.js:789-945`) |
| 5 | Registration draft/confirm | WORKING (validation) | Policy validation service |
| 6 | Registration registrar approval | PARTIAL | Transactional and idempotent, capacity race remains |
| 7 | Add / drop / late registration | PARTIAL | Requests and review exist; financial and enrollment gaps |
| 8 | Invoicing | PARTIAL | Manual generation works; no per-student/per-semester uniqueness |
| 9 | Manual payment recording | PARTIAL | Works but no amount validation and non-transactional |
| 10 | Bank-reference verification | **BROKEN** | Mock verifier |
| 11 | Public legacy webhook | **BROKEN** | Unsigned, trusts body |
| 12 | Chapa payment | PARTIAL / UNVERIFIED | Real client; not tied to invoice; shadowed routes |
| 13 | Awash / unified payment | PARTIAL / UNVERIFIED | Real client; retry bug; no invoice linkage |
| 14 | Payment proof upload / registrar verification | PARTIAL | Upload works; invoice is force-closed |
| 15 | Grading & GPA computation | WORKING | Shared 4.0 service; transactional |
| 16 | Grade entry authorization | **BROKEN** | Any instructor, any course |
| 17 | Assignments & submissions | PARTIAL | Core flow; no ownership/enrollment checks |
| 18 | Section management | PARTIAL | CRUD, validation, optimization; capacity race |
| 19 | Course/section rosters | **BROKEN** (confidentiality) | Any authenticated user |
| 20 | Department-head dashboard | PARTIAL | Controller-scoped; broad route, no UI guard |
| 21 | Admin academic setup | PARTIAL | CRUD + soft delete; sub-role gaps |
| 22 | Registrar permission matrix | WORKING | Enforced and tested |
| 23 | Reports | PARTIAL | Role-gated; granular permissions ignored |
| 24 | Documents (slip, letter, record, transcript) | WORKING | Scoped, escaped, permission-gated |
| 25 | Notifications / email | WORKING (service) | Tests; SMTP unconfigured here |
| 26 | Warnings / exit exams / deficiencies | WORKING | Registrar + student endpoints |
| 27 | Transfers / withdrawals / readmissions | WORKING | Guarded state transitions, transactions |
| 28 | Student lifecycle promotion / graduation | PARTIAL | Race; post-commit notification errors |
| 29 | Institutional settings administration | **MISSING** | No API/UI to change policy settings |
| 30 | Ministry integration | **MISSING** | Placeholder only |

---

## 3. Findings

### A. Registration and academic records

---

### F-01 · Section capacity is checked before insert with no database guarantee
- **Severity:** P1 High
- **Module:** Registration approval (`registration.service.js:548-589`)
- **Classification:** PARTIAL
- **Evidence:** Approval reads `_count.enrollments` and compares with `maxStudents`, then creates `SectionEnrollment`. `SectionEnrollment` has `@@unique([studentId, sectionId])` but no constraint on total seats. Two concurrent approvals can both observe a free seat.
- **Business impact:** Oversubscribed sections, timetable/room violations, and manual cleanup; the system's capacity promise is not enforceable under concurrency.
- **Recommended correction:** Allocate seats with a conditional counter update (`Section.enrolledCount` or `UPDATE ... WHERE enrolled < max`) or a per-section advisory lock inside the transaction; keep idempotency on `(studentId, sectionId)`.
- **Required verification test:** Integration test with one free seat and two concurrent approvals → exactly one 200 and one documented 409; final enrollment count equals `maxStudents`.

---

### F-02 · `Course.currentEnrollment` is a denormalized counter that includes completed enrollments and is never decremented
- **Severity:** P2 Medium
- **Module:** Course capacity / registration (`registration.service.js:611-614`, `Course` model)
- **Classification:** PARTIAL
- **Evidence:** Read-only reconciliation: `CS202` stored 4 = 4 `Enrollment` rows (2 ENROLLED + 2 COMPLETED); `NUR301` stored 4 = 2 ENROLLED + 2 COMPLETED; `IT302`, `PHARM101`, `BUS301` similarly count historical rows. Approval increments the counter; completion and drop paths do not decrement it.
- **Business impact:** "Current enrollment" overstates active students; dashboards and any capacity logic that uses it are wrong; the field cannot be trusted for reporting.
- **Recommended correction:** Either derive active counts by status, or update the counter on every transition (enroll, drop, complete, fail) and run a one-time reconciliation migration.
- **Required verification test:** Reconciliation query returns 0 mismatches between the counter and `Enrollment` rows with status `ENROLLED`; a test completes and drops a course and asserts the counter decreases.

---

### F-03 · Submitting a registration advances the student's current semester before approval
- **Severity:** P2 Medium
- **Module:** Registration submit (`registration.service.js:430-437`)
- **Classification:** PARTIAL
- **Evidence:** `submitRegistration` sets `Student.currentSemesterId`, `currentSemester`, and `registrationStatus: 'SUBMITTED'` inside the submit transaction. Approval later sets the same fields to `APPROVED` (`registration.service.js:652-659`).
- **Business impact:** A student's lifecycle state changes without registrar approval. If the registration is rejected, the student remains pointed at the unapproved semester, affecting curriculum selection, progression, and reporting.
- **Recommended correction:** Set `registrationStatus` on submit, but update `currentSemesterId`/`currentSemester` only on approval; reset on rejection.
- **Required verification test:** Submit then reject a registration → `currentSemesterId` is unchanged from before submission.

---

### F-04 · Approved ADD requests create a section enrollment but not the legacy enrollment or capacity counter
- **Severity:** P1 High
- **Module:** Course change requests (`registrationRequest.service.js:249-262`)
- **Classification:** PARTIAL
- **Evidence:** ADD creates `SectionEnrollment` and `RegistrationCourse` only. The canonical approval path creates both `SectionEnrollment` and `Enrollment` and increments `Course.currentEnrollment` (`registration.service.js:570-615`). Grade entry and transcripts read the legacy `Enrollment` model.
- **Business impact:** An added course is invisible to grading and transcript logic; the two enrollment representations diverge, and the course counter is understated.
- **Recommended correction:** Route ADD through the same shared enrollment helper used by `approveRegistration`, inside one transaction and idempotently.
- **Required verification test:** Approve an ADD → exactly one `SectionEnrollment`, one `Enrollment`, and a +1 counter; re-approval is a no-op.

---

### F-05 · Approved DROP requests leave the legacy enrollment and do not adjust capacity or finances
- **Severity:** P1 High
- **Module:** Course change requests (`registrationRequest.service.js:239-248`)
- **Classification:** PARTIAL
- **Evidence:** DROP deletes `RegistrationCourse` and `SectionEnrollment` only. `Enrollment` is not updated or deleted, `Course.currentEnrollment` is not decremented, no invoice/credit note is created, and no audit of the academic record is retained beyond the request row.
- **Business impact:** A dropped course still appears as enrolled, can still receive a grade, and still occupies course capacity. Tuition is never adjusted, producing billing disputes.
- **Recommended correction:** Mark the legacy enrollment `DROPPED` with `droppedAt` (preserve history), remove or mark section enrollment, reconcile the counter, and apply a documented refund/credit policy in the same transaction.
- **Required verification test:** Approve a DROP → `Enrollment.status = DROPPED`, section seat released, counter decremented, and the finance outcome matches the policy; the second approval is a no-op.

---

### F-06 · Add/drop requests bypass curriculum, prerequisite, credit-limit, and deadline validation
- **Severity:** P2 Medium
- **Module:** Course change requests (`registrationRequest.service.js:137-186`)
- **Classification:** PARTIAL
- **Evidence:** Creation checks lifecycle eligibility, registration window (only `UPCOMING` is blocked), course existence, and presence in the registration. It does not check curriculum membership, prerequisites, min/max credits, completed-course duplicates, or add/drop deadlines; the approval path only re-checks section capacity.
- **Business impact:** Students can add courses they cannot legally take and exceed credit limits, bypassing the policy engine that governs normal registration.
- **Recommended correction:** Reuse `validateRegistration` for add/drop with the changed selection set and an add/drop-specific window policy.
- **Required verification test:** ADD for a course outside the curriculum, or a course with a missing prerequisite, or beyond the credit cap → 400 with the same error codes as normal registration.

---

### F-07 · Approved late-registration fees are recorded but never invoiced
- **Severity:** P2 Medium
- **Module:** Late registration (`registrationRequest.service.js:104-112`)
- **Classification:** PARTIAL
- **Evidence:** Approval stores `lateFeeAmount` from settings on `LateRegistrationRequest`. No `Invoice`, `Payment`, or `StudentPayment` is created for it; no waiver record exists.
- **Business impact:** Approved late fees are uncollectable and unreconciled; the financial record is incomplete.
- **Recommended correction:** On approval with a fee > 0, create a linked invoice/charge idempotently, or require an explicit waiver reason.
- **Required verification test:** Approve a late request with fee 500 → exactly one charge of 500 appears on the student's account; re-approval creates nothing; waiver path records the reason.

---

### F-08 · Student progression is a read-then-update race
- **Severity:** P2 Medium
- **Module:** Lifecycle (`lifecycle.service.js:172-211`, `261-275`)
- **Classification:** PARTIAL
- **Evidence:** `progressStudent` reads `currentYear`, computes `newYear = currentYear + 1`, then updates unconditionally with `tx.student.update`. Two concurrent calls (bulk progress and single progress) both promote.
- **Business impact:** Students can skip a year/level; audit entries record a stale `fromYear`; academic standing becomes wrong.
- **Recommended correction:** `updateMany({ where: { id, currentYear: student.currentYear, status: ... }, data: { currentYear: newYear } })` and treat 0 rows as a no-op/retry.
- **Required verification test:** Two concurrent `progressStudent` calls → exactly one promotion and one no-op; final `currentYear` is +1.

---

### F-09 · Notification failures after commit report failure for committed lifecycle changes
- **Severity:** P2 Medium
- **Module:** Lifecycle (`lifecycle.service.js:264-306`)
- **Classification:** PARTIAL
- **Evidence:** The transaction commits the promotion, then `sendNotification` is awaited. A notification error propagates to the caller.
- **Business impact:** The registrar sees an error and may retry, causing a second promotion; students may miss the notice.
- **Recommended correction:** Make notifications best-effort (`Promise.allSettled`) or use an outbox processed after commit.
- **Required verification test:** Mock notification failure → endpoint returns success with a warning and the student is promoted exactly once.

---

### F-10 · Registration status can be set to arbitrary workflow values without side effects
- **Severity:** P2 Medium
- **Module:** Registrar registration status (`registrar.controller.js:473-492`)
- **Classification:** PARTIAL
- **Evidence:** `updateRegistrationStatus` accepts `DRAFT`, `SUBMITTED`, `WAITLISTED` and updates the row directly, without reconciling `RegistrationCourse`, `SectionEnrollment`, `Enrollment`, or `Student.registrationStatus`. The separate approve endpoint performs those effects.
- **Business impact:** A registrar can move an approved registration backwards or mark one submitted without the enrollment effects, leaving registration, enrollment, and student status inconsistent.
- **Recommended correction:** Enforce a state machine; route all transitions through one service that performs the required side effects.
- **Required verification test:** Table-driven transition test (DRAFT→SUBMITTED→APPROVED/REJECTED/WAITLISTED) asserts side effects and rejects illegal transitions.

---

### B. Teaching, rosters, and department head

---

### F-11 · Any instructor can enter or read grades for any course
- **Severity:** P1 High
- **Module:** Grades (`grade.routes.js:10,13`; `grade.controller.js:65-184`)
- **Classification:** BROKEN
- **Evidence:** `enterFinalGrade` and `getCourseGrades` accept `courseId`/`studentUserId` from the request and never check that the caller teaches the course or section. Only the role `INSTRUCTOR` is required.
- **Business impact:** Academic fraud (grade alteration) and disclosure of grades and student emails across the institution.
- **Recommended correction:** Add a course-ownership guard (section instructor, course instructor, or department head) before both handlers; audit every grade change with actor and prior value.
- **Required verification test:** Unassigned instructor → 403 on both endpoints; assigned instructor → 200; grade change writes an audit row with the old and new score.

---

### F-12 · Assignment creation, submission review, and grading lack ownership and enrollment checks
- **Severity:** P1 High
- **Module:** Assignments (`assignment.routes.js:19-22`; `assignment.controller.js:7-45,150-216,218-300`)
- **Classification:** PARTIAL
- **Evidence:** Any `INSTRUCTOR`/`ADMIN` can create an assignment for any course, list any assignment's submissions with student emails, and grade any submission. Any student can submit to any assignment without being enrolled in its course.
- **Business impact:** Unauthorized grade writes, PII disclosure, and bogus submissions that pollute gradebooks.
- **Recommended correction:** Instructor course-ownership middleware; student enrollment check against the assignment's course; restrict `ADMIN` operations to intentional admin scope.
- **Required verification test:** Unassigned instructor 403; unenrolled student 403; assigned instructor and enrolled student succeed.

---

### F-13 · Any authenticated user can read a full course roster with student emails
- **Severity:** P1 High
- **Module:** Courses (`course.routes.js:21`; `course.controller.js:100-142`)
- **Classification:** BROKEN (confidentiality)
- **Evidence:** Live probe with a student token on `GET /api/courses/:id` returned 4 enrollment records including student names and institutional emails. The route requires authentication only.
- **Business impact:** Student directory disclosure to every account; enables phishing and harassment.
- **Recommended correction:** Allow only the course instructor, enrolled students (minimal projection), registrar, and admin; never return institutional emails to students.
- **Required verification test:** Student token → 403 or a projection without emails; enrolled student sees only their own record; instructor/registrar see the roster.

---

### F-14 · Any authenticated user can read a section roster including payment status
- **Severity:** P1 High
- **Module:** Sections (`section.routes.js:36`; `section.controller.js:474-516`)
- **Classification:** BROKEN (confidentiality)
- **Evidence:** Live probe with a student token returned the section roster with student name, email, department, program, and latest `studentPayments` status. Instructor access is ownership-checked at the top of the handler; student/registrar/admin access is not.
- **Business impact:** PII plus financial status disclosure.
- **Recommended correction:** Role and ownership checks; split the projection by role; remove payment data from the academic roster.
- **Required verification test:** Student 403; assigned instructor 200 without payment fields; registrar 200.

---

### F-15 · Announcement creation is unrestricted within the instructor role and global announcements are allowed
- **Severity:** P2 Medium
- **Module:** Announcements (`announcement.controller.js:68-105`; `announcement.routes.js:8`)
- **Classification:** PARTIAL
- **Evidence:** `POST /api/announcements` accepts any `courseId`, `isGlobal: true`, and `targetRole` from an `INSTRUCTOR`; no ownership or content validation exists.
- **Business impact:** Any instructor can broadcast institution-wide messages or post to courses they do not teach.
- **Recommended correction:** Require ownership for course announcements; restrict global announcements to ADMIN/REGISTRAR; validate title/content length.
- **Required verification test:** Instructor posting to a foreign course or globally → 403; own course → 201; admin global → 201.

---

### F-16 · Course material management is missing
- **Severity:** P2 Medium
- **Module:** Courses / materials (`Material` model; no route)
- **Classification:** MISSING
- **Evidence:** The `Material` model exists and is read in `getCourse` (`course.controller.js:126-130, 260, 277`), but no route or controller creates or deletes materials.
- **Business impact:** Instructors cannot distribute course materials through the portal; the read path always shows what was seeded.
- **Recommended correction:** Add instructor-owned upload/list/delete endpoints reusing the existing upload utility and `/uploads` authorization model.
- **Required verification test:** Instructor uploads a PDF to their course → student enrolled in the course can download it; outsider cannot.

---

### F-17 · Department-head surface is guarded by role only and has no frontend role guard
- **Severity:** P2 Medium
- **Module:** Department head (`departmentHead.routes.js:16-25`; `role.middleware.js:23-47`; `App.jsx:63-67`)
- **Classification:** PARTIAL
- **Evidence:** All routes use `allowRoles('INSTRUCTOR','ADMIN')`; the dedicated `isDepartmentHead` middleware is unused (router comment says it is not fixed). Controllers scope by `headId` and reject cross-department assignment (probe returned 403 for a non-head assigning to a CS course). The frontend route uses `ProtectedRoute` without `allowedRoles`, and `RoleRedirect` sends instructors (including heads) to `/instructor`.
- **Business impact:** Non-head instructors reach the API surface and the page; real department heads do not land on their dashboard. Authorization depends on scattered controller checks rather than one gate.
- **Recommended correction:** Fix and apply `isDepartmentHead`, add the frontend role/head guard, and route heads to the dashboard.
- **Required verification test:** Non-head instructor → 403 on every department-head route and redirected in the UI; head → 200 and lands on the dashboard after login.

---

### C. Payments and finance

---

### F-18 · Bank transaction verification is a mock that accepts fabricated IDs
- **Severity:** **P0 Critical**
- **Module:** Payments (`payment.controller.js:256-265, 334-365`)
- **Classification:** BROKEN
- **Evidence:** `mockBankVerify` returns success for hard-coded demo IDs and for any string matching `^(AWB|TLB|CBE|BOA)-\d{5,}$`. `POST /api/payments/verify` is available to students. On success it marks the payment `SUCCESSFUL` and the invoice `PAID` with `dueAmount: 0`.
- **Business impact:** Direct tuition fraud: a student can settle any invoice without paying. Finance records become untrustworthy.
- **Recommended correction:** Remove the mock from production code paths (test-only flag), integrate a real bank/provider verification call, and reconcile the confirmed amount against the invoice server-side before settlement.
- **Required verification test:** In a production configuration, `AWB-12345` is rejected and no invoice changes; a provider-confirmed transaction with the correct amount settles exactly once; a wrong amount does not.

---

### F-19 · The public legacy webhook trusts caller-supplied status
- **Severity:** **P0 Critical**
- **Module:** Payments (`payment.routes.js:39`; `payment.controller.js:373-391`)
- **Classification:** BROKEN
- **Evidence:** `POST /api/webhooks/legacy-webhook` (also reachable via `/api/payments` and `/api/pay`) has no authentication or signature check. A caller who knows a `referenceNumber` can post `{ status: "SUCCESS" }` and the handler marks the payment `SUCCESSFUL` and the invoice `PAID`. The live probe confirmed the route is public (404 "Reference not found" for an unknown reference).
- **Business impact:** Anyone with a leaked reference can forge a successful payment. References appear in receipts, pages, and logs.
- **Recommended correction:** Disable the route, or require an HMAC signature, an IP allowlist, and provider-side verification of status and amount; never trust the body.
- **Required verification test:** Valid reference without a signature → 401 and no state change; correctly signed provider payload with mismatched amount → rejected.

---

### F-20 · Payment approval marks the invoice fully paid regardless of the amount received
- **Severity:** P1 High
- **Module:** Payments (`payment.controller.js:585-604`)
- **Classification:** BROKEN
- **Evidence:** Approval sets `Payment.status = APPROVED` and `Invoice.paidAmount = invoice.totalAmount` even when `payment.amount` is smaller; `dueAmount` is not recomputed.
- **Business impact:** Underpayments are recorded as full settlement, creating untracked receivables.
- **Recommended correction:** Recompute `paidAmount` as the sum of settled payments, `dueAmount = totalAmount - paidAmount`, derive status, and do it in one transaction with an optimistic guard.
- **Required verification test:** Approve ETB 100 against a ETB 1,000 invoice → paid 100, due 900, status not PAID; approve the remainder → PAID.

---

### F-21 · Verifying a payment proof force-closes the invoice
- **Severity:** P1 High
- **Module:** Registrar finance (`registrar.controller.js:344-370`)
- **Classification:** BROKEN
- **Evidence:** Verification sets `Invoice.paidAmount = payment.amount`, `dueAmount: 0`, `status: 'SUCCESSFUL'`.
- **Business impact:** A partial bank transfer closes the invoice; later payments have no due amount to attach to.
- **Recommended correction:** Same reconciliation rule as F-20; never set `dueAmount` to zero unless the arithmetic says so.
- **Required verification test:** Partial-proof verification → correct partial due; full proof → PAID; duplicate verification is rejected.

---

### F-22 · Manual payment recording is non-transactional and accepts invalid amounts
- **Severity:** P1 High
- **Module:** Registrar finance (`registrar.controller.js:248-325`)
- **Classification:** PARTIAL
- **Evidence:** `amount` is used without validating that it is positive, numeric, or ≤ `dueAmount`. The `payment.create` and `invoice.update` are separate operations. Overpayment yields a negative `dueAmount`; a failure between writes leaves a recorded payment with an unmodified invoice.
- **Business impact:** Corrupted balances and orphaned receipts; cash reconciliation fails.
- **Recommended correction:** Validate `0 < amount <= dueAmount` (plus explicit overpayment policy), wrap both writes in a transaction, and use an idempotency reference.
- **Required verification test:** Negative and over-limit amounts → 400; simulated failure after payment create rolls back both rows; a valid partial payment updates both consistently.

---

### F-23 · Payment status vocabulary is inconsistent across modules
- **Severity:** P1 High
- **Module:** Finance (`PaymentStatus` enum; `payment.controller.js`; `registrar.controller.js`; `registration.service.js:28`)
- **Classification:** PARTIAL
- **Evidence:** Different paths produce `APPROVED` (approvePayment), `SUCCESSFUL` (verifyPayment, verifyPaymentProof), `SUCCESS` (Chapa/StudentPayment), and `PAID` (invoice). Clearance checks use `PAID/SUCCESS/SUCCESSFUL` in one place and `notIn: ['PAID','SUCCESSFUL']` in others (`registrar.controller.js:995, 1103`), which misses `SUCCESS`.
- **Business impact:** A student paid through Chapa can still be listed as unpaid or blocked from registration; reports disagree with each other.
- **Recommended correction:** Define one canonical payment/invoice state machine and shared predicates; migrate existing values once.
- **Required verification test:** Table-driven test over every status → clearance, unpaid list, and reports agree; no status is treated differently by different modules.

---

### F-24 · Duplicate route paths shadow intended handlers
- **Severity:** P1 High
- **Module:** Payments (`payment.routes.js:29-30, 35, 42-43`)
- **Classification:** BROKEN
- **Evidence:** `POST /initiate` and `GET /status/:reference` are declared twice; Express uses the first. Live probes: `POST /api/payments/initiate` returned the unified handler error ("Valid amount is required"); `GET /api/pay/status/...` returned the unified handler's "Payment record not found". The Chapa `GET /status/:tx_ref` is therefore unreachable.
- **Business impact:** The Chapa return/polling flow can never see its own `StudentPayment` record; legacy initiation is dead; behavior depends on declaration order.
- **Recommended correction:** Remove duplicates and namespace provider routes (`/chapa/status/:txRef`, `/legacy/initiate`); add a startup route-uniqueness assertion.
- **Required verification test:** A route-table unit test asserts no duplicate method+path; each provider's status endpoint returns its own record.

---

### F-25 · Payment administration bypasses the registrar permission matrix
- **Severity:** P1 High
- **Module:** Payments authorization (`payment.routes.js:49-58`)
- **Classification:** PARTIAL
- **Evidence:** Payment approval, rejection, invoice generation, and discount use only `allowRoles('ADMIN','REGISTRAR')`. Registrar finance routes use `requireRegistrarPermission('finance.manage')` (`registrar.routes.js:107-110`), proving the intended control exists.
- **Business impact:** A registrar sub-role without finance rights (e.g., `ADMISSIONS_OFFICER`) can settle payments and issue discounts through the payment router.
- **Recommended correction:** Apply `requireRegistrarPermission('finance.manage')` to mutations and `finance.view` to reads.
- **Required verification test:** `ADMISSIONS_OFFICER` token → 403 on approve/reject/generate/discount; `FINANCE_OFFICER` → 200.

---

### F-26 · Payment status lookups do not verify ownership
- **Severity:** P2 Medium
- **Module:** Payments (`payment.controller.js:56-78, 217-245`)
- **Classification:** PARTIAL
- **Evidence:** Both lookups fetch by reference/`tx_ref` alone. Any student who knows another reference sees its status and amount.
- **Business impact:** Financial and behavioral data disclosure; references are guessable in the legacy format (`ATL-YYYY-NNNNN`).
- **Recommended correction:** Scope the query by the authenticated student's `studentId`.
- **Required verification test:** Student B queries student A's reference → 404/403; own reference → 200.

---

### F-27 · Chapa and Awash flows are disconnected from invoices and registration
- **Severity:** P1 High
- **Module:** Payments (`payment.controller.js:9-45, 100-128, 164-212`; `paymentService.js:21-120`)
- **Classification:** PARTIAL / UNVERIFIED
- **Evidence:** `StudentPayment` is created with a client-supplied `amount` and no `invoiceId`; `Payment` for the unified flow also has no invoice. Webhooks update only `StudentPayment`/`Payment`, never `Invoice` or `SemesterRegistration`. Nothing validates the paid amount against a fee.
- **Business impact:** Online payments do not clear holds or mark registration paid; students can pay twice or pay an arbitrary amount; finance must reconcile manually.
- **Recommended correction:** Initiate from an invoice, compute the amount server-side, and settle the invoice + registration in one transaction from the verified webhook.
- **Required verification test:** Chapa sandbox: pay an invoice → invoice PAID with the exact amount, registration unblocked, no duplicate settlement on webhook replay.

---

### F-28 · Chapa webhook signature is computed over re-serialized JSON and accepts an empty secret
- **Severity:** P1 High
- **Module:** Payments (`payment.controller.js:164-174`)
- **Classification:** PARTIAL
- **Evidence:** `HMAC(JSON.stringify(req.body))` is compared to `x-chapa-signature`; Express has already parsed and reserialized the body, which is not byte-identical to the provider's payload. `process.env.CHAPA_WEBHOOK_SECRET || ''` means a missing secret produces a predictable HMAC.
- **Business impact:** Legitimate webhooks may fail; a missing secret makes signature forgery trivial.
- **Correction:** Capture the raw body for this route and reject requests when the secret is unset.
- **Required verification test:** Signature over raw bytes passes, a tampered body fails, and an unset secret returns 503.

---

### F-29 · Awash retry recursion never increments the attempt counter
- **Severity:** P2 Medium
- **Module:** Awash provider (`providers/awashService.js:47-59`)
- **Classification:** BROKEN
- **Evidence:** On a 5xx, `initiatePayment` calls `retryInitiation(paymentData, 1)`, which calls `initiatePayment(paymentData)` again; the next failure resets to attempt 1. The `attempt > 3` guard is unreachable.
- **Business impact:** Infinite retry with growing delays on provider outages; requests hang and consume resources.
- **Recommended correction:** Pass `attempt + 1` or implement a bounded loop with backoff.
- **Required verification test:** Mock three consecutive 5xx responses → exactly three attempts, then a controlled error.

---

### D. Administration, settings, and data

---

### F-30 · Admin sub-role checks cover only a fraction of admin mutations
- **Severity:** P2 Medium
- **Module:** Admin (`admin.routes.js:24-47`; `adminRole.middleware.js:7-23`)
- **Classification:** PARTIAL
- **Evidence:** `requireAdminRole` is used only for deleted lists, restores, student deletion, and audit logs. Department/program create/update/delete and student update are open to any `ADMIN`. The middleware defaults a missing `adminRole` to `SUPER_ADMIN`.
- **Business impact:** Lower-privileged admins can restructure academic data; legacy accounts silently receive the highest privilege.
- **Recommended correction:** Define the minimum sub-role per mutation and fail closed when `adminRole` is absent.
- **Required verification test:** Matrix test across sub-roles for every admin route; a token without `adminRole` is denied on SUPER_ADMIN-only routes.

---

### F-31 · Reports ignore registrar granular permissions
- **Severity:** P2 Medium
- **Module:** Reports (`reports.routes.js:13-21`)
- **Classification:** PARTIAL
- **Evidence:** The router gates on role only. Registrar sub-roles have `dashboard.view`, `finance.view`, `students.view`, `admissions.view` in the matrix, and the frontend exposes `/registrar/reports`.
- **Business impact:** Any registrar can export financial, student, and admissions data.
- **Recommended correction:** Apply `requireRegistrarPermission` per report.
- **Required verification test:** `ADMISSIONS_OFFICER` → 403 on `/reports/finance`; `FINANCE_OFFICER` → 200.

---

### F-32 · Institutional policy settings have no administration interface
- **Severity:** P2 Medium
- **Module:** Settings (`settings.service.js:109-150`; no route)
- **Classification:** MISSING
- **Evidence:** Credit limits, clearance rules, late fee, progression/graduation thresholds, and transfer/withdrawal rules live in `SystemSetting` defaults, but only the registrar permission matrix has an update endpoint.
- **Business impact:** Changing a policy requires code/DB intervention; the "configurable" design is not operable.
- **Recommended correction:** ADMIN-only settings endpoints with schema validation, audit logging, and a UI.
- **Required verification test:** Update `registration.maxCreditsPerSemester` via API → a registration above the new limit is rejected and an audit row is written.

---

### F-33 · The single-active-semester invariant is enforced only in application code
- **Severity:** P2 Medium
- **Module:** Semesters (`schema.prisma:35-37`; `registrar.controller.js:58-80`; `academic.routes.js:49-61`)
- **Classification:** PARTIAL
- **Evidence:** `AcademicSemester` has `@@unique([type, year])` but no partial unique index on `isActive`. Activation does `updateMany({ isActive: true }, false)` then `update(id, true)` outside a transaction.
- **Business impact:** Concurrent activations can leave two active semesters; registration then picks one arbitrarily (`findFirst`).
- **Recommended correction:** Partial unique index `WHERE "isActive"` plus a transaction for the swap.
- **Required verification test:** Two concurrent activations → exactly one active; a direct SQL insert of a second active row fails.

---

### F-34 · Fee-structure uniqueness ignores academic year and creation ignores study mode
- **Severity:** P2 Medium
- **Module:** Finance (`schema.prisma:201`; `registrar.controller.js:95-133`)
- **Classification:** PARTIAL
- **Evidence:** Unique key is `(programId, semesterId, studyMode)`. `createFeeStructure` does not read or set `studyMode`, so every structure is `REGULAR`; a second mode cannot be priced. `academicYear` is stored but excluded from the key.
- **Business impact:** Extension/evening students cannot have distinct fees; reusing a semester across years collides.
- **Correction:** Include `academicYear` after data review; accept and validate `studyMode`.
- **Required verification test:** Create REGULAR and EXTENSION structures for the same program/semester → both persist; duplicate same mode/year → 400.

---

### F-35 · Invoices have no uniqueness per student and semester
- **Severity:** P1 High
- **Module:** Finance (`schema.prisma:245-267`; `registrar.controller.js:175-220`; `payment.controller.js:283-300`)
- **Classification:** PARTIAL
- **Evidence:** No `@@unique([studentId, semesterId])`. Invoice generation creates unconditionally; payment initiation does `findFirst` then `create`. The current database has 0 invoices, so no duplicates exist yet.
- **Business impact:** Retried or concurrent generation creates duplicate invoices; payments attach to an arbitrary one and balances split.
- **Recommended correction:** Deduplicate (none currently), add the unique constraint, and use `upsert` in both paths.
- **Required verification test:** Two concurrent generations → one invoice; direct duplicate insert fails; payment initiation reuses the invoice.

---

### F-36 · Query scalability issues: per-program N+1 counts and unpaginated instructor lists
- **Severity:** P3 Low
- **Module:** Academic API (`academic.controller.js:198-202, 347-355`)
- **Classification:** PARTIAL
- **Evidence:** `getPrograms` runs two counts per program in `Promise.all`; `getInstructors` returns every instructor with user/department data and no pagination.
- **Business impact:** Latency and payload growth as the institution scales; avoidable database load on public-ish endpoints.
- **Recommended correction:** Use `groupBy`/`include _count` and a shared pagination envelope.
- **Required verification test:** With 100 programs, query count is constant; instructors endpoint returns a bounded page with a next cursor.

---

### F-37 · Public admissions has no duplicate-application guard
- **Severity:** P3 Low
- **Module:** Admissions (`registrar.controller.js:511-668`; `schema.prisma:40-60`)
- **Classification:** PARTIAL
- **Evidence:** Only `applicationNumber` is unique. The same person can submit unlimited applications for the same program/intake; the endpoint is public and file-uploading.
- **Business impact:** Duplicate student creation risk at acceptance, storage abuse, and manual review noise.
- **Recommended correction:** Check for an existing open application by email + program + intake, and rate-limit the route.
- **Required verification test:** Second identical application → 409; different intake → allowed.

---

### F-38 · Frontend contains placeholder actions and a dead registration call
- **Severity:** P3 Low
- **Module:** Frontend (`SectionManagement.jsx:114,119`; `AuthContext.jsx:82-107`)
- **Classification:** PARTIAL
- **Evidence:** Analytics and section-detail buttons toast "coming soon". `AuthContext.register` still posts to `/auth/register`, which always returns 403, although `/register` redirects to `/apply`.
- **Business impact:** Misleading UI and dead code that can resurface.
- **Recommended correction:** Implement or remove the placeholder actions; delete the register client path.
- **Required verification test:** UI test asserts no "coming soon" controls; no client call to `/auth/register`.

---

### F-39 · The generic `/payment-status` route renders the Chapa-specific page
- **Severity:** P3 Low
- **Module:** Frontend (`App.jsx:75-79`)
- **Classification:** PARTIAL
- **Evidence:** `/payment-status` renders `ChapaPaymentPage`, which reads `tx_ref` and polls `/pay/status/:tx_ref` (shadowed, see F-24).
- **Business impact:** Non-Chapa returns and generic status links show the wrong provider UI and poll the wrong endpoint.
- **Recommended correction:** Provider-agnostic status page keyed by reference.
- **Required verification test:** ArifPay return URL renders the correct provider state; polling hits the right endpoint.

---

## 4. What is working well

- **Admission acceptance** is transactional and idempotent, with a guarded `updateMany` claim on the application (`registrar.controller.js:789-945`) and tests.
- **Registration approval** is transactional and idempotent, with a single policy-validation service shared by submission and approval, and tests for repeat approval.
- **Transfer, withdrawal, and readmission** flows use guarded `updateMany` transitions and transactions, and preserve historical records better than registration/finance paths.
- **Document generation** escapes HTML and is exposed through registrar-permission-gated, student-scoped endpoints.
- **The registrar permission matrix** is enforced on the registrar router and covered by unit tests.
- **Grading computation** uses one shared 4.0 scale and updates both enrollment models plus persisted CGPA in a transaction.
- **The Ministry integration is an honest placeholder** rather than a simulated success.

---

## 5. Cross-cutting observations

1. **Two parallel enrollment models** (`Enrollment` and `SectionEnrollment`) are written inconsistently by different flows. This is the root cause of F-04 and F-05 and should be fixed with one shared enrollment service before touching individual features.
2. **Finance has four settlement vocabularies and three verification paths.** Consolidation is a prerequisite for trustworthy reporting.
3. **Authorization is repeated per controller rather than centralized**, so coverage is uneven. Course/section/grade/assignment ownership checks are the largest gaps.
4. **The documented "100% complete / production ready" claims are not supported** by the findings above; `SYSTEM_STATUS.md` test counts are also stale (85/82 vs the current 101/88).
