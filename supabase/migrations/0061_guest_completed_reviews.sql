drop policy if exists "reviews own create" on public.reviews;
drop policy if exists "reviews own update delete or admin" on public.reviews;
drop policy if exists "reviews_manage_own_or_admin" on public.reviews;

create policy "reviews own create"
on public.reviews
for insert
with check (
  user_id = auth.uid()
  and exists (
    select 1
    from public.bookings b
    where b.user_id = auth.uid()
      and b.hotel_id = hotel_id
      and b.booking_status in ('completed', 'checked_out')
  )
);

create policy "reviews own update"
on public.reviews
for update
using (user_id = auth.uid() or public.is_admin())
with check (user_id = auth.uid() or public.is_admin());

create policy "reviews own delete or admin"
on public.reviews
for delete
using (user_id = auth.uid() or public.is_admin());
