-- School-branded public sites: unique path slugs and SaaS-selected layouts.
begin;

alter table public.schools
  add column if not exists public_slug text,
  add column if not exists landing_template text not null default 'modern';

-- Remove any earlier slug normalizer before backfilling, so readable hyphens
-- are preserved if an earlier draft of this migration was tried.
drop trigger if exists trg_set_school_public_slug on public.schools;
drop trigger if exists trg_guard_school_public_site_admin_fields on public.schools;

create or replace function public.make_school_public_slug(p_name text)
returns text
language plpgsql
immutable
set search_path = pg_catalog
as $function$
declare v_slug text;
begin
  -- “AL-HUJJA INTERNATIONAL SCHOOL” naturally becomes “al-hujja”.
  v_slug := btrim(lower(regexp_replace(coalesce(p_name, ''), '[^a-zA-Z0-9]+', '-', 'g')), '-');
  v_slug := regexp_replace(v_slug,
    '(-international-school|-secondary-school|-primary-school|-nursery-school|-schools?|-academy|-college|-institute|-university|-educational-centre|-educational-center)$',
    '', 'i');
  v_slug := rtrim(left(v_slug, 48), '-');
  if v_slug = '' then v_slug := 'school'; end if;
  return v_slug;
end;
$function$;

do $backfill$
declare r record; v_base text; v_slug text; v_suffix integer;
begin
  for r in select id, name from public.schools
    where public_slug is null or btrim(public_slug) = ''
    order by created_at nulls first, id
  loop
    v_base := public.make_school_public_slug(r.name);
    if v_base in ('www','api','app','admin','login','portal','saas','support','mail','ftp','edutrac') then
      v_base := v_base || '-school';
    end if;
    v_slug := v_base;
    v_suffix := 1;
    while exists (select 1 from public.schools s where s.public_slug = v_slug and s.id <> r.id) loop
      v_suffix := v_suffix + 1;
      v_slug := rtrim(left(v_base, 47 - length(v_suffix::text)), '-') || '-' || v_suffix::text;
    end loop;
    update public.schools set public_slug = v_slug where id = r.id;
  end loop;
end;
$backfill$;

alter table public.schools alter column public_slug set not null;
create unique index if not exists schools_public_slug_uidx on public.schools(public_slug);

do $constraints$
begin
  alter table public.schools drop constraint if exists schools_public_slug_format_check;
  alter table public.schools add constraint schools_public_slug_format_check
    check (public_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(public_slug) <= 48
      and public_slug not in ('www','api','app','admin','login','portal','saas','support','mail','ftp','edutrac'));
  if not exists (select 1 from pg_constraint where conrelid='public.schools'::regclass and conname='schools_landing_template_check') then
    alter table public.schools add constraint schools_landing_template_check
      check (landing_template in ('modern','classic','vibrant'));
  end if;
end;
$constraints$;

create or replace function public.set_school_public_slug()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $function$
declare v_base text; v_slug text; v_suffix integer := 1;
begin
  if new.public_slug is not null and btrim(new.public_slug) <> '' then
    new.public_slug := btrim(lower(regexp_replace(btrim(new.public_slug), '[^a-zA-Z0-9]+', '-', 'g')), '-');
    return new;
  end if;
  v_base := public.make_school_public_slug(new.name);
  if v_base in ('www','api','app','admin','login','portal','saas','support','mail','ftp','edutrac') then
    v_base := v_base || '-school';
  end if;
  v_slug := v_base;
  while exists (select 1 from public.schools s where s.public_slug = v_slug and s.id is distinct from new.id) loop
    v_suffix := v_suffix + 1;
    v_slug := rtrim(left(v_base, 47 - length(v_suffix::text)), '-') || '-' || v_suffix::text;
  end loop;
  new.public_slug := v_slug;
  return new;
end;
$function$;

drop trigger if exists trg_set_school_public_slug on public.schools;
create trigger trg_set_school_public_slug
before insert or update of public_slug on public.schools
for each row execute function public.set_school_public_slug();

