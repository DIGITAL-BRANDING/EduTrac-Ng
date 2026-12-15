# Production RLS remediation

`20261215_rls_remediation.sql` is a consolidated, transactional SQL Editor
script built from the live `pg_policies` export supplied on 2026-12-15.
`20261215_rls_remediation_verify.sql` contains post-apply checks.

Do not run this on production yet. The live project has no
`supabase_migrations.schema_migrations` table, and migrations `0001`–`0003`
are not a safe `db push` sequence for that database. First make a staging
clone with the same schema, policies, grants, helper functions, and
representative test users in at least two schools. Apply the remediation to
that clone, run the verification SQL, and exercise the role matrix and public
admission/result-checker flows. Reconcile the remote migration baseline before
adding this file to the ordered `supabase/migrations/` directory or using
`supabase db push`.

The remediation preserves the `submit_student_application()` and
`stamp_application_details()` RPCs used by the public application form. It
removes direct anonymous access to `student_applications` and removes the old
`open_application_tracking()` RPC, because tracking now uses the Node API.

**Scratch-card checker follow-up:** the live RPC definitions were exported and
reviewed on 2026-12-15. The result checker sent `p_school_id = null` to a
function that only matched `school_id = p_school_id`, which explains the
“Scratch card not found” response. It also selected report tables directly as
`anon`, which is incompatible with removal of broad anonymous table policies.

`20261216_school_access_modes_and_scratch_cards.sql` updates the RPCs to support
card-first school discovery, serialize card use with a row lock, enforce one
registration use and three result checks for the same student and term, and
return the report payload through the SECURITY DEFINER RPC. The matching
browser change consumes that payload instead of querying result tables as
`anon`. Review the live schema for the referenced columns and run this script
in Supabase SQL Editor before redeploying the frontend. It does not re-open
anonymous table access. Test on staging first if a matching staging project is
available; this project has no migration history table to safely use `db push`.

The same hotfix now includes school-selectable admission and result routes.
Modes are stored in `schools.settings` as `admission_method` (`scratch_card` or
`online_form`) and `results_method` (`scratch_card` or `account_login`). An
unset mode defaults to `scratch_card` so existing schools keep their previous
behavior. It adds an online admission RPC, a public school profile RPC that
returns only the landing-page fields, short-lived server-validated student
result sessions, and a mode-aware authenticated results policy. Apply the SQL
before deploying the matching client files. The school admin can edit the
public landing content from **Settings → Public Website**; its initial share
URL is `school.html?school_id=<school UUID>`.

`20261216_school_access_modes_verify.sql` checks the selected modes, expected
RPCs, result policy, and private student-session table grants after applying
the hotfix.

Do not share actual scratch-card serials or PINs in screenshots or chat. If a
live card PIN was exposed, invalidate and replace that card. The remaining anon
policies that depend on custom GUCs also need staging verification before
broad school reactivation.
