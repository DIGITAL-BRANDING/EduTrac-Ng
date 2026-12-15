-- EduTrac NG: consolidated RLS remediation for the live policy export
-- reviewed on 2026-12-15.
--
-- IMPORTANT:
--   * This is a manual, transactional remediation script, not an ordered
--     Supabase CLI migration. The live project has no
--     supabase_migrations.schema_migrations table, so `supabase db push` must
--     not be used until the existing 0001-0003 history is reconciled.
--   * Run against a staging clone first. This script intentionally aborts if
--     any expected table, column, or helper function is missing.
--   * Public admission submission and tracking must use the existing
--     SECURITY DEFINER submission RPCs and the authenticated Node tracking
--     endpoint; direct anonymous table access is removed.
--   * The transaction rolls all changes back if any statement fails.

begin;

do $$
declare
  missing text[];
begin
  select array_agg(required.name)
    into missing
  from (values
    ('public.users'),
    ('public.schools'),
    ('public.levels'),
    ('public.students'),
    ('public.attendance'),
    ('public.class_subjects'),
    ('public.enrollments'),
    ('public.exams'),
    ('public.terms'),
    ('public.daily_activities'),
    ('public.installment_plans'),
    ('public.notifications'),
    ('public.parent_students'),
    ('public.payments'),
    ('public.results'),
    ('public.scratch_cards'),
    ('public.student_applications')
  ) as required(name)
  where to_regclass(required.name) is null;

  if missing is not null then
    raise exception 'RLS remediation preflight failed; missing tables: %', missing;
  end if;

  if to_regprocedure('public.my_school_id()') is null
    or to_regprocedure('public.my_role()') is null
    or to_regprocedure('public.is_admin()') is null
    or to_regprocedure('public.is_admin_or_teacher()') is null
    or to_regprocedure('public.is_admin_or_exam_officer()') is null
    or to_regprocedure('public.is_saas_owner()') is null then
    raise exception 'RLS remediation preflight failed; one or more auth helper functions are missing';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'users' and column_name = 'roles'
  ) then
    raise exception 'RLS remediation preflight failed; public.users.roles is missing';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'users'
      and column_name in ('role', 'full_name', 'phone', 'photo_url', 'school_id', 'is_active')
    group by table_schema, table_name
    having count(distinct column_name) = 6
  ) then
    raise exception 'RLS remediation preflight failed; required public.users columns are missing';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'parent_students'
      and column_name in ('parent_id', 'student_id', 'school_id')
    group by table_schema, table_name
    having count(distinct column_name) = 3
  ) then
    raise exception 'RLS remediation preflight failed; parent_students link columns are missing';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'results'
      and column_name in ('school_id', 'student_id', 'class_id', 'subject_id', 'term_id')
    group by table_schema, table_name
    having count(distinct column_name) = 5
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'class_subjects'
      and column_name in ('school_id', 'teacher_id', 'class_id', 'subject_id')
    group by table_schema, table_name
    having count(distinct column_name) = 4
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'terms' and column_name = 'results_locked'
  ) then
    raise exception 'RLS remediation preflight failed; required result assignment columns are missing';
  end if;
end
$$;

-- Remove anonymous-wide policies. Other, explicitly tenant-scoped policies
-- remain in place unless replaced below.
drop policy if exists class_subjects_select on public.class_subjects;
drop policy if exists enrollments_select on public.enrollments;
drop policy if exists exams_select on public.exams;
drop policy if exists results_select on public.results;
drop policy if exists scratch_cards_select on public.scratch_cards;
drop policy if exists scratch_cards_update on public.scratch_cards;
drop policy if exists "Public read levels" on public.levels;
drop policy if exists anon_read_levels on public.levels;
drop policy if exists "Authenticated users can read notifications" on public.notifications;
drop policy if exists "admin can manage schools" on public.schools;

-- Do not allow anonymous REST table access to applications. Public submission
-- remains through submit_student_application()/stamp_application_details();
-- public status lookup uses POST /api/track-application with guardian phone.
drop policy if exists anon_insert_application on public.student_applications;
drop policy if exists student_applications_anon_insert on public.student_applications;
drop policy if exists student_applications_anon_by_ref on public.student_applications;
revoke all on table public.student_applications from public, anon;
drop function if exists public.open_application_tracking(text);

