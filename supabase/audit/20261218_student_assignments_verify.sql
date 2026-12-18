-- Run after 20261218_student_assignments_and_submissions.sql.
select to_regclass('public.student_activity_submissions') as submissions_table,
       exists(select 1 from pg_proc where pronamespace='public'::regnamespace and proname='get_student_assignments') as student_tasks_rpc,
       exists(select 1 from pg_proc where pronamespace='public'::regnamespace and proname='submit_student_assignment') as student_submission_rpc,
       coalesce((select relrowsecurity from pg_class where oid='public.student_activity_submissions'::regclass),false) as submissions_rls_enabled;

select grantee, privilege_type
from information_schema.role_table_grants
where table_schema='public' and table_name='student_activity_submissions'
  and grantee in ('anon','authenticated','PUBLIC')
order by grantee,privilege_type;
