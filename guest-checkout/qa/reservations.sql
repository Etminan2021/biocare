create table if not exists public.biocare_guest_qa_reservations (
  id uuid primary key default gen_random_uuid(),
  request_id uuid unique not null,
  owner_hash text not null check (owner_hash ~ '^[0-9a-f]{64}$'),
  item_keys jsonb not null check (jsonb_typeof(item_keys)='array'),
  total_halalas integer not null check (total_halalas between 1 and 2000000),
  branch text not null check (branch='jazan-airport-qa'),
  appointment_date date not null,
  state text not null default 'pending_payment' check (state in ('pending_payment','initiating','checkout_open','unconfirmed','paid','rejected')),
  tran_ref text unique,
  created_at timestamptz not null default now()
);
alter table public.biocare_guest_qa_reservations enable row level security;
revoke all on public.biocare_guest_qa_reservations from public, anon, authenticated;
grant select,insert,update on public.biocare_guest_qa_reservations to service_role;