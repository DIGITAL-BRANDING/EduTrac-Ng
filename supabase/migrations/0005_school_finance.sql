-- School fee checkout and payroll records. Access is through the finance API.
begin;
create table if not exists public.fee_checkout_sessions (
  reference text primary key,
  school_id uuid not null references public.schools(id),
  student_id uuid not null references public.students(id),
  fee_type_id uuid not null references public.fee_types(id),
  term_id uuid not null references public.terms(id),
  amount_kobo bigint not null check (amount_kobo > 0),
  payer_email text not null,
  authorization_url text,
  state text not null default 'pending' check (state in ('pending','paid')),
  created_at timestamptz not null default now(),
  next_check_at timestamptz not null default (now() + interval '2 minutes'),
  check_attempts integer not null default 0,
  paid_at timestamptz
);
create index if not exists fee_checkout_student_idx on public.fee_checkout_sessions(school_id, student_id, state);

create table if not exists public.payroll_profiles (
  school_id uuid not null references public.schools(id),
  staff_id uuid not null references public.users(id),
  base_salary numeric(14,2) not null check (base_salary >= 0),
  allowances jsonb not null default '[]',
  deductions jsonb not null default '[]',
  updated_at timestamptz not null default now(),
  primary key (school_id, staff_id)
);
create table if not exists public.payroll_runs (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id),
  period date not null check (extract(day from period) = 1),
  state text not null default 'draft' check (state in ('draft','approved','paid')),
  created_by uuid not null references public.users(id),
  approved_by uuid references public.users(id),
  created_at timestamptz not null default now(),
  approved_at timestamptz,
  unique (school_id, period)
);
create table if not exists public.payroll_items (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.payroll_runs(id),
  school_id uuid not null references public.schools(id),
  staff_id uuid not null references public.users(id),
  staff_name text not null,
  staff_role text,
  base_salary numeric(14,2) not null,
  allowances jsonb not null,
  deductions jsonb not null,
  gross numeric(14,2) not null,
  deduction_total numeric(14,2) not null,
  net numeric(14,2) not null check (net >= 0),
  paid_at timestamptz,
  payment_reference text,
  recorded_by uuid references public.users(id),
  unique (run_id, staff_id)
);
alter table public.fee_checkout_sessions enable row level security;
alter table public.payroll_profiles enable row level security;
alter table public.payroll_runs enable row level security;
alter table public.payroll_items enable row level security;
revoke all on public.fee_checkout_sessions, public.payroll_profiles, public.payroll_runs, public.payroll_items from public, anon, authenticated;
grant all on public.fee_checkout_sessions, public.payroll_profiles, public.payroll_runs, public.payroll_items to service_role;

create or replace function public.reserve_fee_checkout(p_reference text,p_school_id uuid,p_student_id uuid,p_fee_type_id uuid,p_term_id uuid,p_amount_kobo bigint,p_email text)
returns jsonb language plpgsql set search_path = pg_catalog, public as $function$
declare v public.fee_checkout_sessions%rowtype; v_fee numeric; v_paid numeric;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_school_id::text || ':' || p_student_id::text || ':' || p_fee_type_id::text || ':' || p_term_id::text,0));
  select amount into v_fee from public.fee_types where id=p_fee_type_id and school_id=p_school_id;
  select coalesce(sum(p.amount_paid),0) into v_paid from public.payments p where p.school_id=p_school_id
    and p.student_id=p_student_id and p.fee_type_id=p_fee_type_id and p.term_id=p_term_id
    and lower(coalesce(to_jsonb(p)->>'status','paid')) in ('paid','success','successful','completed','confirmed','verified','received');
  if v_fee is null or p_amount_kobo <= 0 or p_amount_kobo > round((v_fee-v_paid)*100) then
    return jsonb_build_object('ok',false,'reason','balance');
  end if;
  select * into v from public.fee_checkout_sessions where school_id=p_school_id and student_id=p_student_id
    and fee_type_id=p_fee_type_id and term_id=p_term_id and state='pending' and created_at>now()-interval '30 minutes'
    order by created_at desc limit 1;
  if found then
    return jsonb_build_object('ok',false,'reference',v.reference,'authorization_url',v.authorization_url,
      'amount_kobo',v.amount_kobo,'payer_email',v.payer_email);
  end if;
  insert into public.fee_checkout_sessions(reference,school_id,student_id,fee_type_id,term_id,amount_kobo,payer_email)
    values(p_reference,p_school_id,p_student_id,p_fee_type_id,p_term_id,p_amount_kobo,p_email);
  return jsonb_build_object('ok',true);
end;
$function$;

