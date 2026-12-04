-- The clinical artifact remains in the private LIS database. Persist only the
-- exact source binding from an authenticated approval, not results or URLs.
create table public.care_private_report_bindings (
  order_id uuid not null,
  report_id text not null,
  source_booking_id text not null check (char_length(source_booking_id) between 1 and 128),
  source_patient_id uuid not null,
  bound_at timestamptz not null default statement_timestamp(),
  revoked_at timestamptz,
  primary key(order_id, report_id),
  foreign key(order_id, report_id)
    references public.care_lis_result_approvals (order_id, report_id) on delete cascade
);
alter table public.care_private_report_bindings enable row level security;
revoke all on table public.care_private_report_bindings from public, anon, authenticated, service_role;
grant select, insert on table public.care_private_report_bindings to service_role;
grant update (revoked_at) on table public.care_private_report_bindings to service_role;

alter function public.care_apply_lis_result_approval_v1(text,text,text,uuid)
  rename to care_apply_lis_result_approval_base_v1;
create function public.care_apply_lis_result_approval_v1(
  p_booking_id text, p_report_id text, p_event_id text, p_patient_id uuid
) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  outcome jsonb;
  canonical uuid;
begin
  outcome := public.care_apply_lis_result_approval_base_v1(p_booking_id,p_report_id,p_event_id,p_patient_id);
  if p_patient_id is not null and outcome->>'outcome' in ('applied','duplicate') then
    select o.id into canonical
    from public.care_orders o
    where o.patient_id = p_patient_id and o.order_number = outcome->>'bookingId';
    if canonical is null then
      raise exception 'private report binding has no canonical owner';
    end if;
    insert into public.care_private_report_bindings(order_id, report_id, source_booking_id, source_patient_id)
      values(canonical, p_report_id, p_booking_id, p_patient_id)
      on conflict(order_id,report_id) do nothing;
  end if;
  return outcome;
end;
$$;
revoke all on function public.care_apply_lis_result_approval_v1(text,text,text,uuid) from public, anon, authenticated, service_role;
grant execute on function public.care_apply_lis_result_approval_v1(text,text,text,uuid) to service_role;

-- Invoke only with the verified Auth identity. Patients cannot call RPCs
-- directly or read LIS identifiers through the database API.
create function public.care_private_report_access_v1(p_order_number text, p_user_id uuid)
returns table (source_booking_id text, source_patient_id uuid, report_id text)
language sql stable security invoker set search_path = ''
as $$
  select r.source_booking_id, r.source_patient_id, r.report_id
  from public.care_orders o
  cross join lateral (
    select a.report_id
    from public.care_lis_result_approvals a
    where a.order_id = o.id
    order by a.created_at desc, a.report_id desc
    limit 1
  ) latest
  join public.care_private_report_bindings r on r.order_id = o.id and r.report_id = latest.report_id
  where o.order_number = p_order_number and p_user_id is not null
    and o.patient_id = p_user_id and r.source_patient_id = p_user_id
    and o.status in ('ready','completed') and r.revoked_at is null
$$;
revoke all on function public.care_private_report_access_v1(text,uuid) from public, anon, authenticated, service_role;
grant execute on function public.care_private_report_access_v1(text,uuid) to service_role;
