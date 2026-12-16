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
- Attendance has a composite upsert key and is a suitable first offline write pilot. Both the admin and staff attendance screens now cache their roster/day data in IndexedDB and queue attendance changes for scoped, idempotent sync.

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
- Cache all role-specific page shells/assets; add an offline route and clear connection/sync state that works on low-end Android and Windows browsers.
- Define recovery behavior for storage eviction, clock changes, a different user on the same device, and a device reported lost.

### Wave 3 — Core school workflows

1. Teacher/admin attendance: complete the pilot in both screens; duplicate, date, term and teacher-assignment checks.
2. Score entry: cache class/student/exam setup, queue score upserts, respect locked terms and subject assignments on the server at sync.
3. Lesson notes and timetable: draft offline, then sync with revision conflict indicators.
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
