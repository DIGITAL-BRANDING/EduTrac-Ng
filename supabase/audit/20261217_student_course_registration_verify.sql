-- Run after 20261217_student_course_registration.sql.
select to_regclass('public.student_course_registrations') as registration_table,
       exists(select 1 from information_schema.columns where table_schema='public' and table_name='subjects' and column_name='credit_unit') as subject_credit_units,
       exists(select 1 from information_schema.columns where table_schema='public' and table_name='grading_scales' and column_name='grade_point') as grading_points,
       exists(select 1 from pg_proc where pronamespace='public'::regnamespace and proname='get_student_course_registration') as student_course_read_rpc,
       exists(select 1 from pg_proc where pronamespace='public'::regnamespace and proname='save_student_course_registration') as student_course_save_rpc,
       coalesce((select relrowsecurity from pg_class where oid='public.student_course_registrations'::regclass),false) as registration_rls_enabled;

select grantee, privilege_type
from information_schema.role_table_grants
where table_schema='public' and table_name='student_course_registrations'
  and grantee in ('anon','authenticated','PUBLIC')
order by grantee,privilege_type;
