# EduTrac NG Offline-First Delivery Plan

## Product rule

Offline mode means a user can keep working with data already prepared on that device, save supported work locally, and sync it after reconnecting. It does not mean the browser can contact Supabase, Railway, email/SMS providers, payment processors, or verify a first-time password while disconnected.

An account must first sign in online on a trusted device. Offline re-entry after a deliberate logout needs a separately designed, time-limited device PIN/passkey flow. It must never accept an unverified password or treat a cached role as permanent authorization. External sends, payments, school approvals, account/role changes, scratch-card verification, and other server-authoritative actions remain visibly pending or online-only.

## Current codebase findings

- The PWA can cache the shell and pages visited while online, and has an offline navigation fallback.
- The existing auth guard can use a cached profile while an existing Supabase session remains on the device. The login form itself still needs a safe offline re-entry design.
- `sync-engine.js` exists, but its write path is not consistently used by business pages. Several pages still call Supabase directly. Its generic write whitelist and server conflict assumptions are not sufficient to promise safe offline writes.
- School context and parts of the student portal use `localStorage` caches. These are partial read caches, not a complete tenant-scoped offline data layer.
- Background Sync currently notifies open tabs; it cannot complete sync when no app tab is open.
- Attendance has a composite upsert key and is a suitable first offline write pilot. Admin and staff attendance cache roster/day data in IndexedDB; biometric attendance now caches its own roster/day snapshot and stores the original term/class/date in each pending sync batch.
- Score entry now caches term/exam/assignment/roster/result reads per user and school, and its pending score queue is also scoped per user/school. Biometric attendance's pending queue is scoped the same way. Older global pending-cache keys are deliberately not auto-synced because their original owner cannot be verified safely.
- Staff timetable now caches the active term and the signed-in teacher/admin's timetable in IndexedDB, scoped to that user and school. Offline copies older than 14 days are not shown, and the UI labels cached data with its last-save time.
- Trusted-device unlock is now available for active school admins and teachers after a successful online sign-in. It uses a 10-character minimum passphrase, a PBKDF2/AES-GCM local credential, and a 72-hour expiry. It creates only a tab-local session and allows only the admin timetable editor or staff timetable view; it does not restore a Supabase session. A successful later online sign-in discards the prior local credential so the user can re-enroll against the refreshed server profile.
- The admin timetable editor now supports local add/update/delete drafts. Drafts are scoped to the school and user, retain the server baseline for conflict checks, survive logout, and sync only under a matching online Supabase session. Server changes to a slot or an occupied class/day/period are marked for review rather than overwritten. A read-only SQL audit query was added to confirm the live timetable schema, constraints, and RLS before production sync is enabled.
- IndexedDB snapshots and queued attendance/timetable writes are now encrypted with per-user/school non-exportable AES-GCM keys. Existing plaintext snapshot and queue records are encrypted in place on first read. The key is stored in the same browser profile, so this protects stored bytes at rest but does not protect against DevTools, same-origin script injection, malware, or someone who controls the browser profile; review XSS defenses and evaluate stronger key custody before enabling shared devices or more sensitive workflows.
- Cached staff profile data now has a 72-hour online-verification age and is matched to the active Supabase session. This preserves access during a short outage; it is not yet the trusted-device PIN/passkey login described below.

## Delivery waves

### Wave 1 — Data safety and sync contract

- Keep local data scoped to both school and authenticated user.
- Use IndexedDB for private snapshots and a durable outbox; do not use the service-worker Cache API for API/user records.
- Every outbox action declares its allowed table, validated payload, idempotency/conflict key, actor and school scope.
- Retain pending work after network failure; expose pending, synced, blocked and server-rejected states. Never silently claim success.
- Add conflict handling for server changes and show who wins before adding last-write-wins to any table.
- Keep append-only/financial actions safe: a queued payment is “pending sync”, not a confirmed receipt.

### Wave 2 — Secure offline access and common shell

- Design a trusted-device offline unlock after one successful online sign-in. Use a user-chosen PIN/passkey, device-bound verifier, expiry, explicit device enrollment/revocation and shared-device warnings.
- Local logout must revoke the in-browser Supabase session immediately, hide private screens, clear private snapshots and keep only explicitly protected outbox items needed to prevent data loss.
- Current boundary: trusted-device unlock is local-only and limited to timetable workflows for school admins and teachers. Other roles and routes still require online Supabase authentication. Revocation from the server cannot reach a device that is offline, so local access expires after 72 hours; protect shared devices and remove the device grant when no longer trusted.
- Cache all role-specific page shells/assets; add an offline route and clear connection/sync state that works on low-end Android and Windows browsers.
- Define recovery behavior for storage eviction, clock changes, a different user on the same device, and a device reported lost.

### Wave 3 — Core school workflows

1. Teacher/admin attendance: complete the pilot in both screens; duplicate, date, term and teacher-assignment checks.
2. Score entry: cache class/student/exam setup, queue score upserts, respect locked terms and subject assignments on the server at sync.
3. Lesson notes: draft offline, then sync with revision conflict indicators. Timetable read and admin editing now have scoped offline support; validate the deployed schema/RLS before relying on sync.
4. Student/staff records: allow only carefully scoped drafts; account creation, password reset, role changes and enrollment approval require server confirmation.
5. Bursary: local fee schedules and balances may be read; record payments as pending until server validation, with duplicate-proof receipts.
6. Admissions and scratch cards: drafts may be completed offline, but card validation/consumption and final submission must be online/atomic unless a separately audited reservation protocol is introduced.

### Wave 4 — Read access for families and reporting

- Cache a minimum necessary, role-scoped set of student, parent, result, attendance and fee data with an expiry and “last updated” label.
- Keep student PIN/result-card data and hidden records out of broad device caches.
- Show stale-data timestamps and prohibit sensitive exports or final decisions based on stale data where appropriate.

### Wave 5 — Production readiness

- Add multi-device, multi-school, shared-device, conflict, reconnect, storage-quota and offline-first-login test cases.
- Measure queued/synced/rejected counts and sync latency without logging student PII.
- Provide an admin screen for pending changes, retry, export/recovery and conflict resolution.
- Run security review of local storage, XSS defenses, RLS and every server-side sync write before enabling each workflow for schools.

## Acceptance criteria

- A user can open only pages and records that were prepared for their own school/account on that device.
- Reloading or closing/reopening the app offline does not lose saved drafts/outbox entries.
- Reconnect sync is idempotent; retrying does not create duplicate attendance, scores or payments.
- Every change has an understandable state and timestamp. Validation/authorization failures are shown to the user and remain recoverable.
- Changing users or schools cannot expose cached records or flush one user's changes under another user's session.
- No feature reports a server-side success before the server has acknowledged it.
