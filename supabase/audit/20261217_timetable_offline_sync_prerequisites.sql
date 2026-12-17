-- Read-only production check before enabling timetable draft sync.
-- Run in the Supabase SQL Editor and review all result sets.

select
  n.nspname as schema_name,
  c.relname as table_name,
  c.relrowsecurity as rls_enabled,
  c.relforcerowsecurity as force_rls
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('timetables', 'timetable')
  and c.relkind in ('r', 'p')
order by c.relname;

select
  table_name,
  column_name,
  data_type,
  is_nullable,
  column_default
from information_schema.columns
where table_schema = 'public'
  and table_name in ('timetables', 'timetable')
order by table_name, ordinal_position;

select
  con_schema.nspname || '.' || con_table.relname as table_name,
  con.conname as constraint_name,
  pg_get_constraintdef(con.oid) as definition
from pg_constraint con
join pg_class con_table on con_table.oid = con.conrelid
join pg_namespace con_schema on con_schema.oid = con_table.relnamespace
where con_schema.nspname = 'public'
  and con_table.relname in ('timetables', 'timetable')
order by table_name, conname;

select
  schemaname,
  tablename,
  policyname,
  permissive,
  roles,
  cmd,
  qual,
  with_check
from pg_policies
where schemaname = 'public'
  and tablename in ('timetables', 'timetable')
order by tablename, policyname;
