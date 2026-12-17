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
  saved_method public.withdrawal_methods%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  select role, disabled into account_role, is_disabled
  from public.users
  where id = auth.uid();

  if not found
    or is_disabled is true
    or account_role is null
    or account_role not in ('admin', 'vendor') then
    raise exception 'A wallet is available only to an active admin or vendor';
  end if;

  if account_role = 'admin' then
    select coalesce(sum(t.commission_amount), 0)::numeric(12,2)
    into ledger_balance
    from public.transactions t
    join public.bookings b on b.id = t.booking_id
    where b.payment_status = 'paid';

    select coalesce(sum(b.commission), 0)::numeric(12,2)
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
    where t.vendor_id = auth.uid()
      and b.payment_status = 'paid';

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
