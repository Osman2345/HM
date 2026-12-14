alter table public.vendor_post_comments
  add column if not exists hidden boolean not null default false;

create index if not exists vendor_post_comments_visible_idx
  on public.vendor_post_comments (post_id, created_at)
  where hidden = false;

drop policy if exists "vendor_post_likes_read_shown" on public.vendor_post_likes;
create policy "vendor_post_likes_read_shown_or_owned"
on public.vendor_post_likes for select
using (
  (
    public.is_active_customer(auth.uid())
    and exists (
      select 1 from public.vendor_posts p
      where p.id = vendor_post_likes.post_id
        and p.visibility = 'shown'
    )
  )
  or exists (
    select 1 from public.vendor_posts p
    where p.id = vendor_post_likes.post_id
      and p.vendor_id = auth.uid()
  )
  or public.is_admin()
);

drop policy if exists "vendor_post_comments_read_shown" on public.vendor_post_comments;
create policy "vendor_post_comments_read_visible_or_owned"
on public.vendor_post_comments for select
using (
  (
    hidden = false
    and public.is_active_customer(auth.uid())
    and exists (
      select 1 from public.vendor_posts p
      where p.id = vendor_post_comments.post_id
        and p.visibility = 'shown'
    )
  )
  or exists (
    select 1 from public.vendor_posts p
    where p.id = vendor_post_comments.post_id
      and p.vendor_id = auth.uid()
  )
  or public.is_admin()
);

create policy "vendor_post_comments_update_owned"
on public.vendor_post_comments for update
using (
  public.is_admin()
  or exists (
    select 1 from public.vendor_posts p
    where p.id = vendor_post_comments.post_id
      and p.vendor_id = auth.uid()
  )
)
with check (
  public.is_admin()
  or exists (
    select 1 from public.vendor_posts p
    where p.id = vendor_post_comments.post_id
      and p.vendor_id = auth.uid()
  )
);

create or replace function public.get_my_saved_hotels()
returns table (
  favorite_id uuid,
  hotel_id uuid,
  name text,
  city text,
  country text,
  location text,
  rating numeric,
  cover_image text,
  images text[],
  rooms jsonb
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'Sign in to view saved hotels';
  end if;

  if not public.is_active_user() then
    raise exception 'This account is not allowed to view saved hotels';
  end if;

  return query
  select
    saved.id,
    hotel.id,
    hotel.name,
    hotel.city,
    hotel.country,
    hotel.location,
    hotel.rating,
    hotel.cover_image,
    hotel.images,
    hotel.rooms
  from public.favorites as saved
  join public.hotels as hotel on hotel.id = saved.hotel_id
  where saved.user_id = v_user_id
  order by saved.created_at desc;
end;
$$;

revoke all on function public.get_my_saved_hotels() from public, anon;
grant execute on function public.get_my_saved_hotels() to authenticated;

notify pgrst, 'reload schema';
