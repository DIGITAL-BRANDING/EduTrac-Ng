# EduTrac NG — Product Rebuild Plan

## Goal

Use the school break to make EduTrac easier to learn, safer for student data, and dependable on the devices and network conditions Nigerian schools use. Each role should land on a focused home page with the tasks they need, plain language, useful empty states, and clear recovery when something fails.

## Product rules

- School-owned academic structures are configured by each school. No hidden school-type preset should create or imply a school curriculum.
- Every class belongs to a school-defined academic stage. Programmes, stages, classes and term enrolments must have clear, validated relationships.
- Admission applicants provide personal and guardian details; school staff assign the official class and stage during review.
- Parent and student accounts see only linked learner records. Staff access follows role and school scope on the server and in RLS.
- A successful save is confirmed by the server. Errors preserve entered data and explain the next step.
- Shared-device sessions expire safely. Offline behavior must not expose private student data after logout.
- English and Hausa copy, mobile-first layouts, low bandwidth, printing and assisted data entry are product requirements.

## Academic structure direction

The old school-type level presets are retired. The product model is a school-configured progression:

1. **Programme / pathway** — optional grouping such as Basic Education, Senior Secondary, Islamic Studies, ND Electrical Engineering, or a vocational track.
2. **Academic stage** — ordered, school-defined steps within a programme, such as Primary 1, JSS 1, Year 1, Tahfiz 2, or Level 3.
3. **Class group** — a delivery group attached to one stage, with a form teacher, capacity and optional subject combination.
4. **Term enrolment** — the learner's class placement for a specific academic period, with promotion history retained.

The first implementation keeps the current `programs`, `levels`, `classes` and `enrollments` tables for compatibility, removes preset assumptions, requires a configured stage when creating a class, and scopes level access to authenticated curriculum staff. A later schema migration will formalize progression order and historical placement only after the complete live schema and foreign keys are captured. No school or learner data is to be dropped as part of this rebuild.

## Role-by-role experience

### Staff and school admin

- One email login with role-aware destination, clear password recovery, secure invitation setup and visible inactive-account guidance.
- Role-specific home pages: admin operations, teacher's assigned work, academic review, registrar admissions, and bursary reconciliation.
- Consistent navigation, search, breadcrumbs, active term context, mobile tables, bulk actions with preview, and confirmation for destructive actions.
- Staff onboarding checklist: school profile, sessions, pathways/stages, classes, subjects, staff assignments and parent communication.
- Audit-sensitive changes (roles, payments, results, promotion, school configuration) are server validated and recorded.

### Students

- Admission number and PIN flow with clear school selection, accessible PIN input, rate limits and a session restricted to the current browser tab.
- Home screen prioritizes current term, attendance, results, timetable, fees and announcements; it shows a useful empty state when a module is not configured.
- Shared-device logout clears session and private offline/cache data; expired sessions return to student login.

### Parents and guardians

- Account linkage uses explicit parent-student relationships, not email matching alone.
- One home view for all linked children, with child switcher and current class/term visible.
- Results, attendance, balances, receipts, announcements and support requests show last-updated state and next steps.
- Guardian details and student records are not available through public table reads.

### Platform owner

- Tenant lifecycle, school status, subscriptions, invite recovery, audit history and operational health have explicit states and safe actions.
- School setup is idempotent and incomplete provisioning can be resumed without duplicate schools or accounts.

## Delivery waves

### Wave 1 — Safety and academic foundation (in progress)

- Harden confirmed RLS leaks and browser write paths.
- Retire hardcoded levels, make school-defined stages the source of truth, remove global anonymous level reads.
- Keep student sessions out of persistent local storage.
- Finish schema capture, then add database constraints and backfill validation without deleting current records.

### Wave 2 — Identity and role portals

- Map each page to a role/action matrix and verify every route guard.
- Replace email-only parent-child matching with explicit relationship records.
- Unify login recovery, invite acceptance, password-change and inactive-account flows.
- Build role-based dashboards around daily tasks and active-term work.

### Wave 3 — School workflows

- Make admission review, class placement, promotion, attendance, result submission/approval/publication, and payment reconciliation auditable and recoverable.
- Add import preview, validation report, duplicate handling and rollback for students, staff, classes and balances.
- Establish consistent empty/loading/error/success states and Hausa/English copy.

### Wave 4 — Quality and return-to-school readiness

- Review mobile/tablet layouts, accessibility, print output and low-bandwidth performance for each role.
- Validate each role's tasks with school staff using a staging environment and representative seeded data.
- Confirm database backup/restore, support contacts, monitoring, and a staged rollout/rollback plan before reactivating schools.

### Wave 5 — Production reliability and controlled rollout

- Separate API liveness from readiness; deployments are ready only when the configured Supabase database responds.
- Add request correlation IDs and structured operational logs that exclude request bodies, credentials, query strings, and student/guardian data.
- Return safe, consistent errors with a request ID so support can trace failures without exposing server details.
- Document release checks, rollback steps, and the production signals to monitor during a staged school reactivation.
- Keep school reactivation gated on the database/RLS, backup-restore, cross-role, and school-review checks above.

## Completion gates before schools return

- Current live schema, policies, grants, functions and storage rules are represented in versioned migrations.
- No anonymous policy provides broad access to student, guardian, result, payment or school-operational records.
- Cross-school and cross-role permissions are verified for staff, students and guardians.
- A school can configure a non-standard progression without code changes or preset assumptions.
- Admissions, class placement, attendance, result publication and fee recording have clear success/failure recovery.
- Each portal works on a phone and shared computer, including sign-out and expired-session behavior.
- School representatives review the updated flows in staging before production activation.

## Current implementation notes

- Migration `0003_harden_live_rls.sql` now drops both exported global anonymous `levels` policies and narrows level writes to authenticated school admins, matching the current Academic Structure page guard.
- The public admission form no longer queries `levels`; programme selection remains public after card validation, and the registrar assigns a stage during review.
- Academic Structure no longer offers fixed level presets. It supports custom ordered stage entry and class creation tied to a configured stage.
- Parent portal home and the admin parent directory now use explicit `parent_students` records instead of guessing links from shared email/phone values. A school-admin API validates tenant ownership before creating links; the directory includes reviewable email/phone suggestions and link management.
- The migration scopes parent reads of student, attendance, enrolment, payment and result rows to learners explicitly linked to their account; staff access remains school-scoped.
- The migration is not applied to Supabase. It depends on the policy names confirmed in the supplied live export and must be reviewed against the current project before execution.
- Wave 5 adds API readiness checks, per-request correlation IDs, minimal structured request logs, and safe centralized error responses. Railway's configured health check now targets `/ready`.
