create or replace function public.biocare_guest_qa_visit(p_branch text,p_date date,p_period text)
returns jsonb
language plpgsql
stable
security invoker
set search_path=''
as $$
declare
  today date := (pg_catalog.now() at time zone 'Asia/Riyadh')::date;
  branch_name text;
begin
  if p_branch is null or p_date is null or p_period is null then
    return jsonb_build_object('ok',false,'code','MISSING_VISIT');
  end if;
  if p_date < today or p_date > today + 60 then
    return jsonb_build_object('ok',false,'code','DATE_OUT_OF_RANGE');
  end if;
  if p_period not in ('08:00-12:00','12:00-16:00','16:00-20:00','20:00-23:00') then
    return jsonb_build_object('ok',false,'code','INVALID_PERIOD');
  end if;
  if extract(isodow from p_date)=5 and p_period in ('08:00-12:00','12:00-16:00') then
    return jsonb_build_object('ok',false,'code','FRIDAY_MORNING_CLOSED');
  end if;
  if p_date = today and substring(p_period from 7 for 5)::time <= (pg_catalog.now() at time zone 'Asia/Riyadh')::time then
    return jsonb_build_object('ok',false,'code','PERIOD_ENDED');
  end if;
  select name into branch_name from public.care_branches where branch_key=p_branch and active;
  if branch_name is null then
    return jsonb_build_object('ok',false,'code','BRANCH_UNAVAILABLE');
  end if;
  return jsonb_build_object('ok',true,'state','requested','branch',p_branch,'branchName',branch_name,'requestedDate',p_date,'preferredPeriod',p_period);
end
$$;
revoke execute on function public.biocare_guest_qa_visit(text,date,text) from public, anon, authenticated;
grant execute on function public.biocare_guest_qa_visit(text,date,text) to service_role;

alter table public.biocare_guest_qa_reservations add column if not exists requested_period text check (requested_period in ('08:00-12:00','12:00-16:00','16:00-20:00','20:00-23:00'));
