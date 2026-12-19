-- Institution-specific staff workflows. Existing academic records remain unchanged.
begin;

create table if not exists public.institution_workflow_settings (
  school_id uuid primary key references public.schools(id) on delete cascade,
  profile_type text not null,
  enabled_activities text[] not null default '{}',
  rank_titles jsonb not null default '[]'::jsonb,
  title_activities jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.institution_staff_titles (
  school_id uuid not null references public.schools(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  title text not null,
  updated_at timestamptz not null default now(),
  primary key (school_id, user_id)
);

create table if not exists public.institution_activity_logs (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  user_id uuid not null references public.users(id),
  activity_key text not null,
  activity_label text not null,
  activity_date date not null,
  period_id uuid references public.terms(id) on delete set null,
  scope text,
  title text not null,
  details text not null,
  field_values jsonb not null default '[]'::jsonb,
  status text not null default 'submitted' check (status in ('submitted','reviewed','returned')),
  review_note text,
  reviewed_by uuid references public.users(id),
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists institution_logs_school_date_idx
  on public.institution_activity_logs(school_id, activity_date desc);
create index if not exists institution_logs_user_idx
  on public.institution_activity_logs(school_id, user_id, activity_date desc);

-- These records are served through the application API.
alter table public.institution_workflow_settings enable row level security;
alter table public.institution_staff_titles enable row level security;
alter table public.institution_activity_logs enable row level security;
revoke all on public.institution_workflow_settings, public.institution_staff_titles,
  public.institution_activity_logs from anon, authenticated;
grant all on public.institution_workflow_settings, public.institution_staff_titles,
  public.institution_activity_logs to service_role;
commit;
