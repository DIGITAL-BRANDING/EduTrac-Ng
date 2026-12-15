-- EduTrac NG: harden policies confirmed in the live policy export.
-- Review against the target project's current policies before applying.
-- Deploy the matching Node API and client changes before applying this SQL.
-- The file itself does not change the database until someone runs it.

begin;

-- ALL policies apply USING to UPDATE/DELETE, but INSERT is authorized by
-- WITH CHECK alone. Keep the existing tenant and role boundaries on both.
alter policy academic_years_write on public.academic_years
  with check (is_admin() and school_id = my_school_id());

alter policy attendance_write on public.attendance
  with check (
    my_role() = any (array['admin','teacher','exam_officer','vp_academic']::text[])
    and school_id = my_school_id()
  );

alter policy cs_write on public.class_subjects
  with check (is_admin_or_exam_officer() and school_id = my_school_id());

alter policy classes_write on public.classes
  with check (is_admin() and school_id = my_school_id());

alter policy combo_subjects_write on public.combination_subjects
  with check (is_admin() and school_id = my_school_id());

alter policy dact_w on public.daily_activities
  with check (
    my_role() = any (array['admin','teacher','vp_academic','exam_officer']::text[])
    and school_id = my_school_id()
  );

alter policy dash_write on public.dashboard_settings
  with check (is_admin() and school_id = my_school_id());

alter policy enrollments_write on public.enrollments
  with check (is_admin() and school_id = my_school_id());

alter policy exams_write on public.exams
  with check (is_admin_or_exam_officer() and school_id = my_school_id());

alter policy families_w on public.families
  with check (my_role() = 'admin' and school_id = my_school_id());

alter policy fee_types_write on public.fee_types
  with check (is_admin() and school_id = my_school_id());

alter policy grading_write on public.grading_scales
  with check (is_admin() and school_id = my_school_id());

alter policy inst_write on public.installment_plans
  with check (my_role() = 'admin' and school_id = my_school_id());

alter policy parent_students_write on public.parent_students
  with check (is_admin() and school_id = my_school_id());
alter policy ps_write on public.parent_students
  with check (is_admin() and school_id = my_school_id());
alter policy parent_students_read on public.parent_students
  using (school_id = my_school_id() and (is_admin() or parent_id = auth.uid()));
alter policy ps_read on public.parent_students
  using (school_id = my_school_id() and (is_admin() or parent_id = auth.uid()));

alter policy payments_write on public.payments
  with check (is_admin() and school_id = my_school_id());

alter policy results_write on public.results
  using (
    my_role() = any (array['admin','exam_officer','vp_academic']::text[])
    and school_id = my_school_id()
  )
  with check (
    my_role() = any (array['admin','exam_officer','vp_academic']::text[])
    and school_id = my_school_id()
  );

-- Teacher result entry remains permitted only for assigned class/subject
-- combinations and unlocked terms. The old broad UPDATE policy OR-ed with
-- this teacher rule and bypassed those assignment checks.
drop policy results_update on public.results;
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

alter policy students_write on public.students
  with check (is_admin_or_teacher() and school_id = my_school_id());

-- Parent accounts must only see records for learners explicitly linked to
-- that parent. Existing school-wide staff access is retained.
alter policy students_read on public.students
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

alter policy attendance_read on public.attendance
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

alter policy enrollments_read on public.enrollments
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

alter policy payments_read on public.payments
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

alter policy results_authenticated_read on public.results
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
alter policy results_read on public.results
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

-- A school admin may create school accounts, never a platform owner. The
-- role-sync trigger adds role to roles, so reject the privileged role in
-- either field before the row is accepted.
alter policy users_admin_write on public.users
  with check (
    is_admin()
    and school_id = my_school_id()
    and role <> 'saas_owner'
    and not ('saas_owner' = any(coalesce(roles, '{}'::text[])))
  );

-- Prevent profile role/status privilege changes through the browser.
-- Safe profile fields remain self-editable under users_self_update.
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

-- Remove anonymous SELECT policies whose predicate explicitly grants anon
-- every row. GUC-scoped policies (e.g. results_anon, enrollments_anon,
-- sc_anon) remain in place for verified public workflows.
drop policy class_subjects_select on public.class_subjects;
drop policy enrollments_select on public.enrollments;
drop policy exams_select on public.exams;
drop policy results_select on public.results;
drop policy scratch_cards_select on public.scratch_cards;
drop policy scratch_cards_update on public.scratch_cards;

-- The public application form submits through submit_student_application()
-- and stamps its tracking fields through stamp_application_details().
-- Do not allow arbitrary direct INSERTs into this PII-heavy table.
drop policy anon_insert_application on public.student_applications;
drop policy student_applications_anon_insert on public.student_applications;

-- Keep public application tracking scoped by its reference; never permit a
-- blanket read or write of application rows.

-- Replace the unconditional authenticated notifications read with an
-- admin-only, same-school policy. notif_r continues to serve recipients.
drop policy "Authenticated users can read notifications" on public.notifications;
create policy notifications_admin_read on public.notifications
  for select to authenticated
  using (is_admin() and school_id = my_school_id());

-- School admins manage only their own school via schools_admin_update;
-- SaaS owners retain platform-wide access via schools_saas_all.
drop policy "admin can manage schools" on public.schools;

-- Level metadata still has two public-read policies. The admission form
-- no longer needs a direct anonymous query: applicants choose a programme,
-- while school staff assign the level during admission review. Remove both
-- global anonymous reads and restrict academic-structure writes to roles
-- that manage the school's curriculum.
drop policy "Public read levels" on public.levels;
drop policy anon_read_levels on public.levels;
alter policy "School members can manage levels" on public.levels
  to authenticated
  using (
    my_role() = 'admin'
    and school_id = my_school_id()
  )
  with check (
    my_role() = 'admin'
    and school_id = my_school_id()
  );

-- Public tracking now goes through the rate-limited Node endpoint, which
-- requires both the application reference and guardian phone number.
drop policy student_applications_anon_by_ref on public.student_applications;
revoke all on table public.student_applications from public, anon;
drop function if exists public.open_application_tracking(text);

commit;
