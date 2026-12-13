alter table public.bookings
  alter column is_test set default false;

notify pgrst, 'reload schema';
