-- Save the application and its tracking fields together. A registration card
-- is consumed in the same transaction, so a failed application insert cannot
-- leave a used card behind or an application without a reference.
-- Repair pending submissions from the former two-step flow that saved the
-- application but failed before stamp_application_details could set a ref.
update public.student_applications
set ref_id = 'STU-' || upper(replace(gen_random_uuid()::text, '-', ''))
where ref_id is null or btrim(ref_id) = '';

create or replace function public.submit_public_student_application(
  p_school_id uuid,
  p_ref_id text,
  p_full_name text,
  p_parent_phone text,
  p_guardian_name text default null,
  p_parent_email text default null,
  p_gender text default null,
  p_date_of_birth date default null,
  p_address text default null,
  p_medical_notes text default null,
  p_intended_level text default null,
  p_intended_program text default null,
  p_intended_combo text default null,
  p_photo_url text default null,
  p_serial_no text default null,
  p_pin text default null
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_method text;
  v_card public.scratch_cards%rowtype;
  v_app_id uuid;
begin
  if p_school_id is null
    or nullif(trim(p_full_name), '') is null
    or nullif(trim(p_parent_phone), '') is null
    or coalesce(trim(p_ref_id), '') !~ '^STU-[0-9A-F]{32}$' then
    return jsonb_build_object('success', false, 'error', 'Student name, guardian phone, and a valid tracking reference are required.');
  end if;

  -- Serialize requests with the same reference before checking uniqueness.
  perform pg_advisory_xact_lock(hashtextextended(p_ref_id, 0));
  if exists (select 1 from public.student_applications a where a.ref_id = p_ref_id) then
    return jsonb_build_object('success', false, 'error', 'This tracking reference is already in use. Please submit again.');
  end if;

  select coalesce(s.settings->>'admission_method', 'scratch_card')
    into v_method
  from public.schools s
  where s.id = p_school_id and s.is_active = true;
  if not found then
    return jsonb_build_object('success', false, 'error', 'School not found or inactive.');
  end if;

  if v_method = 'scratch_card' then
    select sc.* into v_card
    from public.scratch_cards sc
    where sc.school_id = p_school_id
      and upper(trim(sc.serial_no)) = upper(trim(coalesce(p_serial_no, '')))
      and sc.pin = trim(coalesce(p_pin, ''))
      and coalesce(sc.card_type, case when coalesce(sc.max_uses, 1) >= 3 then 'result' else 'registration' end) = 'registration'
    for update;

    if not found then
      return jsonb_build_object('success', false, 'error', 'Scratch card not found. Check the serial number and PIN.');
    end if;
    if v_card.is_used = true or coalesce(v_card.uses_count, 0) >= 1 then
      return jsonb_build_object('success', false, 'error', 'This registration scratch card has already been used.');
    end if;
    if v_card.expires_at is not null and v_card.expires_at < now() then
      return jsonb_build_object('success', false, 'error', 'This scratch card has expired.');
    end if;
  elsif v_method <> 'online_form' then
    return jsonb_build_object('success', false, 'error', 'This school is not accepting online student applications.');
  end if;

  insert into public.student_applications (
    school_id, scratch_card_pin, full_name, gender, date_of_birth, address,
    guardian_name, parent_name, parent_phone, parent_email, medical_notes, photo_url,
    intended_level, intended_program, intended_combo, ref_id, status
  ) values (
    p_school_id, case when v_method = 'scratch_card' then trim(p_pin) else null end,
    trim(p_full_name), p_gender, p_date_of_birth, p_address,
    nullif(trim(p_guardian_name), ''), nullif(trim(p_guardian_name), ''), trim(p_parent_phone), nullif(trim(p_parent_email), ''),
    p_medical_notes, p_photo_url, p_intended_level, p_intended_program,
    p_intended_combo, upper(trim(p_ref_id)), 'pending'
  ) returning id into v_app_id;

  if v_method = 'scratch_card' then
    update public.scratch_cards
    set is_used = true, uses_count = coalesce(uses_count, 0) + 1, used_at = now()
    where id = v_card.id;
  end if;

  return jsonb_build_object('success', true, 'id', v_app_id, 'ref_id', upper(trim(p_ref_id)));
exception when others then
  return jsonb_build_object('success', false, 'error', sqlerrm);
end;
$function$;

revoke all on function public.submit_public_student_application(uuid, text, text, text, text, text, text, date, text, text, text, text, text, text, text, text) from public;
grant execute on function public.submit_public_student_application(uuid, text, text, text, text, text, text, date, text, text, text, text, text, text, text, text) to anon, authenticated;
