# ATLAS_DATABASE_AUDIT.md

**System:** Atlas College Management Portal
**Baseline:** `main` @ `6c04874`
**Database audited:** PostgreSQL `atlas_portal` at `localhost:5432` (local development instance)
**Audit date:** 2026-12-13 / 2026-12-14
**Method:** Prisma migration status/diff/validate, schema review (41 models, 26 enums), read-only SQL introspection (`pg_indexes`, aggregate/count queries), and cross-checking of denormalized fields against source rows.
**Constraints:** No destructive operations, no load testing, no restore drill (no backup exists). Production data was not touched.

---

## 1. Connectivity and schema state

| Check | Command | Result |
|---|---|---|
| Database reachable | Prisma connect | **PASS** |
| Migration count | `npx prisma migrate status` | 24 migrations found |
| Migration state | `npx prisma migrate status` | "Database schema is up to date!" |
| Schema validity | `npx prisma validate` | **PASS** (valid) |
| Schema drift | `npx prisma migrate diff` | No difference between migrations and database |
| Schema size | `schema.prisma` | 41 models, 26 enums, 1,146 lines |

No schema changes were applied during this audit. The schema and migrations are in sync.

---

## 2. Data profile (read-only counts)

| Table | Rows |
|---|---|
| `User` | 53 |
| `Student` | 33 |
| `AdmissionApplication` | 2 |
| `Invoice` | 0 |
| `Payment` | 0 |
| `StudentPayment` | 0 |
| `SemesterRegistration` | 3 |
| `Course` | 88 |
| `Section` | 69 |
| `SectionEnrollment` | 95 |
| `Enrollment` | 185 |
| `AcademicSemester` | 3 (1 active: Spring 2026) |
| `Grade` | 0 |

The empty finance tables mean several finance findings are **latent** (no corrupt rows yet) rather than observed corruption. This is the right time to fix them before real money flows.

---

## 3. Integrity probes

| Probe | Query intent | Result |
|---|---|---|
| Duplicate invoices per student/semester | `GROUP BY studentId, semesterId HAVING count(*) > 1` | 0 (no unique constraint exists, so this is luck + low volume) |
| Duplicate semester registrations | same grouping | 0 (protected by `@@unique([studentId, semesterId])`) |
| Orphan invoices | invoice without student | 0 |
| Orphan payments | payment without student | 0 |
| Null institutional emails | `User.institutionalEmail IS NULL` | 0 |
| Active semesters | `AcademicSemester WHERE isActive` | 1 |
| Grade rows whose `studentId` matches `Student.id` / `User.id` | join both ways | 0 / 0 (table empty) |
| Sections with more than 10 enrollments | capacity sanity | 0 |
| `Course.currentEnrollment` vs `Enrollment` rows | per-course comparison | Numerically equal, **but counts COMPLETED rows as current** (see D-04) |

**Detail for D-04:** `CS202` stored 4 = 2 ENROLLED + 2 COMPLETED; `NUR301` stored 4 = 2 ENROLLED + 2 COMPLETED; `IT302` 2, `PHARM101` 2, `BUS301` 2 (all currently ENROLLED). The counter is a lifetime enrollment count, not a current-seat count.

---

## 4. Index audit

Introspected from `pg_indexes`. Only primary keys and declared uniques exist on most core tables; there are almost no secondary indexes for foreign keys, status filters, or report joins.

