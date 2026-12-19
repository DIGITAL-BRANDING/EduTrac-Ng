begin;

alter table public.schools
  add column if not exists payroll_adjustment_templates jsonb not null default '[]'::jsonb
  check (jsonb_typeof(payroll_adjustment_templates) = 'array');

alter table public.payroll_items
  add column if not exists adjustment_records jsonb not null default '[]'::jsonb
  check (jsonb_typeof(adjustment_records) = 'array');

-- Record an incident, or review a proposed adjustment, on a draft payslip.
create or replace function public.update_school_payroll_adjustment(
  p_school_id uuid, p_item_id uuid, p_actor uuid, p_action text,
  p_adjustment_id uuid, p_category text, p_name text, p_amount numeric,
  p_occurred_on date, p_note text, p_basis text, p_confirmed boolean
) returns jsonb language plpgsql as $function$
declare
  v_run uuid;
  v_state text;
  v_item public.payroll_items%rowtype;
  v_record jsonb;
  v_records jsonb;
  v_total numeric;
begin
  select run_id into v_run from public.payroll_items
    where id=p_item_id and school_id=p_school_id;
  if not found then raise exception 'Payslip not found'; end if;
  select state into v_state from public.payroll_runs
    where id=v_run and school_id=p_school_id for update;
  if not found or v_state <> 'draft' then
    raise exception 'Only draft payroll can be adjusted';
  end if;
  select * into v_item from public.payroll_items
    where id=p_item_id and school_id=p_school_id for update;
  if not found then raise exception 'Payslip not found'; end if;

  if p_action = 'create' then
    if p_category is null or p_category not in ('late','absence','other')
      or nullif(trim(p_name),'') is null or nullif(trim(p_note),'') is null
      or p_occurred_on is null or p_amount is null or p_amount < 0
      or p_amount > 999999999999 or p_amount <> round(p_amount,2) then
      raise exception 'Enter a valid incident, date and proposed amount';
    end if;
    v_record := jsonb_build_object(
      'id', gen_random_uuid(), 'category', p_category, 'name', left(trim(p_name),80),
      'amount', p_amount, 'occurred_on', p_occurred_on, 'note', left(trim(p_note),500),
      'status', case when p_amount > 0 then 'pending' else 'recorded' end,
      'created_by', p_actor, 'created_at', now()
    );
    update public.payroll_items set adjustment_records=adjustment_records || jsonb_build_array(v_record)
      where id=p_item_id and school_id=p_school_id;
  elsif p_action in ('approve','reject') then
    select value into v_record from jsonb_array_elements(v_item.adjustment_records)
      where value->>'id'=p_adjustment_id::text;
    if not found or v_record->>'status' <> 'pending' then
      raise exception 'Only pending adjustments can be reviewed';
    end if;
    if p_action = 'approve' then
      if p_confirmed is distinct from true or nullif(trim(p_basis),'') is null then
        raise exception 'Confirm the lawful basis before approving';
      end if;
      v_total := v_item.deduction_total + (v_record->>'amount')::numeric;
      if v_total > v_item.gross then raise exception 'Deductions exceed gross pay'; end if;
      if v_total > v_item.gross / 3 then
        raise exception 'Total deductions exceed one third of gross pay; review the amounts';
      end if;
      v_record := v_record || jsonb_build_object('status','approved','reviewed_by',p_actor,
        'reviewed_at',now(),'legal_basis',left(trim(p_basis),500));
      update public.payroll_items set
        adjustment_records=(select jsonb_agg(case when x.value->>'id'=p_adjustment_id::text
          then v_record else x.value end order by x.ordinality)
          from jsonb_array_elements(v_item.adjustment_records) with ordinality as x(value,ordinality)),
        deductions=deductions || jsonb_build_array(jsonb_build_object(
          'name',v_record->>'name','amount',(v_record->>'amount')::numeric,'adjustment_id',p_adjustment_id)),
        deduction_total=v_total, net=gross-v_total
        where id=p_item_id and school_id=p_school_id;
    else
      if nullif(trim(p_note),'') is null then raise exception 'Enter a reason for rejection'; end if;
      v_record := v_record || jsonb_build_object('status','rejected','reviewed_by',p_actor,
        'reviewed_at',now(),'review_note',left(trim(p_note),500));
      update public.payroll_items set
        adjustment_records=(select jsonb_agg(case when x.value->>'id'=p_adjustment_id::text
          then v_record else x.value end order by x.ordinality)
          from jsonb_array_elements(v_item.adjustment_records) with ordinality as x(value,ordinality))
        where id=p_item_id and school_id=p_school_id;
    end if;
  else
    raise exception 'Unknown adjustment action';
  end if;
  return v_record;
end;
$function$;

create or replace function public.approve_school_payroll(p_school_id uuid,p_run_id uuid,p_actor uuid)
returns void language plpgsql as $function$
declare v_state text;
begin
  select state into v_state from public.payroll_runs
    where id=p_run_id and school_id=p_school_id for update;
  if not found or v_state <> 'draft' then raise exception 'Only draft payroll can be approved'; end if;
  if exists(select 1 from public.payroll_items i
    cross join lateral jsonb_array_elements(i.adjustment_records) r
    where i.run_id=p_run_id and i.school_id=p_school_id and r->>'status'='pending') then
    raise exception 'Review all pending adjustments before approving payroll';
  end if;
  update public.payroll_runs set state='approved',approved_by=p_actor,approved_at=now()
    where id=p_run_id and school_id=p_school_id;
end;
$function$;

commit;
