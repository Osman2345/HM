create table public.vendor_posts (
  id uuid primary key default gen_random_uuid(),
  vendor_id uuid not null references public.users(id) on delete cascade,
  hotel_id uuid not null references public.hotels(id) on delete cascade,
  vendor_name text not null,
  caption text not null default '' check (char_length(caption) <= 2000),
  image_urls text[] not null,
  image_paths text[] not null,
  visibility text not null default 'shown' check (visibility in ('shown', 'hidden', 'deleted')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint vendor_posts_image_count check (
    cardinality(image_urls) between 1 and 5
    and cardinality(image_paths) = cardinality(image_urls)
  )
);

create index vendor_posts_feed_idx
  on public.vendor_posts (created_at desc)
  where visibility = 'shown';
create index vendor_posts_vendor_idx
  on public.vendor_posts (vendor_id, created_at desc);

create or replace function public.is_approved_vendor(p_vendor_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.users u
    where u.id = p_vendor_id
      and u.role = 'vendor'
      and u.vendor_status = 'approved'
      and u.disabled = false
  );
$$;

create table public.vendor_post_likes (
  post_id uuid not null references public.vendor_posts(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

create index vendor_post_likes_user_idx on public.vendor_post_likes (user_id, post_id);

create table public.vendor_post_comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.vendor_posts(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  author_name text not null,
  comment text not null check (char_length(btrim(comment)) between 1 and 1000),
  created_at timestamptz not null default now()
);

create index vendor_post_comments_post_idx
  on public.vendor_post_comments (post_id, created_at);

create or replace function public.is_active_customer(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.users u
    where u.id = p_user_id
      and u.id = auth.uid()
      and u.role = 'user'
      and u.disabled = false
  );
$$;

create or replace function public.prepare_vendor_post()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  vendor_display_name text;
  hotel_owner uuid;
  hotel_status text;
begin
  select coalesce(nullif(btrim(u.business_name), ''), nullif(btrim(u.fullname), ''), u.email)
    into vendor_display_name
  from public.users u
  where u.id = new.vendor_id
    and u.role = 'vendor'
    and u.vendor_status = 'approved'
    and u.disabled = false;

  if vendor_display_name is null then
    raise exception 'An active approved vendor account is required to manage posts.';
  end if;

  select h.owner_id, h.approval_status
    into hotel_owner, hotel_status
  from public.hotels h
  where h.id = new.hotel_id;

  if hotel_owner is distinct from new.vendor_id
    or (tg_op = 'INSERT' and hotel_status <> 'approved')
    or (tg_op = 'UPDATE' and new.visibility = 'shown' and hotel_status <> 'approved')
  then
    raise exception 'Posts can only be created for your approved hotels.';
  end if;

  new.vendor_name := vendor_display_name;
  new.updated_at := now();
  return new;
end;
$$;

create trigger vendor_posts_prepare
before insert or update on public.vendor_posts
for each row execute function public.prepare_vendor_post();

create or replace function public.prepare_vendor_post_comment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  customer_name text;
begin
  if new.user_id <> auth.uid() then
    raise exception 'You can only comment as the signed-in customer.';
  end if;

  select coalesce(nullif(btrim(u.fullname), ''), u.email)
    into customer_name
  from public.users u
  where u.id = new.user_id
    and u.role = 'user'
    and u.disabled = false;

  if customer_name is null then
    raise exception 'An active customer account is required to comment.';
  end if;

  new.author_name := customer_name;
  return new;
end;
$$;

create trigger vendor_post_comments_prepare
before insert on public.vendor_post_comments
for each row execute function public.prepare_vendor_post_comment();

alter table public.vendor_posts enable row level security;
alter table public.vendor_post_likes enable row level security;
alter table public.vendor_post_comments enable row level security;

create policy "vendor_posts_read_shown_or_owned"
on public.vendor_posts for select
using (
  public.is_admin()
  or vendor_id = auth.uid()
  or (
    public.is_active_customer(auth.uid())
    and
    visibility = 'shown'
    and exists (
      select 1 from public.hotels h
      where h.id = vendor_posts.hotel_id
        and h.approval_status = 'approved'
    )
    and public.is_approved_vendor(vendor_posts.vendor_id)
  )
);

create policy "vendor_posts_insert_own"
on public.vendor_posts for insert
with check (
  vendor_id = auth.uid()
  and public.is_active_user()
  and exists (
    select 1 from public.users u
    where u.id = auth.uid()
      and u.role = 'vendor'
      and u.vendor_status = 'approved'
      and u.disabled = false
  )
);

create policy "vendor_posts_update_own"
on public.vendor_posts for update
using (
  public.is_admin()
  or (
    vendor_id = auth.uid()
    and public.is_active_user()
    and exists (
      select 1 from public.users u
      where u.id = auth.uid()
        and u.role = 'vendor'
        and u.vendor_status = 'approved'
        and u.disabled = false
    )
  )
)
with check (public.is_admin() or vendor_id = auth.uid());

create policy "vendor_posts_delete_own"
on public.vendor_posts for delete
using (public.is_admin() or (vendor_id = auth.uid() and public.is_active_user()));

create policy "vendor_post_likes_read_shown"
on public.vendor_post_likes for select
using (
  public.is_active_customer(auth.uid())
  and
  exists (
    select 1 from public.vendor_posts p
    where p.id = vendor_post_likes.post_id
      and p.visibility = 'shown'
  )
);

create policy "vendor_post_likes_insert_customer"
on public.vendor_post_likes for insert
with check (
  user_id = auth.uid()
  and public.is_active_customer(auth.uid())
  and exists (
    select 1 from public.vendor_posts p
    where p.id = vendor_post_likes.post_id and p.visibility = 'shown'
  )
);

create policy "vendor_post_likes_delete_own"
on public.vendor_post_likes for delete
using (user_id = auth.uid() and public.is_active_user());

create policy "vendor_post_comments_read_shown"
on public.vendor_post_comments for select
using (
  public.is_active_customer(auth.uid())
  and
  exists (
    select 1 from public.vendor_posts p
    where p.id = vendor_post_comments.post_id
      and p.visibility = 'shown'
  )
);

create policy "vendor_post_comments_insert_customer"
on public.vendor_post_comments for insert
with check (
  user_id = auth.uid()
  and public.is_active_customer(auth.uid())
  and exists (
    select 1 from public.vendor_posts p
    where p.id = vendor_post_comments.post_id and p.visibility = 'shown'
  )
);