-- Public level metadata is no longer needed by the admission form. Limit
-- academic structure management to the authenticated school admin.
drop policy if exists "School members can manage levels" on public.levels;
create policy "School members can manage levels" on public.levels
  for all to authenticated
  using (my_role() = 'admin' and school_id = my_school_id())
  with check (my_role() = 'admin' and school_id = my_school_id());

-- Keep recipient notifications visible to recipients, with same-school
-- visibility for platform/school administrators only.
drop policy if exists notifications_admin_read on public.notifications;
create policy notifications_admin_read on public.notifications
  for select to authenticated
  using (is_admin() and school_id = my_school_id());

-- The platform owner cross-tenant policy remains the only cross-tenant school
-- write path. School admins use the existing same-school UPDATE policy.

-- Tighten ALL-policy WITH CHECK expressions. INSERT/updated rows must satisfy
-- the same role and school conditions as rows selected for UPDATE/DELETE.
drop policy if exists attendance_write on public.attendance;
create policy attendance_write on public.attendance
  for all to authenticated
  using (
    my_role() = any (array['admin','teacher','exam_officer','vp_academic']::text[])
    and school_id = my_school_id()
  )
  with check (
    my_role() = any (array['admin','teacher','exam_officer','vp_academic']::text[])
    and school_id = my_school_id()
  );

drop policy if exists cs_write on public.class_subjects;
create policy cs_write on public.class_subjects
  for all to authenticated
  using (is_admin_or_exam_officer() and school_id = my_school_id())
  with check (is_admin_or_exam_officer() and school_id = my_school_id());

drop policy if exists dact_w on public.daily_activities;
create policy dact_w on public.daily_activities
  for all to authenticated
  using (
    my_role() = any (array['admin','teacher','vp_academic','exam_officer']::text[])
    and school_id = my_school_id()
  )
  with check (
    my_role() = any (array['admin','teacher','vp_academic','exam_officer']::text[])
    and school_id = my_school_id()
  );

drop policy if exists enrollments_write on public.enrollments;
create policy enrollments_write on public.enrollments
  for all to authenticated
  using (is_admin() and school_id = my_school_id())
  with check (is_admin() and school_id = my_school_id());

drop policy if exists exams_write on public.exams;
create policy exams_write on public.exams
  for all to authenticated
  using (is_admin_or_exam_officer() and school_id = my_school_id())
  with check (is_admin_or_exam_officer() and school_id = my_school_id());

drop policy if exists inst_write on public.installment_plans;
create policy inst_write on public.installment_plans
  for all to authenticated
  using (my_role() = 'admin' and school_id = my_school_id())
  with check (my_role() = 'admin' and school_id = my_school_id());

drop policy if exists parent_students_write on public.parent_students;
drop policy if exists ps_write on public.parent_students;
create policy parent_students_write on public.parent_students
  for all to authenticated
  using (is_admin() and school_id = my_school_id())
  with check (is_admin() and school_id = my_school_id());

drop policy if exists payments_write on public.payments;
create policy payments_write on public.payments
  for all to authenticated
  using (is_admin() and school_id = my_school_id())
  with check (is_admin() and school_id = my_school_id());

drop policy if exists students_write on public.students;
create policy students_write on public.students
  for all to authenticated
  using (is_admin_or_teacher() and school_id = my_school_id())
  with check (is_admin_or_teacher() and school_id = my_school_id());

-- Teachers may insert only for assigned class/subject and unlocked term.
-- The former public results_insert policy let every teacher bypass that rule.
drop policy if exists results_insert on public.results;
create policy results_insert on public.results
  for insert to authenticated
  with check (
    my_role() = any (array['admin','exam_officer','vp_academic']::text[])
    and school_id = my_school_id()
  );

drop policy if exists results_write on public.results;
create policy results_write on public.results
  for all to authenticated
  using (
    my_role() = any (array['admin','exam_officer','vp_academic']::text[])
    and school_id = my_school_id()
  )
  with check (
    my_role() = any (array['admin','exam_officer','vp_academic']::text[])
    and school_id = my_school_id()
  );