-- Called after the payment provider confirms the amount and currency.
create or replace function public.complete_fee_checkout(p_reference text, p_amount_kobo bigint, p_paid_at timestamptz)
returns jsonb language plpgsql set search_path = pg_catalog, public as $function$
declare v public.fee_checkout_sessions%rowtype;
begin
  select * into v from public.fee_checkout_sessions where reference=p_reference for update;
  if not found then raise exception 'Checkout not found'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v.school_id::text || ':' || v.student_id::text || ':' || v.fee_type_id::text || ':' || v.term_id::text,0));
  if v.amount_kobo <> p_amount_kobo then raise exception 'Amount does not match checkout'; end if;
  if v.state='paid' then return jsonb_build_object('state','paid','reference',v.reference); end if;
  insert into public.payments(school_id,student_id,fee_type_id,term_id,amount_paid,payment_method,reference,paid_at,notes)
    values(v.school_id,v.student_id,v.fee_type_id,v.term_id,v.amount_kobo::numeric/100,'online',v.reference,coalesce(p_paid_at,now()),'Paystack checkout');
  update public.fee_checkout_sessions set state='paid',paid_at=coalesce(p_paid_at,now()) where reference=v.reference;
  return jsonb_build_object('state','paid','reference',v.reference);
end;
$function$;

create or replace function public.create_school_payroll(p_school_id uuid, p_period date, p_created_by uuid)
returns uuid language plpgsql set search_path = pg_catalog, public as $function$
declare v_run uuid; v_count integer;
begin
  if p_period is null or extract(day from p_period)<>1 then raise exception 'Select a payroll month'; end if;
  insert into public.payroll_runs(school_id,period,created_by) values(p_school_id,p_period,p_created_by) returning id into v_run;
  insert into public.payroll_items(run_id,school_id,staff_id,staff_name,staff_role,base_salary,allowances,deductions,gross,deduction_total,net)
  select v_run,p.school_id,p.staff_id,u.full_name,u.role,p.base_salary,p.allowances,p.deductions,
    p.base_salary+a.total,d.total,p.base_salary+a.total-d.total
  from public.payroll_profiles p join public.users u on u.id=p.staff_id and u.school_id=p.school_id
  cross join lateral (select coalesce(sum((x->>'amount')::numeric),0) total from jsonb_array_elements(p.allowances) x) a
  cross join lateral (select coalesce(sum((x->>'amount')::numeric),0) total from jsonb_array_elements(p.deductions) x) d
  where p.school_id=p_school_id and coalesce(u.is_active,true) and u.role not in ('parent','student','saas_owner');
  get diagnostics v_count = row_count;
  if v_count=0 then raise exception 'Configure at least one staff salary first'; end if;
  return v_run;
end;
$function$;

create or replace function public.record_school_payroll_payment(p_school_id uuid,p_item_id uuid,p_reference text,p_actor uuid)
returns void language plpgsql set search_path = pg_catalog, public as $function$
declare v_run uuid; v_state text;
begin
  select run_id into v_run from public.payroll_items where id=p_item_id and school_id=p_school_id;
  if not found then raise exception 'Payslip not found'; end if;
  select state into v_state from public.payroll_runs where id=v_run and school_id=p_school_id for update;
  if v_state<>'approved' then raise exception 'Approve the payroll before recording payment'; end if;
  if nullif(trim(p_reference),'') is null then raise exception 'Payment reference is required'; end if;
  update public.payroll_items set paid_at=now(),payment_reference=trim(p_reference),recorded_by=p_actor
    where id=p_item_id and paid_at is null;
  if not found then raise exception 'Payment already recorded'; end if;
  if not exists(select 1 from public.payroll_items where run_id=v_run and paid_at is null) then
    update public.payroll_runs set state='paid' where id=v_run;
  end if;
end;
$function$;
create or replace function public.discard_school_payroll(p_school_id uuid,p_run_id uuid)
returns void language plpgsql set search_path = pg_catalog, public as $function$
declare v_state text;
begin
  select state into v_state from public.payroll_runs where id=p_run_id and school_id=p_school_id for update;
  if not found or v_state<>'draft' then raise exception 'Only a draft payroll can be discarded'; end if;
  delete from public.payroll_items where run_id=p_run_id and school_id=p_school_id;
  delete from public.payroll_runs where id=p_run_id and school_id=p_school_id;
end;
$function$;
revoke all on function public.complete_fee_checkout(text,bigint,timestamptz), public.create_school_payroll(uuid,date,uuid), public.record_school_payroll_payment(uuid,uuid,text,uuid) from public, anon, authenticated;
grant execute on function public.complete_fee_checkout(text,bigint,timestamptz), public.create_school_payroll(uuid,date,uuid), public.record_school_payroll_payment(uuid,uuid,text,uuid) to service_role;
revoke all on function public.discard_school_payroll(uuid,uuid) from public, anon, authenticated;
grant execute on function public.discard_school_payroll(uuid,uuid) to service_role;
revoke all on function public.reserve_fee_checkout(text,uuid,uuid,uuid,uuid,bigint,text) from public, anon, authenticated;
grant execute on function public.reserve_fee_checkout(text,uuid,uuid,uuid,uuid,bigint,text) to service_role;
commit;