| Table | Existing indexes | Notable missing indexes |
|---|---|---|
| `Student` | PK, unique `studentId`, unique `userId` | `(programId)`, `(departmentId)`, `(status)`, `(currentSemesterId)` |
| `Invoice` | PK, unique `invoiceNumber`, unique `referenceNumber` | `(studentId)`, `(semesterId)`, `(status)`, `(studentId, semesterId)` unique |
| `Payment` | PK, unique `reference`, `referenceNumber`, `externalId`, `bankTransactionId`, `receiptNumber` | `(studentId)`, `(invoiceId)`, `(status)`, `(createdAt)` |
| `Enrollment` | PK, unique `(studentId, courseId, semesterId)` | `(studentId)`, `(courseId)`, `(semesterId)`, `(status)` |
| `Grade` | PK | `(studentId)`, `(courseId)`, `(semesterId)`, `(assignmentId)` |
| `AdmissionApplication` | PK, unique `applicationNumber` | `(status)`, `(programId)`, `(intakeSemesterId)`, `(email)` |
| `SemesterRegistration` | PK, unique `(studentId, semesterId)` | `(status)`, `(semesterId)`, `(invoiceId)` |
| `FeeStructure` | PK, unique `(programId, semesterId, studyMode)` | `(semesterId)` (leading column is program) |
| `SectionEnrollment` | PK, unique `(studentId, sectionId)`, `(sectionId, status)` | `(studentId)` covered by unique prefix |
| `Section` | PK, unique `(courseId, name, semesterId)`, unique `sectionCode`, `(instructorId, semesterId)`, `(semesterId, departmentId)` | good coverage |
| `StudentPayment` | PK, unique `reference` | `(studentId)`, `(status)` |

The newer request-workflow tables (transfer, withdrawal, readmission, integration logs, warnings, exit exams) do have declared indexes, showing the team knows how to do it; the original core tables were left behind.

---

## 5. Findings

---

### D-01 · `Invoice` has no uniqueness per student and semester
- **Severity:** P1 High
- **Module:** Finance schema (`schema.prisma:245-267`)
- **Evidence:** No `@@unique([studentId, semesterId])`. Both invoice generators create unconditionally (`registrar.controller.js:175-220`; `payment.controller.js:283-300` uses `findFirst` then `create`). Current rows: 0, so no duplicates yet.
- **Business impact:** Retried or concurrent generation creates multiple invoices for one term; payments attach to an arbitrary invoice and balances split across records. Reconciliation and clearance become unreliable.
- **Recommended correction:** After confirming no duplicates (true today), add the unique constraint in an additive migration and change both generators to `upsert`. Keep `invoiceNumber` unique.
- **Required verification test:** Migration applies cleanly on a copy of the database; two concurrent `generateInvoice` calls produce one row; a direct duplicate insert fails with a unique violation.

---

### D-02 · The single-active-semester invariant has no database constraint
- **Severity:** P2 Medium
- **Module:** Academic semester (`schema.prisma:28-38`; `registrar.controller.js:58-80`; `academic.routes.js:49-61`)
- **Evidence:** Only `@@unique([type, year])`. Activation is `updateMany` + `update` outside a transaction. The database currently has exactly one active semester.
- **Business Impact:** Two active semesters make `findFirst`-based registration, invoicing, and reports non-deterministic.
- **Recommended correction:** Add a partial unique index: `CREATE UNIQUE INDEX "AcademicSemester_one_active" ON "AcademicSemester" ("isActive") WHERE "isActive" = true;` and perform activation in a transaction.
- **Required verification test:** Concurrent activation leaves one active; direct SQL insert of a second active row fails; normal semester creation still works.

---

### D-03 · Missing secondary indexes on core tables
- **Severity:** P2 Medium
- **Module:** Schema-wide (see §4)
- **Evidence:** `Student`, `Invoice`, `Payment`, `Enrollment`, `Grade`, `AdmissionApplication`, `SemesterRegistration`, and `FeeStructure` have no secondary indexes beyond primary keys and uniques.
- **Business impact:** List endpoints, dashboards, permission joins, and reports degrade as data grows; some queries become sequential scans over PII tables.
- **Recommended correction:** Add indexes for verified hot paths (FKs used in joins, status filters, date ordering). Use `CREATE INDEX CONCURRENTLY` in production to avoid locks.
- **Required verification test:** `EXPLAIN ANALYZE` before/after on the top queries shows index scans instead of sequential scans; migration rollback plan documented.

---

### D-04 · `Course.currentEnrollment` is a denormalized lifetime counter, not current enrollment
- **Severity:** P2 Medium
- **Module:** Course / registration (`registration.service.js:611-614`)
- **Evidence:** The stored value equals all `Enrollment` rows, including `COMPLETED` (CS202 and NUR301 each store 4 with only 2 active). It is incremented on approval and never decremented on completion or drop.
- **Business impact:** Misleading capacity and analytics; any future logic that trusts it will overcount active students.
- **Recommended correction:** Reconcile once, then either compute active counts on read or update the counter on every status transition via one helper.
- **Required verification test:** Reconciliation query returns zero difference against `status = 'ENROLLED'`; completion and drop transitions decrement it; a migration backfill is idempotent.

