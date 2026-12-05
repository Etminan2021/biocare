-- Isolated QA only. Apply after the reservation and visit-preference migrations.
-- The Edge function confirms PayTabs Test Profile via server-side Query before marking paid.
-- Do not expose this table through the guest API or enable it in production.
begin;
create table if not exists public.biocare_guest_qa_reception_queue (
  reservation_id uuid primary key references public.biocare_guest_qa_reservations(id),
  branch text not null check (branch = 'jazan-airport-qa'),
  requested_date date not null,
  requested_period text not null,
  item_keys jsonb not null check (jsonb_typeof(item_keys) = 'array'),
  total_halalas integer not null check (total_halalas between 1 and 2000000),
  created_at timestamptz not null default now()
);
alter table public.biocare_guest_qa_reception_queue enable row level security;
revoke all on public.biocare_guest_qa_reception_queue from public, anon, authenticated, service_role;
grant select on public.biocare_guest_qa_reception_queue to service_role;

create or replace function public.biocare_guest_qa_queue_after_payment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.state <> 'paid' then
    if tg_op = 'UPDATE' and old.state = 'paid' then
      raise exception 'Verified QA reservation cannot be downgraded';
    end if;
    return new;
  end if;
  if tg_op <> 'UPDATE' then
    raise exception 'QA payment must be verified on an existing checkout';
  end if;
  if old.state = 'paid' then
    if new.tran_ref is distinct from old.tran_ref or
       new.branch is distinct from old.branch or
       new.appointment_date is distinct from old.appointment_date or
       new.requested_period is distinct from old.requested_period or
       new.item_keys is distinct from old.item_keys or
       new.total_halalas is distinct from old.total_halalas then
      raise exception 'Verified QA reservation is immutable';
    end if;
    return new;
  end if;
  if old.state <> 'checkout_open' or new.tran_ref is null or
     new.tran_ref !~ '^TST[A-Z0-9]+$' or new.tran_ref is distinct from old.tran_ref or
     new.branch is distinct from old.branch or
     new.appointment_date is distinct from old.appointment_date or
     new.requested_period is distinct from old.requested_period or
     new.item_keys is distinct from old.item_keys or
     new.total_halalas is distinct from old.total_halalas or
     new.requested_period is null or new.requested_period = '' then
    raise exception 'QA paid transition does not match the verified checkout';
  end if;
  insert into public.biocare_guest_qa_reception_queue
    (reservation_id, branch, requested_date, requested_period, item_keys, total_halalas)
  values
    (new.id, new.branch, new.appointment_date, new.requested_period, new.item_keys, new.total_halalas);
  return new;
end;
$$;
revoke all on function public.biocare_guest_qa_queue_after_payment() from public, anon, authenticated, service_role;
drop trigger if exists biocare_guest_qa_queue_paid on public.biocare_guest_qa_reservations;
create trigger biocare_guest_qa_queue_paid after insert or update on public.biocare_guest_qa_reservations
for each row execute function public.biocare_guest_qa_queue_after_payment();
commit;
