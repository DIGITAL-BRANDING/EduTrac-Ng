-- Run in Supabase SQL Editor after reviewing the notes in README.md.
-- Restores the public scratch-card flow through narrowly scoped SECURITY DEFINER RPCs;
-- it does not restore anonymous table SELECT/UPDATE policies.
begin;

-- Online admission applications have no scratch-card PIN by design.
alter table public.student_applications alter column scratch_card_pin drop not null;

-- Optional school lookup supports the card-first public result checker.
-- If a serial/PIN pair is not unique across schools, force school selection.
create or replace function public.verify_scratch_pin(
  p_school_id uuid,
  p_serial_no text,
  p_pin text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_card public.scratch_cards%rowtype;
  v_matches integer;
  v_method text;
begin
  if nullif(trim(p_serial_no), '') is null or nullif(trim(p_pin), '') is null then
    return jsonb_build_object('valid', false, 'error', 'Enter the card serial number and PIN.');
  end if;

  select count(*) into v_matches
  from public.scratch_cards sc
  where (p_school_id is null or sc.school_id = p_school_id)
    and upper(trim(sc.serial_no)) = upper(trim(p_serial_no))
    and sc.pin = trim(p_pin);

  if v_matches = 0 then
    return jsonb_build_object('valid', false, 'error', 'Scratch card not found. Check your Serial Number and PIN.');
  elsif v_matches > 1 and p_school_id is null then
    return jsonb_build_object('valid', false, 'error', 'This card is used by more than one school. Select your school first.');
  end if;

  select sc.* into v_card
  from public.scratch_cards sc
  where (p_school_id is null or sc.school_id = p_school_id)
    and upper(trim(sc.serial_no)) = upper(trim(p_serial_no))
    and sc.pin = trim(p_pin)
  limit 1;

  select coalesce(s.settings->>case when v_card.card_type='result' or coalesce(v_card.max_uses,1)>=3 then 'results_method' else 'admission_method' end,'scratch_card')
    into v_method from public.schools s where s.id=v_card.school_id and s.is_active=true;
  if not found or v_method <> 'scratch_card' then
    return jsonb_build_object('valid',false,'error','This school is using online access for this service.');
  end if;

  if v_card.is_used = true or coalesce(v_card.uses_count, 0) >= (case when v_card.card_type = 'result' or coalesce(v_card.max_uses,1)>=3 then 3 else 1 end) then
    return jsonb_build_object('valid', false, 'error', 'This scratch card has no checks remaining.');
  end if;
  if v_card.expires_at is not null and v_card.expires_at < now() then
    return jsonb_build_object('valid', false, 'error', 'This scratch card has expired.');
  end if;

  return jsonb_build_object(
    'valid', true,
    'card_id', v_card.id,
    'card_type', coalesce(v_card.card_type, case when coalesce(v_card.max_uses,1)>=3 then 'result' else 'registration' end),
    'school_id', v_card.school_id
  );
end;
$function$;

-- Registration is one-use. Lock the card row before creating the application
-- so two simultaneous submissions cannot spend the same card twice.
create or replace function public.submit_student_application(
  p_school_id uuid,
  p_serial_no text,
  p_pin text,
  p_full_name text,
  p_gender text default null,
  p_date_of_birth date default null,
  p_address text default null,
  p_guardian_name text default null,
  p_parent_phone text default null,
  p_parent_email text default null,
  p_medical_notes text default null,
  p_requested_class_id uuid default null,
  p_photo_url text default null
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_card public.scratch_cards%rowtype;
  v_app_id uuid;
  v_method text;
begin
  select coalesce(s.settings->>'admission_method','scratch_card') into v_method
  from public.schools s where s.id=p_school_id and s.is_active=true;
  if not found or v_method <> 'scratch_card' then
    return jsonb_build_object('success',false,'error','This school accepts online applications without scratch cards.');
  end if;

  select sc.* into v_card
  from public.scratch_cards sc
  where sc.school_id = p_school_id
    and upper(trim(sc.serial_no)) = upper(trim(p_serial_no))
    and sc.pin = trim(p_pin)
    and coalesce(sc.card_type, case when coalesce(sc.max_uses,1)>=3 then 'result' else 'registration' end) = 'registration'
  for update;

  if not found then return jsonb_build_object('success', false, 'error', 'Scratch card not found. Check your Serial Number and PIN.'); end if;
  if v_card.is_used = true or coalesce(v_card.uses_count, 0) >= 1 then
    return jsonb_build_object('success', false, 'error', 'This registration scratch card has already been used.');
  end if;
  if v_card.expires_at is not null and v_card.expires_at < now() then
    return jsonb_build_object('success', false, 'error', 'This scratch card has expired.');
  end if;

  insert into public.student_applications (
    school_id, scratch_card_pin, full_name, gender, date_of_birth, address,
    guardian_name, parent_phone, parent_email, medical_notes,
    requested_class_id, photo_url, status
  ) values (
    p_school_id, trim(p_pin), p_full_name, p_gender, p_date_of_birth, p_address,
    p_guardian_name, p_parent_phone, p_parent_email, p_medical_notes,
    p_requested_class_id, p_photo_url, 'pending'
  ) returning id into v_app_id;

  update public.scratch_cards
  set is_used = true, uses_count = coalesce(uses_count, 0) + 1, used_at = now()
  where id = v_card.id;

  return jsonb_build_object('success', true, 'id', v_app_id);
exception when others then
  return jsonb_build_object('success', false, 'error', sqlerrm);
end;
$function$;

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
    'admission_method',coalesce(v_school.settings->>'admission_method','scratch_card'),
    'results_method',coalesce(v_school.settings->>'results_method','scratch_card'),
    'landing_page',coalesce(v_school.settings->'landing_page','{}'::jsonb)));