---

### D-05 · Fee-structure key excludes academic year and creation ignores study mode
- **Severity:** P2 Medium
- **Module:** Finance schema (`schema.prisma:182-202`; `registrar.controller.js:95-133`)
- **Evidence:** `@@unique([programId, semesterId, studyMode])`; `academicYear` is stored but not keyed. `createFeeStructure` never reads `studyMode`, so all rows are `REGULAR`.
- **Business impact:** Cannot price extension/evening modes separately; a semester reused across years collides; invoices may be generated from the wrong year's fee.
- **Recommended correction:** Accept and validate `studyMode`; include `academicYear` in the uniqueness after checking existing data. Use an additive migration and a data backfill.
- **Required verification test:** REGULAR and EXTENSION structures for the same program/semester coexist; duplicate same mode/year returns a controlled 400; invoice generation selects the matching mode.

---

### D-06 · `PaymentStatus` is reused across unrelated entities with incompatible meanings
- **Severity:** P2 Medium
- **Module:** Finance schema (`schema.prisma:245-320, 929-941`)
- **Evidence:** The same enum types `Invoice.status`, `Payment.status`, and `StudentPayment.status`. Code paths write `PAID`, `APPROVED`, `SUCCESSFUL`, `SUCCESS`, `PENDING`, `FAILED`. Query predicates differ between modules (`registration.service.js:28` vs `registrar.controller.js:995,1103`).
- **Business Impact:** A Chapa payment (`SUCCESS` on `StudentPayment`) is invisible to an unpaid-invoice filter that excludes only `PAID`/`SUCCESSFUL`; clearing and reporting disagree.
- **Recommended correction:** Either separate enums per domain or define one canonical state machine and shared predicates, with a one-time data normalization.
- **Required verification test:** A table-driven test over every status value asserts consistent behavior for clearance, unpaid lists, and reports; the migration maps old values to the canonical set.

---

### D-07 · `Grade.studentId` references `User`, unlike every other `studentId`
- **Severity:** P3 Low (latent)
- **Module:** Grading schema (`schema.prisma:204-221`; `grade.controller.js:96-112`)
- **Evidence:** `Grade.user User @relation(fields: [studentId], references: [id])`, so `Grade.studentId` stores a `User.id`. `Enrollment`, `Invoice`, `Payment`, and `SectionEnrollment` all store `Student.id`. `enterFinalGrade` passes `studentUserId` into `Grade`, while the grading service uses `Student.id` for enrollment updates.
- **Business impact:** Today `Grade` is empty and the two IDs are joined only in separate flows, but any future join between `Grade` and `Enrollment` on `studentId` silently returns nothing or the wrong student.
- **Recommended correction:** Rename to `studentUserId` (or `userId`) or migrate the column to reference `Student`. Do it before grade volume exists.
- **Required verification test:** Migration backfills existing rows (none today); a join test from Grade to Student returns the expected student; no code writes a mismatched ID.

---

### D-08 · Section capacity is an application-only invariant with no DB guard
- **Severity:** P2 Medium
- **Module:** Sections / registration (`schema.prisma:880-927`; `registration.service.js:548-589`)
- **Evidence:** `Section.maxStudents` and `SectionEnrollment` rows are separate; no trigger, constraint, or counter enforces the limit. Concurrent approvals can oversubscribe.
- **Business impact:** Over-capacity sections and manual data repair.
- **Recommended correction:** Maintain an enrolled counter with a conditional update, or serialize allocations per section with an advisory lock; keep the existing unique student/section constraint.
- **Required verification test:** Concurrency test with one free seat and two approvals yields one success; final count ≤ `maxStudents`; repeated approval is idempotent.

---

