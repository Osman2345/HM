delete from public.payouts
where simulated = true
   or booking_id in (
     select id from public.bookings where is_test = true
   );

delete from public.payments
where booking_id in (
  select id from public.bookings where is_test = true
);

delete from public.transactions
where is_test = true
   or booking_id in (
     select id from public.bookings where is_test = true
   );

delete from public.vendor_commission_payments
where is_test = true;

delete from public.bookings
where is_test = true;

alter table public.bookings
  alter column is_test set default false;

alter table public.transactions
  alter column is_test set default false;

alter table public.payouts
  alter column simulated set default false;

notify pgrst, 'reload schema';
