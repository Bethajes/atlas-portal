# Atlas Portal — Authorization Matrix (Increment 4 / R-07)

## Actual roles in this repository

There are **four** base roles (`Role` enum) plus two sub-role enums. The
labels `DEPARTMENT_REGISTRAR`, `FINANCE_OFFICER`, and `DEPARTMENT_HEAD`
from planning documents map onto this schema as follows — no roles were
invented:

| Planning label | Actual representation |
|---|---|
| ADMIN | `Role=ADMIN` + `AdminRole` ∈ `SUPER_ADMIN` > `STAFF` > `REGISTRAR_ADMIN`. An ADMIN with no/invalid `adminRole` is **denied** the admin router (fail closed; login no longer synthesizes `SUPER_ADMIN`). |
| REGISTRAR | `Role=REGISTRAR` + `RegistrarRole` ∈ `SENIOR_REGISTRAR`, `ADMISSIONS_OFFICER`, `REGISTRATION_OFFICER`, `FINANCE_OFFICER`, `RECORDS_OFFICER`, gated per-operation by the configurable permission matrix (`registrarPermission.middleware`). ADMIN bypasses registrar permissions. |
| FINANCE_OFFICER | `Role=REGISTRAR` + `registrarRole=FINANCE_OFFICER` (finance.view/manage/clearance only; no grade or decision rights). |
| DEPARTMENT_HEAD | **Not a role.** An `INSTRUCTOR` whose Instructor id equals `Department.headId` for a department. Enforced by `isDepartmentHead` middleware + controller `headId` scoping. |
| DEPARTMENT_REGISTRAR | **Does not exist.** `User` has no department assignment; registrar sub-roles are functional and institution-wide. Department *workflow* (transfer current→receiving→decision, withdrawal/readmission clearance→decision) is enforced by service state machines plus senior-only decision permissions. True department-bound registrars would require a schema change (see Remaining risks). |
| INSTRUCTOR | `Role=INSTRUCTOR` + Instructor profile. Scoped to courses/sections they teach (`Course.instructorId` or a taught `Section`). |
| STUDENT | `Role=STUDENT` + Student profile. Scoped to their own records and enrolled courses. |

Enforcement layers: authentication → role gate (`authorizeRoles`/`allowRoles`)
→ granular permission (`requireRegistrarPermission` / `requireAdminRole`) →
object-level ownership (`src/services/authorization.service.js`). Frontend
route guards are UX only.

## Sensitive operations

