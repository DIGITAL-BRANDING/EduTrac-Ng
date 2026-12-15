-- Read-only diagnosis for scratch-card validation/consumption after RLS changes.
-- The function definitions contain no credentials; review them before sharing.

select
  p.proname as function_name,
  pg_get_function_identity_arguments(p.oid) as arguments,
  pg_get_function_result(p.oid) as return_type,
  p.prosecdef as security_definer,
  p.proconfig as function_settings,
  pg_get_userbyid(p.proowner) as owner,
  has_function_privilege('anon', p.oid, 'EXECUTE') as anon_can_execute,
  pg_get_functiondef(p.oid) as function_definition
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'verify_scratch_pin',
    'use_scratch_card',
    'verify_scratch_pin_anon',
    'submit_student_application'
  )
order by p.proname, pg_get_function_identity_arguments(p.oid);

-- Confirm what direct table permissions remain for anonymous requests.
select
  has_table_privilege('anon', 'public.scratch_cards', 'SELECT') as anon_can_select_scratch_cards,
  has_table_privilege('anon', 'public.scratch_cards', 'UPDATE') as anon_can_update_scratch_cards,
  has_table_privilege('anon', 'public.results', 'SELECT') as anon_can_select_results;