drop policy if exists results_update on public.results;
drop policy if exists results_teacher_update on public.results;
create policy results_teacher_update on public.results
  for update to authenticated
  using (
    my_role() = 'teacher'
    and school_id = my_school_id()
    and exists (
      select 1 from public.class_subjects cs
      where cs.teacher_id = auth.uid()
        and cs.school_id = results.school_id
        and cs.class_id = results.class_id
        and cs.subject_id = results.subject_id
    )
    and exists (
      select 1 from public.terms t
      where t.id = results.term_id and t.results_locked = false
    )
  )
  with check (
    my_role() = 'teacher'
    and school_id = my_school_id()
    and exists (
      select 1 from public.class_subjects cs
      where cs.teacher_id = auth.uid()
        and cs.school_id = results.school_id
        and cs.class_id = results.class_id
        and cs.subject_id = results.subject_id
    )
    and exists (
      select 1 from public.terms t
      where t.id = results.term_id and t.results_locked = false
    )
  );

-- School admins cannot assign the platform-owner role, including through the
-- role-sync trigger. SaaS owner keeps its separate platform policy.
drop policy if exists users_admin_write on public.users;
create policy users_admin_write on public.users
  for all to authenticated
  using (is_admin() and school_id = my_school_id())
  with check (
    is_admin()
    and school_id = my_school_id()
    and coalesce(role, '') <> 'saas_owner'
    and not ('saas_owner' = any(coalesce(roles, '{}'::text[])))
  );

-- Stop authenticated users from changing their own role, tenant, active state,
-- or security flags through the profile update policy. Keep basic profile edit.
revoke update on table public.users from public, anon, authenticated;
do $$
declare
  column_name text;
begin
  for column_name in
    select attname
    from pg_attribute
    where attrelid = 'public.users'::regclass
      and attnum > 0
      and not attisdropped
  loop
    execute format(
      'revoke update (%I) on table public.users from public, anon, authenticated',
      column_name
    );
  end loop;
end
$$;
grant update (full_name, phone, photo_url) on table public.users to authenticated;
revoke delete on table public.users from public, anon, authenticated;

-- Parent links are tenant-scoped and parents see only their own link rows.
drop policy if exists parent_students_read on public.parent_students;
drop policy if exists ps_read on public.parent_students;
create policy parent_students_read on public.parent_students
  for select to authenticated
  using (
    school_id = my_school_id()
    and (my_role() <> 'parent' or parent_id = auth.uid())
  );

-- Scope parent reads to explicitly linked learners; school staff retain their
-- existing same-school access.
drop policy if exists students_read on public.students;
create policy students_read on public.students
  for select to authenticated
  using (
    school_id = my_school_id()
    and (
      my_role() <> 'parent'
      or exists (
        select 1 from public.parent_students ps
        where ps.parent_id = auth.uid()
          and ps.student_id = students.id
          and ps.school_id = my_school_id()
      )
    )
  );

drop policy if exists attendance_read on public.attendance;
create policy attendance_read on public.attendance
  for select to authenticated
  using (
    school_id = my_school_id()
    and (
      my_role() <> 'parent'
      or exists (
        select 1 from public.parent_students ps
        where ps.parent_id = auth.uid()
          and ps.student_id = attendance.student_id
          and ps.school_id = my_school_id()
      )
    )
  );

drop policy if exists enrollments_read on public.enrollments;
create policy enrollments_read on public.enrollments
  for select to authenticated
  using (
    school_id = my_school_id()
    and (
      my_role() <> 'parent'
      or exists (
        select 1 from public.parent_students ps
        where ps.parent_id = auth.uid()
          and ps.student_id = enrollments.student_id
          and ps.school_id = my_school_id()
      )
    )
  );

drop policy if exists payments_read on public.payments;
create policy payments_read on public.payments
  for select to authenticated
  using (
    school_id = my_school_id()
    and (
      my_role() <> 'parent'
      or exists (
        select 1 from public.parent_students ps
        where ps.parent_id = auth.uid()
          and ps.student_id = payments.student_id
          and ps.school_id = my_school_id()
      )
    )
  );

drop policy if exists results_authenticated_read on public.results;
drop policy if exists results_read on public.results;
create policy results_authenticated_read on public.results
  for select to authenticated
  using (
    school_id = my_school_id()
    and (
      my_role() <> 'parent'
      or exists (
        select 1 from public.parent_students ps
        where ps.parent_id = auth.uid()
          and ps.student_id = results.student_id
          and ps.school_id = my_school_id()
      )
    )
  );

-- Remove the broad registrar read policy (which admitted any non-empty role).
drop policy if exists registrar_read on public.student_applications;

commit;
