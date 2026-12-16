-- Run after 20261216_school_public_paths_and_landing_templates.sql.
select id, name, public_slug,
       'https://edutrac.k-tech.com.ng/' || public_slug as public_url,
       landing_template, is_active
from public.schools
order by name;

select
  to_regprocedure('public.get_public_school_config_by_slug(text)') is not null as slug_lookup_rpc_exists,
  to_regprocedure('public.get_public_admission_config(uuid)') is not null as legacy_id_lookup_rpc_exists,
  exists (
    select 1 from pg_indexes
    where schemaname='public' and indexname='schools_public_slug_uidx'
  ) as unique_slug_index_exists;