end;
$function$;

create or replace function public.submit_online_student_application(
  p_school_id uuid,
  p_full_name text,
  p_gender text default null,
  p_date_of_birth date default null,
  p_address text default null,
  p_guardian_name text default null,
  p_parent_phone text default null,
  p_parent_email text default null,
  p_medical_notes text default null,
  p_requested_class_id uuid default null,
  p_photo_url text default null
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare v_app_id uuid;
begin
  if not exists(select 1 from public.schools s where s.id=p_school_id and s.is_active=true
    and coalesce(s.settings->>'admission_method','scratch_card')='online_form') then
    return jsonb_build_object('success',false,'error','This school is not accepting online applications at this time.');
  end if;
  if nullif(trim(p_full_name),'') is null or nullif(trim(p_parent_phone),'') is null then
    return jsonb_build_object('success',false,'error','Student name and guardian phone number are required.');
  end if;
  insert into public.student_applications (
    school_id, scratch_card_pin, full_name, gender, date_of_birth, address,
    guardian_name, parent_phone, parent_email, medical_notes,
    requested_class_id, photo_url, status
  ) values (
    p_school_id, null, trim(p_full_name), p_gender, p_date_of_birth, p_address,
    p_guardian_name, trim(p_parent_phone), p_parent_email, p_medical_notes,
    p_requested_class_id, p_photo_url, 'pending'
  ) returning id into v_app_id;
  return jsonb_build_object('success',true,'id',v_app_id);
exception when others then
  return jsonb_build_object('success',false,'error',sqlerrm);
end;
$function$;

-- Atomic result-card consumption and minimal report payload. Student is locked
-- to one school/student/term; each result card permits at most three checks.
create or replace function public.use_scratch_card(
  p_school_id uuid,
  p_serial_no text,
  p_pin text,
  p_card_type text default 'result',
  p_admission_no text default null,
  p_student_id uuid default null,
  p_term_id uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_card public.scratch_cards%rowtype;
  v_student public.students%rowtype;
  v_term public.terms%rowtype;
  v_report jsonb;
  v_term_json jsonb;
  v_max integer;
  v_left integer;
  v_mode text;
begin
  if p_card_type is distinct from 'result' or p_school_id is null or p_term_id is null then
    return jsonb_build_object('error', 'A result card, school, and term are required.');
  end if;

  select sc.* into v_card
  from public.scratch_cards sc
  where sc.school_id = p_school_id
    and sc.pin = trim(p_pin)
    and (sc.card_type = 'result' or (sc.card_type is null and coalesce(sc.max_uses,1)>=3))
    and ((sc.serial_no is not null and upper(trim(sc.serial_no)) = upper(trim(p_serial_no)))
      or sc.serial_no is null or sc.serial_no = '')
  order by sc.serial_no nulls last
  limit 1
  for update;

  if not found then return jsonb_build_object('error', 'Scratch card not found. Check the serial number, PIN, and selected school.'); end if;
  select coalesce(s.settings->>'results_method','scratch_card') into v_mode
  from public.schools s where s.id=p_school_id and s.is_active=true;
  if not found or v_mode <> 'scratch_card' then
    return jsonb_build_object('error','This school provides results through student/parent login, not scratch cards.');
  end if;
  if v_card.serial_no is not null and v_card.serial_no <> '' and upper(trim(v_card.serial_no)) <> upper(trim(p_serial_no)) then
    return jsonb_build_object('error', 'Serial Number does not match this PIN.');
  end if;
  if v_card.expires_at is not null and v_card.expires_at < now() then return jsonb_build_object('error', 'This scratch card has expired.'); end if;
  if v_card.term_id is not null and v_card.term_id <> p_term_id then return jsonb_build_object('error', 'This scratch card is locked to a different term.'); end if;

  if p_admission_no is not null then
    select s.* into v_student from public.students s
    where s.school_id = p_school_id and upper(trim(s.admission_no)) = upper(trim(p_admission_no))
    limit 1;
  elsif p_student_id is not null then
    select s.* into v_student from public.students s where s.id = p_student_id and s.school_id = p_school_id limit 1;
  else
    return jsonb_build_object('error', 'Student admission number is required.');
  end if;
  if not found then return jsonb_build_object('error', 'Student not found in the selected school.'); end if;
  if v_card.student_id is not null and v_card.student_id <> v_student.id then return jsonb_build_object('error', 'This scratch card is locked to a different student.'); end if;

  v_max := 3;
  if coalesce(v_card.uses_count, 0) >= v_max then return jsonb_build_object('error', 'This scratch card has been fully used.'); end if;

  select t.* into v_term from public.terms t where t.id = p_term_id limit 1;
  if not found then return jsonb_build_object('error', 'Selected term was not found.'); end if;
  if not exists (select 1 from public.results r where r.student_id = v_student.id and r.term_id = p_term_id) then
    return jsonb_build_object('error', 'No results found for this student this term. Please contact your school admin.');
  end if;

  v_report := jsonb_build_object('results', (select coalesce(jsonb_agg(jsonb_build_object(
    'student_id', r.student_id, 'score', r.score, 'subject_id', r.subject_id, 'exam_id', r.exam_id,
    'subjects', case when sub.id is null then null else jsonb_build_object('id', sub.id, 'name', sub.name, 'code', sub.code) end,
    'exams', case when ex.id is null then null else jsonb_build_object('id', ex.id, 'name', ex.name, 'max_score', ex.max_score, 'weight', ex.weight) end
  )), '[]'::jsonb) from public.results r left join public.subjects sub on sub.id=r.subject_id left join public.exams ex on ex.id=r.exam_id where r.student_id=v_student.id and r.term_id=p_term_id),
  'grading', (select coalesce(jsonb_agg(to_jsonb(gs) order by gs.min_score desc), '[]'::jsonb) from public.grading_scales gs where gs.school_id=p_school_id),
  'attendance', (select coalesce(jsonb_agg(jsonb_build_object('student_id', a.student_id, 'status', a.status, 'date', a.date)), '[]'::jsonb) from public.attendance a where a.student_id=v_student.id and a.term_id=p_term_id),
  'affective', (select to_jsonb(a) from public.affective_domain a where a.student_id=v_student.id and a.term_id=p_term_id limit 1),
  'class', (select jsonb_build_object('id', c.id, 'name', c.name, 'level', c.level, 'section', c.section) from public.enrollments e join public.classes c on c.id=e.class_id where e.student_id=v_student.id and e.term_id=p_term_id limit 1),
  'school', (select jsonb_build_object('id', s.id, 'name', s.name,
    'logo_url', to_jsonb(s)->>'logo_url', 'address', to_jsonb(s)->>'address',
    'state', to_jsonb(s)->>'state', 'lga', to_jsonb(s)->>'lga',
    'phone', to_jsonb(s)->>'phone', 'email', to_jsonb(s)->>'email',
    'affiliation_no', to_jsonb(s)->>'affiliation_no', 'school_type', to_jsonb(s)->>'school_type',
    'vp_signature_url', to_jsonb(s)->>'vp_signature_url',
    'exam_officer_signature_url', to_jsonb(s)->>'exam_officer_signature_url',
    'principal_signature_url', to_jsonb(s)->>'principal_signature_url',
    'class_teacher_signature_url', to_jsonb(s)->>'class_teacher_signature_url')
    from public.schools s where s.id=p_school_id));

  select to_jsonb(t) into v_term_json from public.terms t where t.id=p_term_id;
  if v_term_json ? 'academic_year_id' then
    v_term_json := v_term_json || jsonb_build_object('academic_years',
      (select jsonb_build_object('label', ay.label) from public.academic_years ay where ay.id=(v_term_json->>'academic_year_id')::uuid));
  end if;
  v_left := greatest(0, v_max - coalesce(v_card.uses_count, 0) - 1);

  update public.scratch_cards sc
  set uses_count=coalesce(sc.uses_count,0)+1, used_at=now(), is_used=(coalesce(sc.uses_count,0)+1 >= v_max),
      student_id=coalesce(sc.student_id,v_student.id), term_id=coalesce(sc.term_id,p_term_id)
  where sc.id=v_card.id;

  return jsonb_build_object('success', true, 'max_uses', v_max, 'uses_left', v_left, 'now_expired', v_left=0,
    'term_id', p_term_id, 'student', jsonb_build_object('id',v_student.id,'full_name',v_student.full_name,'admission_no',v_student.admission_no,
      'roll_no',to_jsonb(v_student)->>'roll_no','photo_url',to_jsonb(v_student)->>'photo_url','passport_url',to_jsonb(v_student)->>'passport_url',
      'avatar_url',to_jsonb(v_student)->>'avatar_url','dob',coalesce(to_jsonb(v_student)->>'dob',to_jsonb(v_student)->>'date_of_birth'),
      'guardian_name',to_jsonb(v_student)->>'guardian_name','father_name',to_jsonb(v_student)->>'father_name'),
    'term', v_term_json, 'school', (v_report->'school'), 'report', v_report);
exception when others then
  return jsonb_build_object('error', sqlerrm);
end;
$function$;

-- Retain the card-first registration lookup with a fixed search path.
create or replace function public.verify_scratch_pin_anon(p_serial_no text, p_pin text)
returns json
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_card public.scratch_cards%rowtype;
  v_mode text;
begin
  select sc.* into v_card from public.scratch_cards sc
  where upper(trim(sc.serial_no)) = upper(trim(p_serial_no)) and sc.pin = trim(p_pin)
  limit 1;
  if not found then return json_build_object('valid', false, 'error', 'Card not found'); end if;
  select coalesce(s.settings->>'admission_method','scratch_card') into v_mode
  from public.schools s where s.id=v_card.school_id and s.is_active=true;
  if not found or v_mode <> 'scratch_card'
    or coalesce(v_card.card_type,case when coalesce(v_card.max_uses,1)>=3 then 'result' else 'registration' end) <> 'registration' then
    return json_build_object('valid', false, 'error', 'This school is not accepting registration scratch cards.');
  end if;
  if v_card.is_used = true or coalesce(v_card.uses_count,0) >= 1 then
    return json_build_object('valid', false, 'error', 'Card already used');
  end if;
  if v_card.expires_at is not null and v_card.expires_at < now() then
    return json_build_object('valid', false, 'error', 'Card expired');
  end if;
  return json_build_object('valid', true, 'school_id', v_card.school_id, 'card_id', v_card.id, 'card_type', v_card.card_type);
end;
$function$;

-- Preserve the intended public RPC surface; no anonymous table grants/policies are added.
revoke all on function public.verify_scratch_pin(uuid, text, text) from public;
grant execute on function public.verify_scratch_pin(uuid, text, text) to anon, authenticated;
revoke all on function public.verify_scratch_pin_anon(text, text) from public;
grant execute on function public.verify_scratch_pin_anon(text, text) to anon, authenticated;
revoke all on function public.get_public_admission_config(uuid) from public;
grant execute on function public.get_public_admission_config(uuid) to anon, authenticated;
revoke all on function public.submit_online_student_application(uuid, text, text, date, text, text, text, text, text, uuid, text) from public;
grant execute on function public.submit_online_student_application(uuid, text, text, date, text, text, text, text, text, uuid, text) to anon, authenticated;

-- Student portal uses a browser session instead of Supabase Auth. Issue a
-- random, short-lived server-validated token after the existing PIN login so
-- account-based result retrieval cannot trust a client-supplied student id.
create table if not exists public.student_portal_sessions (
  token uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  school_id uuid not null references public.schools(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
alter table public.student_portal_sessions enable row level security;
revoke all on public.student_portal_sessions from public, anon, authenticated;

create or replace function public.school_allows_account_results(p_school_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select coalesce(s.settings->>'results_method','scratch_card')='account_login'
  from public.schools s where s.id=p_school_id and s.is_active=true
$function$;
revoke all on function public.school_allows_account_results(uuid) from public;
grant execute on function public.school_allows_account_results(uuid) to authenticated;

create or replace function public.student_login_with_portal_session(
  p_admission_no text, p_pin text, p_school_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_login jsonb;
  v_token uuid;
  v_student_id uuid;
begin
  v_login := to_jsonb(public.verify_student_login(
    p_admission_no => p_admission_no, p_pin => p_pin, p_school_id => p_school_id));
  if coalesce((v_login->>'ok')::boolean,false)=false then return v_login; end if;
  v_student_id := nullif(v_login->>'id','')::uuid;
  if v_student_id is null or (v_login->>'school_id')::uuid is distinct from p_school_id
     or not exists(select 1 from public.students s where s.id=v_student_id and s.school_id=p_school_id and coalesce(s.is_active,true) and coalesce(s.can_login,true)) then
    return jsonb_build_object('ok',false,'error','Student login could not be verified.');
  end if;
  delete from public.student_portal_sessions where expires_at < now();
  v_token := gen_random_uuid();
  insert into public.student_portal_sessions(token,student_id,school_id,expires_at)
    values(v_token,v_student_id,p_school_id,now()+interval '8 hours');
  return v_login || jsonb_build_object('portal_token',v_token,'portal_token_expires_at',now()+interval '8 hours');
end;
$function$;

create or replace function public.get_student_result_report(p_portal_token uuid,p_term_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_student public.students%rowtype;
  v_school_id uuid;
  v_term jsonb;
  v_report jsonb;
begin
  select s.* into v_student
  from public.student_portal_sessions ps
  join public.students s on s.id=ps.student_id and s.school_id=ps.school_id
  where ps.token=p_portal_token and ps.expires_at>now()
    and coalesce(s.is_active,true) and coalesce(s.can_login,true)
  limit 1;
  if not found then return jsonb_build_object('error','Student session expired. Please sign in again.'); end if;
  v_school_id := v_student.school_id;
  if not public.school_allows_account_results(v_school_id) then
    return jsonb_build_object('error','This school requires a result scratch card.');
  end if;
  if not exists(select 1 from public.terms t where t.id=p_term_id and t.school_id=v_school_id) then
    return jsonb_build_object('error','Selected term does not belong to your school.');
  end if;
  if not exists(select 1 from public.results r where r.student_id=v_student.id and r.school_id=v_school_id and r.term_id=p_term_id) then
    return jsonb_build_object('error','No results published for this term yet.');
  end if;

  select to_jsonb(t) into v_term from public.terms t where t.id=p_term_id;
  if v_term ? 'academic_year_id' then
    v_term := v_term || jsonb_build_object('academic_years',
      (select jsonb_build_object('label',ay.label) from public.academic_years ay where ay.id=(v_term->>'academic_year_id')::uuid));
  end if;

  select jsonb_build_object(
    'results',(select coalesce(jsonb_agg(jsonb_build_object(
      'student_id',r.student_id,'score',r.score,'subject_id',r.subject_id,'exam_id',r.exam_id,
      'subjects',case when sub.id is null then null else jsonb_build_object('id',sub.id,'name',sub.name,'code',sub.code) end,
      'exams',case when ex.id is null then null else jsonb_build_object('id',ex.id,'name',ex.name,'max_score',ex.max_score,'weight',ex.weight) end
    )),'[]'::jsonb) from public.results r left join public.subjects sub on sub.id=r.subject_id left join public.exams ex on ex.id=r.exam_id where r.student_id=v_student.id and r.school_id=v_school_id and r.term_id=p_term_id),
    'grading',(select coalesce(jsonb_agg(to_jsonb(gs) order by gs.min_score desc),'[]'::jsonb) from public.grading_scales gs where gs.school_id=v_school_id),
    'attendance',(select coalesce(jsonb_agg(jsonb_build_object('student_id',a.student_id,'status',a.status,'date',a.date)),'[]'::jsonb) from public.attendance a where a.student_id=v_student.id and a.school_id=v_school_id and a.term_id=p_term_id),
    'affective',(select to_jsonb(a) from public.affective_domain a where a.student_id=v_student.id and a.term_id=p_term_id limit 1),
    'class',(select jsonb_build_object('id',c.id,'name',c.name,'level',c.level,'section',c.section) from public.enrollments e join public.classes c on c.id=e.class_id where e.student_id=v_student.id and e.school_id=v_school_id and e.term_id=p_term_id limit 1),
    'school',(select jsonb_build_object('id',s.id,'name',s.name,'school_type',to_jsonb(s)->>'school_type','logo_url',to_jsonb(s)->>'logo_url','address',to_jsonb(s)->>'address','state',to_jsonb(s)->>'state','lga',to_jsonb(s)->>'lga','phone',to_jsonb(s)->>'phone','email',to_jsonb(s)->>'email','affiliation_no',to_jsonb(s)->>'affiliation_no','vp_signature_url',to_jsonb(s)->>'vp_signature_url','exam_officer_signature_url',to_jsonb(s)->>'exam_officer_signature_url','principal_signature_url',to_jsonb(s)->>'principal_signature_url','class_teacher_signature_url',to_jsonb(s)->>'class_teacher_signature_url') from public.schools s where s.id=v_school_id)
  ) into v_report;
  return jsonb_build_object('ok',true,'student',jsonb_build_object('id',v_student.id,'full_name',v_student.full_name,'admission_no',v_student.admission_no,'roll_no',to_jsonb(v_student)->>'roll_no','photo_url',to_jsonb(v_student)->>'photo_url','passport_url',to_jsonb(v_student)->>'passport_url','avatar_url',to_jsonb(v_student)->>'avatar_url','dob',coalesce(to_jsonb(v_student)->>'dob',to_jsonb(v_student)->>'date_of_birth'),'guardian_name',to_jsonb(v_student)->>'guardian_name','father_name',to_jsonb(v_student)->>'father_name'), 'term',v_term, 'report',v_report);
exception when others then return jsonb_build_object('error',sqlerrm);
end;
$function$;

create or replace function public.revoke_student_portal_session(p_portal_token uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  delete from public.student_portal_sessions where token=p_portal_token;
  return found;
end;
$function$;
revoke all on function public.student_login_with_portal_session(text,text,uuid) from public;
grant execute on function public.student_login_with_portal_session(text,text,uuid) to anon,authenticated;

create or replace function public.get_public_school_terms(p_school_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'is_current',t.is_current,'results_published',to_jsonb(t)->'results_published') order by t.created_at desc),'[]'::jsonb)
  from public.terms t join public.schools s on s.id=t.school_id
  where t.school_id=p_school_id and s.is_active=true
$function$;

create or replace function public.get_student_available_terms(p_portal_token uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare v_school_id uuid;
begin
  select ps.school_id into v_school_id from public.student_portal_sessions ps
  where ps.token=p_portal_token and ps.expires_at>now();
  if not found then return jsonb_build_object('error','Student session expired. Please sign in again.'); end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'is_current',t.is_current,
    'academic_years',case when ay.id is null then null else jsonb_build_object('label',ay.label) end)
    order by t.created_at desc),'[]'::jsonb)
    from public.terms t left join public.academic_years ay on ay.id=(to_jsonb(t)->>'academic_year_id')::uuid
    where t.school_id=v_school_id);
end;
$function$;
revoke all on function public.get_student_result_report(uuid,uuid) from public;
grant execute on function public.get_student_result_report(uuid,uuid) to anon,authenticated;
revoke all on function public.get_public_school_terms(uuid) from public;
grant execute on function public.get_public_school_terms(uuid) to anon,authenticated;
revoke all on function public.get_student_available_terms(uuid) from public;
grant execute on function public.get_student_available_terms(uuid) to anon,authenticated;
revoke all on function public.revoke_student_portal_session(uuid) from public;
grant execute on function public.revoke_student_portal_session(uuid) to anon,authenticated;
revoke all on function public.submit_student_application(uuid, text, text, text, text, date, text, text, text, text, text, uuid, text) from public;
grant execute on function public.submit_student_application(uuid, text, text, text, text, date, text, text, text, text, text, uuid, text) to anon, authenticated;
revoke all on function public.use_scratch_card(uuid, text, text, text, text, uuid, uuid) from public;
grant execute on function public.use_scratch_card(uuid, text, text, text, text, uuid, uuid) to anon, authenticated;

-- Enforce the selected result route for signed-in family accounts through RLS.
-- Staff academic access remains available independently of the family route.
drop policy if exists results_authenticated_read on public.results;
drop policy if exists results_read on public.results;
create policy results_authenticated_read on public.results
for select to authenticated
using (
  school_id=my_school_id()
  and (
    my_role()=any(array['admin','teacher','exam_officer','vp_academic','vp_admin','registrar','bursary','accountant']::text[])
    or (
      my_role()='parent'
      and public.school_allows_account_results(school_id)
      and exists (
        select 1 from public.parent_students ps
        where ps.parent_id=auth.uid() and ps.student_id=results.student_id and ps.school_id=my_school_id()
      )
    )
  )
);

commit;
