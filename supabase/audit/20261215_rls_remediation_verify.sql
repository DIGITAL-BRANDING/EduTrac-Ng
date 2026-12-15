-- Run after applying 20261215_rls_remediation.sql to a staging clone.
-- Expected: unsafe_policy_count = 0; student_applications anon table grants
-- are false; only safe profile columns are updatable by authenticated users.

select count(*) as unsafe_policy_count
from pg_policies
where schemaname = 'public'
  and (
    (tablename = 'levels' and roles @> array['anon']::name[] and cmd = 'SELECT' and qual = 'true')
    or (tablename = 'notifications' and policyname = 'Authenticated users can read notifications')
    or (tablename = 'schools' and policyname = 'admin can manage schools')
    or (tablename = 'class_subjects' and policyname = 'class_subjects_select')
    or (tablename = 'enrollments' and policyname = 'enrollments_select')
    or (tablename = 'exams' and policyname = 'exams_select')
    or (tablename = 'results' and policyname in ('results_select', 'results_update', 'results_insert'))
    or (tablename = 'scratch_cards' and policyname in ('scratch_cards_select', 'scratch_cards_update'))
    or (tablename = 'student_applications' and policyname in (
      'anon_insert_application',
      'student_applications_anon_insert',
      'student_applications_anon_by_ref',
      'registrar_read'
    ))
  );

select
  has_table_privilege('anon', 'public.student_applications', 'SELECT') as anon_can_select_applications,
  has_table_privilege('anon', 'public.student_applications', 'INSERT') as anon_can_insert_applications,
  has_table_privilege('anon', 'public.student_applications', 'UPDATE') as anon_can_update_applications,
  has_table_privilege('authenticated', 'public.users', 'UPDATE') as authenticated_has_table_update_users,
  has_column_privilege('authenticated', 'public.users', 'full_name', 'UPDATE') as can_update_full_name,
  has_column_privilege('authenticated', 'public.users', 'phone', 'UPDATE') as can_update_phone,
  has_column_privilege('authenticated', 'public.users', 'photo_url', 'UPDATE') as can_update_photo_url,
  has_column_privilege('authenticated', 'public.users', 'role', 'UPDATE') as can_update_role,
  has_column_privilege('authenticated', 'public.users', 'roles', 'UPDATE') as can_update_roles,
  has_column_privilege('authenticated', 'public.users', 'school_id', 'UPDATE') as can_update_school_id,
  has_column_privilege('authenticated', 'public.users', 'is_active', 'UPDATE') as can_update_active_status;

select
  tablename,
  policyname,
  roles,
  cmd,
  qual,
  with_check
from pg_policies
where schemaname = 'public'
  and tablename in (
    'students', 'attendance', 'enrollments', 'payments', 'results',
    'parent_students', 'users', 'schools', 'notifications'
  )
order by tablename, policyname;
