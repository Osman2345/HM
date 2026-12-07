create table if not exists public.record_archives (
  user_id uuid not null references public.users(id) on delete cascade,
  record_type text not null check (record_type in ('notification', 'customer_booking', 'vendor_booking', 'admin_booking', 'payout')),
  record_id uuid not null,
  archived_at timestamptz not null default now(),
  primary key (user_id, record_type, record_id)
);

alter table public.record_archives enable row level security;

drop policy if exists "record_archives_manage_own" on public.record_archives;
create policy "record_archives_manage_own" on public.record_archives
for all
using (user_id = auth.uid())
with check (user_id = auth.uid());

notify pgrst, 'reload schema';
