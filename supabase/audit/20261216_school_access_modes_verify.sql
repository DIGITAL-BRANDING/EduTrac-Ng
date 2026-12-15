-- Run in Supabase SQL Editor after applying 20261216_school_access_modes_and_scratch_cards.sql.

-- Confirm chosen methods (unset values intentionally retain legacy card mode).
select id, name,
  coalesce(settings->>'admission_method','scratch_card') as admission_method,
  coalesce(settings->>'results_method','scratch_card') as results_method,
  jsonb_typeof(coalesce(settings->'landing_page','{}'::jsonb)) as landing_page_type
from public.schools
order by name;

-- Confirm access-mode RPCs exist and execute safely as browser roles.
select p.proname, pg_get_function_identity_arguments(p.oid) as arguments,
  p.prosecdef as security_definer, p.proconfig as function_settings,
  has_function_privilege('anon',p.oid,'EXECUTE') as anon_execute
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in (
  'get_public_admission_config','submit_online_student_application',
  'get_public_school_terms','get_student_available_terms',
  'student_login_with_portal_session','get_student_result_report',
  'revoke_student_portal_session','verify_scratch_pin','use_scratch_card',
  'submit_student_application'
)
order by p.proname;

-- Session tokens must not be selectable from browser roles.
select relrowsecurity as rls_enabled,
  has_table_privilege('anon','public.student_portal_sessions','SELECT') as anon_can_select,
  has_table_privilege('authenticated','public.student_portal_sessions','SELECT') as authenticated_can_select
from pg_class where oid='public.student_portal_sessions'::regclass;

-- Verify that login-based results have the mode-aware policy.
select policyname, roles, cmd, qual
from pg_policies
where schemaname='public' and tablename='results'
order by policyname;
