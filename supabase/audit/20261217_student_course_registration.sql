-- Student subject display and semester course registration.
-- Run in Supabase SQL Editor after confirming the current schema is up to date.
-- Course offerings are the class_subjects assigned to the student's active
-- class and term. Students authenticate through student_portal_sessions, so
-- all writes and reads go through token-checked SECURITY DEFINER RPCs.

begin;

alter table public.subjects
  add column if not exists credit_unit numeric not null default 1;
alter table public.grading_scales
  add column if not exists grade_point numeric not null default 0;

create table if not exists public.student_course_registrations (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  term_id uuid not null references public.terms(id) on delete cascade,
  subject_id uuid not null references public.subjects(id) on delete restrict,
  registration_kind text not null default 'regular'
    check (registration_kind in ('regular','carry')),
  status text not null default 'registered'
    check (status in ('registered','dropped')),
  source_term_id uuid references public.terms(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  dropped_at timestamptz,
  constraint student_course_registrations_one_course_per_term
    unique (school_id, student_id, term_id, subject_id),
  constraint student_course_registrations_carry_source_check
    check ((registration_kind = 'carry' and source_term_id is not null)
        or (registration_kind = 'regular'))
);

create index if not exists student_course_registrations_student_term_idx
  on public.student_course_registrations (school_id, student_id, term_id, status);

alter table public.student_course_registrations enable row level security;
revoke all on public.student_course_registrations from public, anon, authenticated;

create or replace function public.get_student_course_registration(p_portal_token uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_student public.students%rowtype;
  v_school_id uuid;
  v_term_id uuid;
  v_term_name text;
  v_academic_year text;
  v_class_id uuid;
  v_class_name text;
  v_program_id uuid;
  v_program_name text;
  v_school_type text;
  v_pass_mark numeric;
  v_available jsonb;
  v_registered jsonb;
  v_carry_candidates jsonb;
begin
  if p_portal_token is null then
    return jsonb_build_object('ok',false,'error','Student session is required. Sign in again.');
  end if;

  select s.* into v_student
  from public.student_portal_sessions ps
  join public.students s on s.id=ps.student_id and s.school_id=ps.school_id
  where ps.token=p_portal_token and ps.expires_at>now()
    and coalesce(s.is_active,true) and coalesce(s.can_login,true)
  limit 1;
  if not found then
    return jsonb_build_object('ok',false,'error','Student session expired. Sign in again.');
  end if;
  v_school_id := v_student.school_id;

  select lower(replace(replace(coalesce(to_jsonb(s)->>'school_type',''),' ','_'),'-','_'))
    into v_school_type from public.schools s where s.id=v_school_id and s.is_active=true;
  if v_school_type is null or v_school_type not in (
    'tertiary','tertiary_institute','university','polytechnic','college',
    'vocational','vocational_training','technical','technical_college',
    'computer_training','computer_training_centre','computer_institute'
  ) then
    return jsonb_build_object('ok',false,'error','Semester course registration is for tertiary, vocational, and computer-training schools.');
  end if;

  select t.id,t.name,t.academic_year into v_term_id,v_term_name,v_academic_year
  from public.terms t
  where t.school_id=v_school_id and t.is_current=true
  order by t.created_at desc
  limit 1;
  if v_term_id is null then
    return jsonb_build_object('ok',false,'error','Your school has not opened the current semester yet.');
  end if;

  select e.class_id into v_class_id
  from public.enrollments e
  where e.school_id=v_school_id and e.student_id=v_student.id and e.term_id=v_term_id
  limit 1;
  if v_class_id is null then
    v_class_id := nullif(to_jsonb(v_student)->>'class_id','')::uuid;
  end if;
  if v_class_id is not null then
    select c.name,c.program_id,p.name into v_class_name,v_program_id,v_program_name
    from public.classes c
    left join public.programs p on p.id=c.program_id and p.school_id=v_school_id
    where c.id=v_class_id and c.school_id=v_school_id;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id',offered.subject_id,'name',offered.name,'code',offered.code,
      'credit_unit',offered.credit_unit
    ) order by offered.name),'[]'::jsonb)
    into v_available
  from (
    select distinct s.id as subject_id,s.name,s.code,coalesce(s.credit_unit,1) as credit_unit
    from public.class_subjects cs
    join public.subjects s on s.id=cs.subject_id and s.school_id=v_school_id
    where cs.school_id=v_school_id and cs.class_id=v_class_id and cs.term_id=v_term_id
  ) offered;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id',r.subject_id,'name',s.name,'code',s.code,
      'credit_unit',coalesce(s.credit_unit,1),'kind',r.registration_kind,
      'status',r.status,'source_term_id',r.source_term_id,'source_term_name',st.name
    ) order by s.name),'[]'::jsonb)
    into v_registered
  from public.student_course_registrations r
  join public.subjects s on s.id=r.subject_id
  left join public.terms st on st.id=r.source_term_id
  where r.school_id=v_school_id and r.student_id=v_student.id and r.term_id=v_term_id;

  select coalesce(
    min(gs.min_score) filter (where coalesce(gs.grade_point,0)>0),
    min(gs.min_score) filter (where upper(coalesce(gs.grade,'')) not in ('F','FAIL','NOT YET','NYT')
      and upper(coalesce(gs.grade,'')) not like 'NOT YET%'
      and upper(coalesce(gs.grade,'')) not like '%FAIL%'),
    40
  ) into v_pass_mark
  from public.grading_scales gs where gs.school_id=v_school_id;

  with attempts as (
    select r.subject_id,r.term_id,max(t.created_at) as attempted_at,
      sum((r.score/nullif(coalesce(ex.max_score,100),0))*100*coalesce(ex.weight,1))
        / nullif(sum(coalesce(ex.weight,1)),0) as final_score
    from public.results r
    join public.terms t on t.id=r.term_id and t.school_id=v_school_id
    left join public.exams ex on ex.id=r.exam_id
    where r.school_id=v_school_id and r.student_id=v_student.id and r.term_id<>v_term_id
    group by r.subject_id,r.term_id
  ), latest_attempt as (
    select distinct on (subject_id) subject_id,term_id,attempted_at,final_score
    from attempts order by subject_id,attempted_at desc
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id',la.subject_id,'name',s.name,'code',s.code,
      'credit_unit',coalesce(s.credit_unit,1),'source_term_id',la.term_id,
      'source_term_name',t.name,'previous_score',round(la.final_score,1)
    ) order by s.name),'[]'::jsonb)
    into v_carry_candidates
  from latest_attempt la
  join public.subjects s on s.id=la.subject_id and s.school_id=v_school_id
  join public.terms t on t.id=la.term_id
  where la.final_score is not null and la.final_score<v_pass_mark;

  return jsonb_build_object(
    'ok',true,
    'school_type',v_school_type,
    'term',jsonb_build_object('id',v_term_id,'name',v_term_name,'academic_year',v_academic_year),
    'class',case when v_class_id is null then null else jsonb_build_object('id',v_class_id,'name',v_class_name) end,
    'program',case when v_program_id is null then null else jsonb_build_object('id',v_program_id,'name',v_program_name) end,
    'available_courses',v_available,
    'registered_courses',v_registered,
    'carry_candidates',v_carry_candidates,
    'pass_mark',v_pass_mark
  );