| Operation | ADMIN | REGISTRAR (sub-role permission) | DEPARTMENT_HEAD | INSTRUCTOR | STUDENT | Record scope / business conditions |
|---|---|---|---|---|---|---|
| Enter final grade (`POST /grades/enter`) | ✓ | ✗ | ✓ if teaches course | ✓ only taught courses | ✗ | Course must exist; student must be enrolled (checked in tx); every write writes `ENTER_FINAL_GRADE` AuditLog with old/new values |
| Read course gradebook (`GET /grades/course/:id`) | ✓ | ✗ | ✓ if teaches | ✓ only taught courses | ✗ | DTO without emails |
| Assign section grade (`PUT /sections/:sid/students/:id/grade`) | ✓ | ✗ | ✓ if teaches section | ✓ only own sections | ✗ | Student must be enrolled in that section; audited (`ASSIGN_SECTION_GRADE`) |
| Create assignment (`POST /assignments`) | ✓ | ✗ | ✓ if teaches course | ✓ only taught courses | ✗ | — |
| List course assignments (`GET /assignments/course/:id`) | ✓ | ✗ | ✓ if teaches | ✓ only taught courses | ✗ (uses `/my-assignments`) | — |
| List submissions (`GET /assignments/:id/submissions`) | ✓ | ✗ | ✓ if teaches course | ✓ only taught courses | ✗ | Submission content/emails visible only to course instructor |
| Grade submission (`PUT /assignments/:id/grade`) | ✓ | ✗ | ✓ if teaches course | ✓ only taught courses | ✗ | Grade audited (`GRADE_ASSIGNMENT_SUBMISSION`) with old/new |
| Submit assignment (`POST /assignments/submit`) | ✗ | ✗ | ✗ | ✗ | ✓ enrolled only | Enrollment required via Enrollment **or** SectionEnrollment for the assignment's course |
| Course detail (`GET /courses/:id`) | Full roster DTO | Full roster DTO | Roster if teaches | Roster only if teaches; else empty | Own enrollment record only, no emails | Catalog fields for all authenticated; no payment fields ever |
| Course students (`GET /courses/:id/students`) | ✓ | ✓ | ✓ if teaches | ✓ only taught courses | ✗ | DTO: name, student code, email |
| Section detail/roster (`GET /sections/:id`) | ✓ | ✓ | ✓ if teaches section | ✓ only own sections | ✗ (uses `/my-enrollments`) | DTO without payment status |
| Instructor students (`GET /sections/my-students`) | ✗ | ✗ | ✓ own sections | ✓ own sections only | ✗ | No `studentPayments` fetched or returned |
| Student profile (`GET /academic/students/:id`) | ✓ any | ✓ any (`students.view` workflows) | ✗ | ✗ | Own only | Safe DTO (no credential fields, R-01) |
| Student list (`GET /academic/students`) | ✓ | ✓ | ✗ | ✗ | ✗ | — |
| Instructor directory (`GET /academic/instructors`) | ✓ | ✓ | ✓ | ✓ | ✗ | Sanitized directory DTO |
| Instructor schedule (`GET /academic/instructors/:id/schedule`) | ✓ any | ✓ any | Own only | Own only | ✗ | ID manipulation by instructors → 403 |
| Announcements create (`POST /announcements`) | ✓ incl. global | ✓ incl. global | Own courses | Own taught courses only; global → 403 | ✗ | title/content required |
| Section suggestions (`GET /sections/:id/suggestions`) | ✓ | ✓ | ✓ | ✓ | Own profile only | Student querying another studentId → 403 |
| Section validate (`POST /sections/validate`) | ✓ | ✓ | Own timetable | Own timetable only | ✗ | — |
| Department-head surface (`/department-head/*`) | ✓ oversight | ✗ | ✓ headed department only | ✗ non-heads → 403 | ✗ | Controllers re-scope by `headId`; promote is ADMIN-only + audited |
| Reports summary (`GET /reports/summary`) | ✓ all incl. finance | `dashboard.view`; finance block only with `finance.view` | ✗ | ✗ | ✗ | Finance aggregates stripped for non-finance registrars |
| Reports enrollments | ✓ | `registrations.view`; `isPaid` column only with `finance.view` | ✗ | ✗ | ✗ | — |
| Reports students / grades | ✓ | `students.view` | ✗ | ✗ | ✗ | — |
| Reports admissions | ✓ | `admissions.view` | ✗ | ✗ | ✗ | — |
| Reports finance | ✓ | `finance.view` only | ✗ | ✗ | ✗ | ADMISSIONS_OFFICER → 403 |
| Payment admin (`/payments/admin/*`, invoices, discounts) | ✓ | `finance.view` (read) / `finance.manage` (write) | ✗ | ✗ | ✗ | Settlement audited via PaymentEvent (R-04/R-05) |
| Student payments/invoices (`/payments/my-*`) | ✗ | ✗ | ✗ | ✗ | Own only | Scoped by caller's student profile; no ID parameter |
| Registrar admissions decisions | ✓ | `admissions.accept` (accept) / `admissions.review` (reject-path) | ✗ | ✗ | ✗ | Transactional, idempotent acceptance |
| Registration decisions | ✓ | `registrations.approve` / `registrations.reject` by target status | ✗ | ✗ | ✗ | — |
| Transfer workflow | ✓ | review/evaluate per matrix; **decision/finalize senior-only** (`transfers.approve/finalize`) | ✗ | ✗ | Own requests only | State machine: current-dept review → receiving-dept review → decision → finalize; steps cannot be skipped |
| Withdrawal / readmission | ✓ | dept review per matrix; **decision senior-only**; clearance requires `finance.clearance` | ✗ | ✗ | Own requests only | Same step-order enforcement in services |
| Warnings / exit exams / progression / graduation | ✓ | `students.progress` / `students.graduate` | ✗ | ✗ | Own status read-only | — |
| Documents (`/uploads`, registrar downloads) | ✓ | Per category/permission (R-02) | ✗ beyond registrar grants | ✗ beyond registrar grants | Own documents only | DocumentAsset ownership matrix (Increment 1) |
| Admin structure (`/admin/departments|programs`) | create/update: STAFF+; delete/restore/deleted-lists: SUPER_ADMIN | ✗ | ✗ | ✗ | ✗ | Router-level: missing/invalid adminRole denied everywhere |
| Admin students (`PUT /admin/students/:id`, delete) | update: STAFF+; delete: SUPER_ADMIN | ✗ | ✗ | ✗ | ✗ | — |
| Admin audit logs / analytics | audit-logs: SUPER_ADMIN; analytics: any valid adminRole | ✗ | ✗ | ✗ | ✗ | — |
| Integrations (`/integrations/*`) | ✓ any valid adminRole | ✗ | ✗ | ✗ | ✗ | Readiness/sync-prepare only; no external calls |
| Catalog reads (departments, programs, semesters, sections list, courses list) | ✓ | ✓ | ✓ | ✓ | ✓ | Public-catalog DTOs without student PII/payment data |

## Notes

- Registrar defaults with no assigned `registrarRole` still resolve to
  `SENIOR_REGISTRAR` for backward compatibility (`effectiveRegistrarRole`);
  this is a documented legacy default in the registrar matrix only — it
  does **not** apply to admin sub-roles, which now fail closed.
- Instructor "teaches" = `Course.instructorId` **or** instructor of any
  `Section` of the course, covering both assignment models in use.
- Grade writes (`ENTER_FINAL_GRADE`, `ASSIGN_SECTION_GRADE`,
  `GRADE_ASSIGNMENT_SUBMISSION`), department-head promotion
  (`PROMOTE_DEPARTMENT_HEAD`), payment settlements, and lifecycle actions
  write `AuditLog` rows; actor is always the authenticated user.

## Remaining authorization risks

- **No department-bound registrars:** without `User.departmentId` (schema
  change) a registrar cannot be scoped to one department; current
  mitigation is functional sub-role permissions + workflow state machines
  + senior-only decisions.
- Catalog endpoints (course/section lists, instructor directory for
  staff) still expose instructor names/institutional emails to broad
  authenticated audiences by design for admissions/registration UX.
- `GET /sections` list and course catalog remain visible to all
  authenticated users (metadata only, no rosters/PII beyond instructor
  name) — accepted catalog exposure, documented above.
- Token claims carry role/sub-role at issue; role changes take effect on
  refresh/login, except registrar permission checks that re-read the DB.
