create or replace function public.refresh_hotel_review_stats()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  hotel_id_value uuid;
begin
  hotel_id_value = coalesce(new.hotel_id, old.hotel_id);

  update public.hotels
  set rating = (
        select round(coalesce(avg(r.rating), 0), 1)
        from public.reviews r
        where r.hotel_id = hotel_id_value
      ),
      review_count = (
        select count(*)::integer
        from public.reviews r
        where r.hotel_id = hotel_id_value
      )
  where id = hotel_id_value;

  return coalesce(new, old);
end;
$$;

drop trigger if exists refresh_hotel_review_stats on public.reviews;
create trigger refresh_hotel_review_stats
after insert or update of rating or delete on public.reviews
for each row
execute function public.refresh_hotel_review_stats();

update public.hotels h
set rating = (
      select round(coalesce(avg(r.rating), 0), 1)
      from public.reviews r
      where r.hotel_id = h.id
    ),
    review_count = (
      select count(*)::integer
      from public.reviews r
      where r.hotel_id = h.id
    );