create or replace function public.guard_school_public_site_admin_fields()
returns trigger
language plpgsql
set search_path = pg_catalog, public, auth
as $function$
begin
  if auth.uid() is not null
     and (new.public_slug is distinct from old.public_slug
       or new.landing_template is distinct from old.landing_template)
     and not public.is_saas_owner() then
    raise exception 'Only the EduTrac platform owner can change a school website address or layout.'
      using errcode = '42501';
  end if;
  return new;
end;
$function$;

drop trigger if exists trg_guard_school_public_site_admin_fields on public.schools;
create trigger trg_guard_school_public_site_admin_fields
before update of public_slug, landing_template on public.schools
for each row execute function public.guard_school_public_site_admin_fields();

create or replace function public.get_public_admission_config(p_school_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare v_school public.schools%rowtype;
begin
  select s.* into v_school from public.schools s where s.id=p_school_id and s.is_active=true limit 1;
  if not found then return jsonb_build_object('ok',false,'error','School not found or inactive.'); end if;
  return jsonb_build_object('ok',true,'school',jsonb_build_object(
    'id',v_school.id,'name',v_school.name,'address',v_school.address,'lga',v_school.lga,
    'state',v_school.state,'phone',v_school.phone,'email',v_school.email,
    'logo_url',v_school.logo_url,'school_type',v_school.school_type,
    'public_slug',v_school.public_slug,'landing_template',v_school.landing_template,
    'admission_method',coalesce(v_school.settings->>'admission_method','scratch_card'),
    'results_method',coalesce(v_school.settings->>'results_method','scratch_card'),
    'landing_page',coalesce(v_school.settings->'landing_page','{}'::jsonb)));
end;
$function$;

create or replace function public.get_public_school_config_by_slug(p_slug text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare v_school_id uuid;
begin
  if p_slug is null or lower(p_slug) !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or length(p_slug) > 48 then
    return jsonb_build_object('ok',false,'error','School website not found.');
  end if;
  select s.id into v_school_id from public.schools s
  where s.public_slug=lower(p_slug) and s.is_active=true limit 1;
  if not found then return jsonb_build_object('ok',false,'error','School website not found or inactive.'); end if;
  return public.get_public_admission_config(v_school_id);
end;
$function$;

revoke all on function public.get_public_admission_config(uuid) from public;
grant execute on function public.get_public_admission_config(uuid) to anon, authenticated;
revoke all on function public.get_public_school_config_by_slug(text) from public;
grant execute on function public.get_public_school_config_by_slug(text) to anon, authenticated;

-- Allow a school administrator to replace only that school's landing-page
-- photo in the existing public school-assets bucket. Existing logo policies
-- and uploads remain separate.
drop policy if exists school_admin_upload_landing_photo on storage.objects;
create policy school_admin_upload_landing_photo
on storage.objects for insert to authenticated
with check (
  bucket_id='school-assets'
  and exists (
    select 1 from public.users u
    where u.id=auth.uid()
      and u.school_id is not null
      and (u.role='admin' or 'admin'=any(coalesce(u.roles,'{}'::text[])))
      and name ~ ('^logos/school-' || u.school_id::text || '-landing[.](jpg|png|webp)$')
  )
);

drop policy if exists school_admin_update_landing_photo on storage.objects;
create policy school_admin_update_landing_photo
on storage.objects for update to authenticated
using (
  bucket_id='school-assets'
  and exists (
    select 1 from public.users u
    where u.id=auth.uid()
      and u.school_id is not null
      and (u.role='admin' or 'admin'=any(coalesce(u.roles,'{}'::text[])))
      and name ~ ('^logos/school-' || u.school_id::text || '-landing[.](jpg|png|webp)$')
  )
)
with check (
  bucket_id='school-assets'
  and exists (
    select 1 from public.users u
    where u.id=auth.uid()
      and u.school_id is not null
      and (u.role='admin' or 'admin'=any(coalesce(u.roles,'{}'::text[])))
      and name ~ ('^logos/school-' || u.school_id::text || '-landing[.](jpg|png|webp)$')
  )
);

commit;
