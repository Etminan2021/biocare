create table if not exists public.care_guest_bookings (
  id uuid primary key default gen_random_uuid(),
  booking_number text not null unique check (booking_number ~ '^BCG-[A-F0-9]{12}$'),
  request_id uuid not null unique,
  session_hash text not null check (length(session_hash) = 64),
  request_ip_hash text check (request_ip_hash is null or length(request_ip_hash) = 64),
  full_name text not null check (char_length(full_name) between 2 and 120),
  phone text not null check (phone ~ '^9665[0-9]{8}$'),
  email text check (email is null or char_length(email) <= 254),
  customer_type text not null check (customer_type in ('saudi','resident')),
  branch_key text not null references public.care_branches(branch_key),
  requested_date date not null,
  preferred_period text not null check (preferred_period in ('08:00-12:00','12:00-16:00','16:00-20:00','20:00-23:00')),
  subtotal numeric(12,2) not null check (subtotal > 0),
  vat numeric(12,2) not null default 0 check (vat >= 0),
  total numeric(12,2) not null check (total > 0),
  currency text not null default 'SAR' check (currency = 'SAR'),
  status text not null default 'creating_payment' check (status in ('creating_payment','pending_payment','paid','failed','cancelled','expired')),
  cart_id text not null unique check (cart_id ~ '^BCG-[A-F0-9]{24}$'),
  tran_ref text unique,
  payment_url text,
  response_status text,
  response_code text,
  response_message text,
  payment_method text,
  paid_at timestamptz,
  expires_at timestamptz not null default (now() + interval '30 minutes'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (requested_date between current_date and current_date + 60),
  check (total = subtotal + vat)
);

create table if not exists public.care_guest_booking_items (
  id bigint generated always as identity primary key,
  booking_id uuid not null references public.care_guest_bookings(id) on delete cascade,
  item_type text not null check (item_type in ('test','package')),
  item_ref text not null,
  item_name text not null,
  price_snapshot numeric(12,2) not null check (price_snapshot > 0),
  created_at timestamptz not null default now(),
  unique (booking_id,item_type,item_ref)
);

create index if not exists care_guest_bookings_phone_created_idx on public.care_guest_bookings(phone,created_at desc);
create index if not exists care_guest_bookings_ip_created_idx on public.care_guest_bookings(request_ip_hash,created_at desc);
create index if not exists care_guest_bookings_reception_idx on public.care_guest_bookings(status,requested_date,branch_key) where status='paid';

alter table public.care_guest_bookings enable row level security;
alter table public.care_guest_booking_items enable row level security;
revoke all on public.care_guest_bookings from public, anon, authenticated;
revoke all on public.care_guest_booking_items from public, anon, authenticated;
grant select,insert,update on public.care_guest_bookings to service_role;
grant select,insert on public.care_guest_booking_items to service_role;
grant usage,select on sequence public.care_guest_booking_items_id_seq to service_role;

comment on table public.care_guest_bookings is 'Guest web checkout bookings. Server-only; paid rows are exposed to the existing LIS bridge.';
comment on column public.care_guest_bookings.session_hash is 'SHA-256 digest of the browser-scoped opaque status token; never stores the token itself.';
