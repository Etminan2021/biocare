-- App notification for a verified LIS approval. Requires the existing patient
-- schema (care_orders, care_order_events, care_notifications).
-- Keep event IDs only as long as their order; the order remains the canonical owner.
create table public.care_lis_result_approvals (
  order_id uuid not null references public.care_orders(id) on delete cascade,
  report_id text not null check (char_length(report_id) between 1 and 128),
  created_at timestamptz not null default transaction_timestamp(),
  primary key (order_id, report_id)
);

create table public.care_lis_result_event_ids (
  event_id text primary key check (char_length(event_id) between 1 and 160),
  order_id uuid not null references public.care_orders(id) on delete cascade,
  report_id text not null check (char_length(report_id) between 1 and 128)
);
create index care_lis_result_event_ids_order_idx on public.care_lis_result_event_ids(order_id);

alter table public.care_lis_result_approvals enable row level security;
alter table public.care_lis_result_event_ids enable row level security;
revoke all on table public.care_lis_result_approvals, public.care_lis_result_event_ids from public, anon, authenticated, service_role;
grant select, insert on table public.care_lis_result_approvals, public.care_lis_result_event_ids to service_role;

create function public.care_apply_lis_result_approval_v1(
  p_booking_id text,
  p_report_id text,
  p_event_id text,
  p_patient_id uuid
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
  v_patient uuid;
  v_order_number text;
  v_status text;
  v_event_order uuid;
  v_event_report text;
begin
  if p_booking_id is null or p_booking_id <> btrim(p_booking_id) or char_length(p_booking_id) not between 1 and 128
     or p_report_id is null or p_report_id <> btrim(p_report_id) or char_length(p_report_id) not between 1 and 128
     or p_booking_id ~ '[[:cntrl:]]' or p_report_id ~ '[[:cntrl:]]'
     or (p_event_id is not null and
        (char_length(p_event_id) > 160 or p_event_id !~ '^lis-outbox:OUT-[A-Za-z0-9_-]+$'))
  then
    return jsonb_build_object('outcome', 'invalid_approval');
  end if;

  -- Lock the canonical booking so the semantic report claim and side effects are
  -- consistent even with concurrent approvals or retries.
  if p_booking_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select id, patient_id, order_number::text, status::text
      into v_id, v_patient, v_order_number, v_status
      from public.care_orders where id = p_booking_id::uuid for update;
  else
    select id, patient_id, order_number::text, status::text
      into v_id, v_patient, v_order_number, v_status
      from public.care_orders where order_number = p_booking_id for update;
  end if;
  if v_id is null then
    return jsonb_build_object('outcome', 'booking_not_found');
  end if;
  if v_patient is null or (p_patient_id is not null and p_patient_id <> v_patient) then
    return jsonb_build_object('outcome', 'patient_mismatch');
  end if;
  if v_status = 'cancelled' then
    return jsonb_build_object('outcome', 'booking_cancelled');
  end if;

  -- Different legacy APP/WhatsApp/SMS deliveries can have different outbox IDs
  -- yet refer to the same report. Bind all received APP IDs, but dedupe side
  -- effects on the exact canonical order/report pair.
  if p_event_id is not null then
    insert into public.care_lis_result_event_ids (event_id, order_id, report_id)
    values (p_event_id, v_id, p_report_id) on conflict (event_id) do nothing;
    if not found then
      select order_id, report_id into v_event_order, v_event_report
      from public.care_lis_result_event_ids where event_id = p_event_id;
      if v_event_order is distinct from v_id or v_event_report is distinct from p_report_id then
        return jsonb_build_object('outcome', 'event_id_conflict');
      end if;
    end if;
  end if;

  insert into public.care_lis_result_approvals (order_id, report_id)
  values (v_id, p_report_id) on conflict (order_id, report_id) do nothing;
  if not found then
    return jsonb_build_object('outcome', 'duplicate', 'bookingId', v_order_number, 'status', v_status);
  end if;

  update public.care_orders set status = 'completed', updated_at = transaction_timestamp() where id = v_id;
  insert into public.care_order_events (order_id, status, actor_id) values (v_id, 'completed', null);
  insert into public.care_notifications (patient_id, title, body)
    values (v_patient, 'تحديث نتيجة الطلب', 'اعتُمدت نتيجة طلبك. افتح التطبيق للاطلاع على حالتها.');
  return jsonb_build_object('outcome', 'applied', 'bookingId', v_order_number, 'status', 'completed');
end;
$$;

revoke all on function public.care_apply_lis_result_approval_v1(text, text, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.care_apply_lis_result_approval_v1(text, text, text, uuid) to service_role;
