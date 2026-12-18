-- Student assignment/test feed and assignment submissions.
-- Students use the existing short-lived student portal token, not Supabase Auth.
-- Run this whole script in Supabase SQL Editor.

begin;

create table if not exists public.student_activity_submissions (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  activity_id uuid not null references public.daily_activities(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  answer text not null default '',
  submission_link text,
  submission_status text not null default 'submitted'
    check (submission_status in ('submitted','late')),
  attempt_count integer not null default 1 check (attempt_count > 0),
  submitted_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint student_activity_submissions_answer_or_link
    check (length(btrim(answer)) > 0 or submission_link is not null),
  constraint student_activity_submissions_one_per_task
    unique (activity_id, student_id)
);

create index if not exists student_activity_submissions_school_student_idx
  on public.student_activity_submissions (school_id, student_id, submitted_at desc);
create index if not exists student_activity_submissions_school_activity_idx
  on public.student_activity_submissions (school_id, activity_id, submitted_at desc);

alter table public.student_activity_submissions enable row level security;
revoke all on public.student_activity_submissions from public, anon, authenticated;
grant select on public.student_activity_submissions to authenticated;

drop policy if exists student_activity_submissions_staff_read on public.student_activity_submissions;
create policy student_activity_submissions_staff_read
on public.student_activity_submissions
for select to authenticated
using (
  school_id = public.my_school_id()
  and exists (
    select 1
    from public.daily_activities a
    where a.id = student_activity_submissions.activity_id
      and a.school_id = student_activity_submissions.school_id
      and (
        public.my_role() = any(array['admin','exam_officer','vp_academic','vp_admin']::text[])
        or (
          public.my_role() = 'teacher'
          and (
            exists (
              select 1 from public.classes c
              where c.id = a.class_id and c.school_id = a.school_id and c.teacher_id = auth.uid()
            )
            or exists (
              select 1 from public.class_subjects cs
              where cs.school_id = a.school_id
                and cs.class_id = a.class_id
                and cs.teacher_id = auth.uid()
                and (a.subject_id is null or cs.subject_id = a.subject_id)
            )
          )
        )
      )
  )
);

create or replace function public.get_student_assignments(p_portal_token uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_student public.students%rowtype;
  v_school_id uuid;
  v_class_id uuid;
  v_term_id uuid;
  v_tasks jsonb;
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

  select t.id into v_term_id
  from public.terms t
  where t.school_id=v_school_id and t.is_current=true
  order by t.created_at desc
  limit 1;

  if v_term_id is not null then
    select e.class_id into v_class_id
    from public.enrollments e
    where e.school_id=v_school_id and e.student_id=v_student.id and e.term_id=v_term_id
    limit 1;
  end if;
  if v_class_id is null then
    v_class_id := nullif(to_jsonb(v_student)->>'class_id','')::uuid;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id',a.id,
      'type',a.activity_type,
      'title',a.title,
      'description',a.description,
      'activity_date',a.activity_date,
      'due_date',a.due_date,
      'subject_name',sub.name,
      'teacher_name',u.full_name,
      'submission',case when sas.id is null then null else jsonb_build_object(
        'id',sas.id,'answer',sas.answer,'submission_link',sas.submission_link,
        'status',sas.submission_status,'attempt_count',sas.attempt_count,
        'submitted_at',sas.submitted_at
      ) end
    ) order by a.due_date asc nulls last,a.activity_date desc,a.created_at desc),'[]'::jsonb)
    into v_tasks
  from public.daily_activities a
  left join public.subjects sub on sub.id=a.subject_id and sub.school_id=v_school_id
  left join public.users u on u.id=a.created_by and u.school_id=v_school_id
  left join public.student_activity_submissions sas
    on sas.activity_id=a.id and sas.student_id=v_student.id and sas.school_id=v_school_id
  where v_class_id is not null
    and v_term_id is not null
    and a.school_id=v_school_id
    and a.class_id=v_class_id
    and a.term_id=v_term_id
    and a.activity_type in ('assignment','homework','quiz');

  return jsonb_build_object('ok',true,'tasks',v_tasks);
exception when others then
  return jsonb_build_object('ok',false,'error','Could not load assignment information.');
end;
$function$;

create or replace function public.submit_student_assignment(
  p_portal_token uuid,
  p_activity_id uuid,
  p_answer text default '',
  p_submission_link text default null
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_student public.students%rowtype;
  v_activity public.daily_activities%rowtype;
  v_answer text;
  v_link text;
  v_status text;
  v_class_id uuid;
  v_submission_id uuid;
begin
  if p_portal_token is null or p_activity_id is null then
    return jsonb_build_object('ok',false,'error','Student session and assignment are required.');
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

  v_answer := left(btrim(coalesce(p_answer,'')),10000);
  v_link := nullif(btrim(coalesce(p_submission_link,'')),'');
  if v_link is not null and (length(v_link)>1000 or v_link !~* '^https://[^[:space:]]+$') then
    return jsonb_build_object('ok',false,'error','Use a valid secure link beginning with https://.');
  end if;
  if v_answer='' and v_link is null then
    return jsonb_build_object('ok',false,'error','Write your answer or add a link to your work before submitting.');
  end if;

  select e.class_id into v_class_id
  from public.enrollments e
  join public.terms t on t.id=e.term_id and t.school_id=e.school_id and t.is_current=true
  where e.school_id=v_student.school_id and e.student_id=v_student.id
  limit 1;
  if v_class_id is null then v_class_id := v_student.class_id; end if;

  select a.* into v_activity
  from public.daily_activities a
  where a.id=p_activity_id
    and a.school_id=v_student.school_id
    and a.class_id=v_class_id
    and a.activity_type in ('assignment','homework')
    and exists(select 1 from public.terms t where t.id=a.term_id and t.school_id=a.school_id and t.is_current=true)
  limit 1;
  if not found then
    return jsonb_build_object('ok',false,'error','This assignment is not available to your current class.');
  end if;

  v_status := case when v_activity.due_date is not null and v_activity.due_date < current_date then 'late' else 'submitted' end;
  insert into public.student_activity_submissions(
    school_id,activity_id,student_id,answer,submission_link,submission_status,attempt_count,submitted_at,updated_at
  ) values (
    v_student.school_id,v_activity.id,v_student.id,v_answer,v_link,v_status,1,now(),now()
  )
  on conflict (activity_id,student_id) do update set
    answer=excluded.answer,
    submission_link=excluded.submission_link,
    submission_status=excluded.submission_status,
    attempt_count=student_activity_submissions.attempt_count+1,
    submitted_at=now(),
    updated_at=now()
  returning id into v_submission_id;

  return jsonb_build_object('ok',true,'submission_id',v_submission_id,'status',v_status);
exception when others then
  return jsonb_build_object('ok',false,'error','Your assignment could not be submitted. Please try again.');
end;
$function$;

revoke all on function public.get_student_assignments(uuid) from public;
grant execute on function public.get_student_assignments(uuid) to anon,authenticated;
revoke all on function public.submit_student_assignment(uuid,uuid,text,text) from public;
grant execute on function public.submit_student_assignment(uuid,uuid,text,text) to anon,authenticated;

commit;
