create or replace function public.check_hotel_name_available(
  p_name text,
  p_exclude_hotel_id uuid default null
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or (
    not public.is_admin()
    and not exists (
      select 1
      from public.users u
      where u.id = auth.uid()
        and u.role = 'vendor'
        and u.vendor_status = 'approved'
        and u.disabled = false
    )
  ) then
    raise exception 'Only active, approved vendors can check hotel name availability';
  end if;

  return nullif(btrim(p_name), '') is not null
    and not exists (
      select 1
      from public.hotels h
      where lower(btrim(h.name)) = lower(btrim(p_name))
        and (p_exclude_hotel_id is null or h.id <> p_exclude_hotel_id)
    );
end;
$$;

revoke all on function public.check_hotel_name_available(text, uuid) from public;
grant execute on function public.check_hotel_name_available(text, uuid) to authenticated;

create or replace function public.prevent_duplicate_hotel_name()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_name text := lower(btrim(new.name));
begin
  if tg_op = 'UPDATE' and normalized_name = lower(btrim(old.name)) then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtext('hotel-name:' || normalized_name));

  if exists (
    select 1
    from public.hotels h
    where lower(btrim(h.name)) = normalized_name
      and (tg_op = 'INSERT' or h.id <> new.id)
  ) then
    raise exception using
      errcode = '23505',
      message = 'A hotel with this name is already registered. Please use a different property name.';
  end if;

  return new;
end;
$$;

drop trigger if exists hotels_prevent_duplicate_name on public.hotels;
create trigger hotels_prevent_duplicate_name
before insert or update on public.hotels
for each row execute function public.prevent_duplicate_hotel_name();

notify pgrst, 'reload schema';
