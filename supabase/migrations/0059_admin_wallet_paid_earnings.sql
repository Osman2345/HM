alter table public.withdrawal_requests
  drop constraint if exists withdrawal_requests_status_check;

update public.withdrawal_requests
set status = case
  when status in ('pending', 'approved', 'processing') then 'processing'
  when status in ('rejected', 'failed') then 'failed'
  else 'failed'
end
where status not in ('processing', 'paid', 'failed');

alter table public.withdrawal_requests
  add constraint withdrawal_requests_status_check
  check (status in ('processing', 'paid', 'failed'));

create or replace function public.ensure_paid_booking_transaction(p_booking_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  booking_row public.bookings%rowtype;
  vendor_id uuid;
  commission_kind text;
  commission_setting numeric(12,2);
  commission_value numeric(12,2);
  payout_value numeric(12,2);
begin
  select * into booking_row
  from public.bookings
  where id = p_booking_id
    and payment_status = 'paid';
  if not found then return; end if;

  select h.owner_id into vendor_id
  from public.hotels h
  where h.id = booking_row.hotel_id;
  if vendor_id is null then return; end if;

  select s.commission_type, s.commission_value
  into commission_kind, commission_setting
  from public.platform_settings s
  where s.id = 1;
  commission_kind := coalesce(commission_kind, 'percentage');
  commission_setting := coalesce(commission_setting, 15);

  if commission_kind = 'fixed_amount' then
    commission_value := least(booking_row.total_price, commission_setting);
  else
    commission_value := round(booking_row.total_price * commission_setting / 100, 2);
  end if;
  payout_value := greatest(0, booking_row.total_price - commission_value);

  insert into public.transactions (
    booking_id, vendor_id, hotel_id, total_amount, commission_amount,
    hotel_payout_amount, status, commission_type, commission_value, currency,
    vendor_payout_status
  ) values (
    booking_row.id, vendor_id, booking_row.hotel_id, booking_row.total_price,
    commission_value, payout_value, 'paid', commission_kind, commission_setting,
    'SLE',
    case when booking_row.booking_status = 'checked_out' then 'eligible' else 'pending' end
  )
  on conflict (booking_id) do update
  set
    vendor_id = excluded.vendor_id,
    hotel_id = excluded.hotel_id,
    total_amount = excluded.total_amount,
    commission_amount = excluded.commission_amount,
    hotel_payout_amount = excluded.hotel_payout_amount,
    status = excluded.status,
    commission_type = excluded.commission_type,
    commission_value = excluded.commission_value,
    currency = excluded.currency,
    vendor_payout_status = case
      when public.transactions.vendor_payout_status = 'paid' then 'paid'
      when booking_row.booking_status = 'checked_out' then 'eligible'
      else public.transactions.vendor_payout_status
    end;
end;
$$;

create or replace function public.ensure_paid_booking_transaction_trigger()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.payment_status = 'paid' then
    perform public.ensure_paid_booking_transaction(new.id);
  end if;
  return new;
end;
$$;

drop trigger if exists ensure_paid_booking_wallet_transaction on public.bookings;
create trigger ensure_paid_booking_wallet_transaction
after insert or update of payment_status on public.bookings
for each row
execute function public.ensure_paid_booking_transaction_trigger();

do $$
declare
  paid_booking record;
begin
  for paid_booking in
    select id from public.bookings where payment_status = 'paid'
  loop
    perform public.ensure_paid_booking_transaction(paid_booking.id);
  end loop;
end;
$$;

revoke all on function public.ensure_paid_booking_transaction(uuid) from public, anon, authenticated;
grant execute on function public.ensure_paid_booking_transaction(uuid) to service_role;

drop function if exists public.get_my_wallet_summary();

create function public.get_my_wallet_summary()
returns table (
  earned_balance numeric,
  available_balance numeric,
  withdrawn_total numeric,
  provider text,
  phone_number text
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  account_role public.user_role;
  is_disabled boolean;
  gross_balance numeric(12,2) := 0;
  available_gross_balance numeric(12,2) := 0;
  withdrawn_amount numeric(12,2) := 0;
  paid_amount numeric(12,2) := 0;
  ledger_balance numeric(12,2) := 0;
  booking_balance numeric(12,2) := 0;
  commission_kind text;
  commission_setting numeric(12,2);
  saved_method public.withdrawal_methods%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  select role, disabled into account_role, is_disabled
  from public.users where id = auth.uid();

  if not found or is_disabled is true
    or account_role is null or account_role not in ('admin', 'vendor') then
    raise exception 'A wallet is available only to an active admin or vendor';
  end if;

  if account_role = 'admin' then
    select coalesce(sum(t.commission_amount), 0)::numeric(12,2)
    into ledger_balance
    from public.transactions t
    join public.bookings b on b.id = t.booking_id
    where b.payment_status = 'paid';

    select s.commission_type, s.commission_value
    into commission_kind, commission_setting
    from public.platform_settings s where s.id = 1;
    commission_kind := coalesce(commission_kind, 'percentage');
    commission_setting := coalesce(commission_setting, 15);

    select coalesce(sum(
      case
        when coalesce(b.commission, 0) > 0 then b.commission
        when commission_kind = 'fixed_amount'
          then least(b.total_price, commission_setting)
        else round(b.total_price * commission_setting / 100, 2)
      end
    ), 0)::numeric(12,2)
    into booking_balance
    from public.bookings b
    where b.payment_status = 'paid';

    gross_balance := greatest(ledger_balance, booking_balance);
    available_gross_balance := gross_balance;
  else
    select coalesce(sum(t.hotel_payout_amount), 0)::numeric(12,2)
    into gross_balance
    from public.transactions t
    join public.bookings b on b.id = t.booking_id
    where t.vendor_id = auth.uid() and b.payment_status = 'paid';

    select coalesce(sum(t.hotel_payout_amount), 0)::numeric(12,2)
    into available_gross_balance
    from public.transactions t
    join public.bookings b on b.id = t.booking_id
    where t.vendor_id = auth.uid()
      and t.vendor_payout_status = 'eligible'
      and b.payment_status = 'paid';
  end if;

  select
    coalesce(sum(w.amount) filter (where w.status in ('processing', 'paid')), 0)::numeric(12,2),
    coalesce(sum(w.amount) filter (where w.status = 'paid'), 0)::numeric(12,2)
  into withdrawn_amount, paid_amount
  from public.withdrawal_requests w
  where w.requester_id = auth.uid();

  select * into saved_method
  from public.withdrawal_methods
  where owner_id = auth.uid();

  return query select
    gross_balance,
    greatest(available_gross_balance - withdrawn_amount, 0)::numeric(12,2),
    paid_amount,
    saved_method.provider,
    saved_method.phone_number;
end;
$$;

revoke all on function public.get_my_wallet_summary() from public;
grant execute on function public.get_my_wallet_summary() to authenticated;

notify pgrst, 'reload schema';