exception when others then
  return jsonb_build_object('ok',false,'error',sqlerrm);
end;
$function$;

create or replace function public.save_student_course_registration(
  p_portal_token uuid,
  p_regular_course_ids uuid[] default '{}'::uuid[],
  p_carry_course_ids uuid[] default '{}'::uuid[]
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_state jsonb;
  v_student_id uuid;
  v_school_id uuid;
  v_term_id uuid;
  v_course_id uuid;
  v_source_term_id uuid;
  v_selected uuid[];
begin
  if p_portal_token is null then
    return jsonb_build_object('ok',false,'error','Student session is required. Sign in again.');
  end if;
  select ps.student_id,ps.school_id into v_student_id,v_school_id
  from public.student_portal_sessions ps
  join public.students s on s.id=ps.student_id and s.school_id=ps.school_id
  where ps.token=p_portal_token and ps.expires_at>now()
    and coalesce(s.is_active,true) and coalesce(s.can_login,true)
  limit 1;
  if not found then return jsonb_build_object('ok',false,'error','Student session expired. Sign in again.'); end if;

  p_regular_course_ids := coalesce(p_regular_course_ids,'{}'::uuid[]);
  p_carry_course_ids := coalesce(p_carry_course_ids,'{}'::uuid[]);
  if (select count(*) from unnest(p_regular_course_ids) as u(id)) <> (select count(distinct id) from unnest(p_regular_course_ids) as u(id))
     or (select count(*) from unnest(p_carry_course_ids) as u(id)) <> (select count(distinct id) from unnest(p_carry_course_ids) as u(id))
     or p_regular_course_ids && p_carry_course_ids then
    return jsonb_build_object('ok',false,'error','A course can only appear once on your semester form.');
  end if;

  v_state := public.get_student_course_registration(p_portal_token);
  if coalesce((v_state->>'ok')::boolean,false)=false then return v_state; end if;
  v_term_id := (v_state->'term'->>'id')::uuid;
  v_selected := p_regular_course_ids || p_carry_course_ids;
  if cardinality(v_selected)=0 then
    return jsonb_build_object('ok',false,'error','Select at least one course for this semester.');
  end if;

  if exists (
    select 1 from unnest(p_regular_course_ids) requested(id)
    where not exists (select 1 from jsonb_array_elements(v_state->'available_courses') c where c->>'id'=requested.id::text)
      and not exists (select 1 from jsonb_array_elements(v_state->'registered_courses') c where c->>'id'=requested.id::text and c->>'status'='registered' and c->>'kind'='regular')
  ) then return jsonb_build_object('ok',false,'error','One or more selected courses are not assigned to your current class/section.'); end if;
  if exists (
    select 1 from unnest(p_carry_course_ids) requested(id)
    where not exists (select 1 from jsonb_array_elements(v_state->'carry_candidates') c where c->>'id'=requested.id::text)
      and not exists (select 1 from jsonb_array_elements(v_state->'registered_courses') c where c->>'id'=requested.id::text and c->>'status'='registered' and c->>'kind'='carry')
  ) then return jsonb_build_object('ok',false,'error','A carry-over course must be a previously attempted course that is below the school pass mark.'); end if;

  update public.student_course_registrations r
  set status='dropped',dropped_at=now(),updated_at=now()
  where r.school_id=v_school_id and r.student_id=v_student_id and r.term_id=v_term_id
    and r.status='registered' and not (r.subject_id=any(v_selected));

  foreach v_course_id in array p_regular_course_ids loop
    insert into public.student_course_registrations(school_id,student_id,term_id,subject_id,registration_kind,status,source_term_id)
    values(v_school_id,v_student_id,v_term_id,v_course_id,'regular','registered',null)
    on conflict (school_id,student_id,term_id,subject_id) do update
      set registration_kind='regular',status='registered',source_term_id=null,dropped_at=null,updated_at=now();
  end loop;

  foreach v_course_id in array p_carry_course_ids loop
    select (c->>'source_term_id')::uuid into v_source_term_id
    from jsonb_array_elements(v_state->'carry_candidates') c where c->>'id'=v_course_id::text;
    if v_source_term_id is null then
      select r.source_term_id into v_source_term_id from public.student_course_registrations r
      where r.school_id=v_school_id and r.student_id=v_student_id and r.term_id=v_term_id
        and r.subject_id=v_course_id and r.status='registered' and r.registration_kind='carry';
    end if;
    if v_source_term_id is null then
      return jsonb_build_object('ok',false,'error','The carry-over course must have a verified previous attempt.');
    end if;
    insert into public.student_course_registrations(school_id,student_id,term_id,subject_id,registration_kind,status,source_term_id)
    values(v_school_id,v_student_id,v_term_id,v_course_id,'carry','registered',v_source_term_id)
    on conflict (school_id,student_id,term_id,subject_id) do update
      set registration_kind='carry',status='registered',source_term_id=excluded.source_term_id,dropped_at=null,updated_at=now();
  end loop;

  return public.get_student_course_registration(p_portal_token);
exception when others then
  return jsonb_build_object('ok',false,'error',sqlerrm);
end;
$function$;

revoke all on function public.get_student_course_registration(uuid) from public;
grant execute on function public.get_student_course_registration(uuid) to anon,authenticated;
revoke all on function public.save_student_course_registration(uuid,uuid[],uuid[]) from public;
grant execute on function public.save_student_course_registration(uuid,uuid[],uuid[]) to anon,authenticated;

commit;