### D-09 · Payment proof paths are stored as absolute filesystem paths
- **Severity:** P2 Medium
- **Module:** Payments (`payment.controller.js:460, 471, 567`)
- **Evidence:** `proofUrl = req.file.path` (e.g., `/home/.../uploads/receipts/x.png`). Every other document URL is stored relative (`/uploads/...`).
- **Business impact:** The value is not a usable URL, breaks when the deployment root changes, and discloses server layout in API responses.
- **Recommended correction:** Store `/uploads/receipts/<filename>` and migrate any existing rows.
- **Required verification test:** Uploaded proof URL starts with `/uploads/receipts/`; the registrar UI can open it; no absolute path appears in any API response.

---

### D-10 · JSON columns are unvalidated at the database level
- **Severity:** P3 Low
- **Module:** `AdmissionApplication.documents`, `SystemSetting.value`, `AuditLog.details`, `IntegrationLog` payloads
- **Evidence:** These are `Json` columns; shape is enforced only by callers (and some callers have none).
- **Business impact:** Malformed documents or settings can break consumers at read time; audit details are unqueryable without conventions.
- **Recommended correction:** Validate with Zod at the boundary, version the shapes, and document each JSON contract.
- **Required verification test:** Invalid documents payload is rejected with 400; a stored settings value with the wrong type falls back to the default with a warning.

---

### D-11 · No data retention or deletion model for admissions PII
- **Severity:** P2 Medium
- **Module:** `AdmissionApplication`, `User`, uploads
- **Evidence:** Applications, identity documents, and user records have no retention or purge fields; rejected applicants' documents remain in the uploads directory and git history indefinitely.
- **Business impact:** Unbounded PII retention and storage growth; compliance exposure.
- **Recommended correction:** Define retention per record type, add `retentionUntil`/purge jobs, and handle legal holds explicitly.
- **Required verification test:** A purge job deletes applications and documents past retention while preserving audit counts; legal-held records survive.

---

### D-12 · No backup, PITR, or restore procedure is configured or documented
- **Severity:** P1 High (production readiness)
- **Module:** Operations / database (`render.yaml`)
- **Evidence:** The Render blueprint declares a free-plan database with no backup configuration; no restore runbook exists in the repository.
- **Business impact:** Data loss from a bad migration, deletion, or provider incident is unrecoverable; the free plan's retention is not a backup strategy.
- **Recommended correction:** Enable provider backups/PITR (paid plan or external dump), document RPO/RTO, and rehearse a restore.
- **Required verification test:** Restore a dump into a scratch database and run integrity probes; measure RPO/RTO against the documented targets.

---

### D-13 · Migrations are forward-only with no rollback plan
- **Severity:** P2 Medium
- **Module:** `backend/prisma/migrations`
- **Evidence:** 24 Prisma migrations; Prisma does not generate down migrations. `render.yaml` runs `migrate deploy` on every deploy with no pre-deploy backup or rollback step.
- **Business impact:** A bad migration in production cannot be reversed without a manual, improvised restore.
- **Recommended correction:** Require a backup/snapshot before deploy, review each migration for destructive steps, and document a forward-fix/restore procedure.
- **Required verification test:** Dry-run the deploy pipeline on a copy; a deliberately failing migration is recovered using the documented procedure within the RTO.

---

## 6. Data-preservation assessment

The current database contains historical academic records (185 legacy enrollments, 95 section enrollments, 3 registrations) and 33 students. Any remediation must be additive:

1. **No column drops or renames without a compatibility window.** Use expand → backfill → contract.
2. **Unique constraints only after a read-only duplicate check** (performed: invoices and registrations are clean; re-run before each migration).
3. **Indexes via `CONCURRENTLY`** in production.
4. **Backfills idempotent and batched**, with counts logged.
5. **Backup before every migration deploy**, once backups exist.
6. **Never delete `Enrollment`, `Grade`, `Invoice`, `Payment`, or document rows to "fix" counters**; reconcile by adding state, not deleting history.

---

## 7. Database verdict

The schema is structurally sound, in sync with its migrations, and referentially clean in the current data. It is **not operationally safe for production finance or PII** because key invariants (invoice uniqueness, active semester, section capacity) live only in application code, the core tables lack indexes, one enum is overloaded across domains, and there is no backup/restore capability. None of the required fixes needs a destructive migration; all can be delivered as additive steps with backfills.
