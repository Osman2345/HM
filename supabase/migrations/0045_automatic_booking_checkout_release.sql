create extension if not exists pg_cron;

alter table public.bookings
  add column if not exists check_in_time time,
  add column if not exists check_out_time time;

create or replace function public.guard_booking_schedule_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  hotel_row public.hotels%rowtype;
  scheduled_time timestamp;
  local_now timestamp := now() at time zone 'Africa/Freetown';
begin
  if old.booking_status is not distinct from new.booking_status then
    return new;
  end if;

  select * into hotel_row
  from public.hotels
  where id = new.hotel_id;

  if new.booking_status = 'checked_out' then
    scheduled_time := new.check_out + coalesce(
      new.check_out_time,
      case
        when hotel_row.check_out_time ~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]$'
          then hotel_row.check_out_time::time
        else time '11:00'
      end
    );
    if scheduled_time > local_now then
      raise exception 'Checkout cannot be confirmed before the scheduled checkout time';
    end if;
  elsif new.booking_status = 'no_show' then
    scheduled_time := new.check_in + coalesce(
      new.check_in_time,
      case
        when hotel_row.check_in_time ~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]$'
          then hotel_row.check_in_time::time
        else time '15:00'
      end
    );
    if scheduled_time > local_now then
      raise exception 'A guest cannot be marked no-show before the scheduled check-in time';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists guard_booking_schedule_status on public.bookings;
create trigger guard_booking_schedule_status
before update of booking_status on public.bookings
for each row execute function public.guard_booking_schedule_status();

create or replace function public.create_booking_with_times(
  p_hotel_id uuid,
  p_room_type text,
  p_check_in date,
  p_check_out date,
  p_guests integer,
  p_rooms integer,
  p_check_in_time text,
  p_check_out_time text,
  p_payment_method text default 'monime'
)
returns public.bookings
language plpgsql
security definer
set search_path = public
as $$
declare
  booking_row public.bookings%rowtype;
  hotel_row public.hotels%rowtype;
  room_row jsonb;
  room_price numeric(12, 2);
  previous_commission numeric(12, 2);
  booking_owner_id uuid;
  standard_checkout_time time;
  revised_total numeric(12, 2);
begin
  if p_check_in_time is null or p_check_in_time !~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]$'
     or p_check_out_time is null or p_check_out_time !~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]$' then
    raise exception 'Enter check-in and check-out times in HH:MM format';
  end if;
  if p_check_in = (now() at time zone 'Africa/Freetown')::date
     and p_check_in_time::time <= (now() at time zone 'Africa/Freetown')::time then
    raise exception 'Check-in time must be later than the current time';
  end if;

  booking_row := public.create_booking(
    p_hotel_id,
    p_room_type,
    p_check_in,
    p_check_out,
    p_guests,
    p_rooms,
    p_payment_method
  );

  select * into hotel_row
  from public.hotels
  where id = booking_row.hotel_id;

  select room.value into room_row
  from jsonb_array_elements(hotel_row.rooms) as room(value)
  where room.value->>'type' = booking_row.room_type
  limit 1;
  room_price := (room_row->>'price_per_night')::numeric(12, 2);
  standard_checkout_time := case
    when hotel_row.check_out_time ~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]$'
      then hotel_row.check_out_time::time
    else time '11:00'
  end;
  revised_total := room_price * (booking_row.check_out - booking_row.check_in) * booking_row.rooms;
  if p_check_out_time::time > standard_checkout_time then
    revised_total := revised_total + 50;
  end if;
  previous_commission := booking_row.commission;
  booking_owner_id := hotel_row.owner_id;

  update public.bookings
  set check_in_time = p_check_in_time::time,
      check_out_time = p_check_out_time::time,
      total_price = revised_total,
      updated_at = now()
  where id = booking_row.id
  returning * into booking_row;

  if booking_row.payment_method = 'pay_at_hotel'
     and booking_row.commission is distinct from previous_commission then
    update public.vendor_wallets
    set commission_due = greatest(commission_due + booking_row.commission - previous_commission, 0),
        updated_at = now()
    where vendor_id = booking_owner_id;
  end if;

  return booking_row;
end;
$$;

revoke all on function public.create_booking_with_times(uuid, text, date, date, integer, integer, text, text, text)
  from public, anon;
grant execute on function public.create_booking_with_times(uuid, text, date, date, integer, integer, text, text, text)
  to authenticated;

create or replace function public.refresh_vendor_payout_eligibility()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.booking_status = 'checked_out'
     and old.booking_status is distinct from 'checked_out'
     and new.payment_method = 'monime'
     and new.payment_status = 'paid'
     and new.checked_out_at <= now() - interval '24 hours' then
    update public.transactions
    set vendor_payout_status = 'eligible',
        released_at = coalesce(released_at, now())
    where booking_id = new.id
      and vendor_payout_status = 'pending';
  end if;
  return new;
end;
$$;

create or replace function public.process_due_booking_checkouts()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  eligible_count integer;
begin
  update public.bookings as booking
  set booking_status = 'checked_out',
      checked_out_at = (
        booking.check_out
        + coalesce(
          booking.check_out_time,
          case
            when hotel.check_out_time ~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]$'
              then hotel.check_out_time::time
            else time '11:00'
          end
        )
      ) at time zone 'Africa/Freetown',
      updated_at = now()
  from public.hotels as hotel
  where hotel.id = booking.hotel_id
    and booking.booking_status = 'confirmed'
    and booking.payment_method = 'monime'
    and booking.payment_status = 'paid'
    and (
      booking.check_out
      + coalesce(
        booking.check_out_time,
        case
          when hotel.check_out_time ~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]$'
            then hotel.check_out_time::time
          else time '11:00'
        end
      )
    ) at time zone 'Africa/Freetown' <= now();

  update public.transactions as txn
  set vendor_payout_status = 'eligible',
      released_at = coalesce(txn.released_at, now())
  from public.bookings as booking
  join public.hotels as hotel on hotel.id = booking.hotel_id
  where txn.booking_id = booking.id
    and booking.booking_status = 'checked_out'
    and booking.payment_method = 'monime'
    and booking.payment_status = 'paid'
    and txn.vendor_payout_status = 'pending'
    and coalesce(
      booking.checked_out_at,
      (
        booking.check_out
        + coalesce(
          booking.check_out_time,
          case
            when hotel.check_out_time ~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]$'
              then hotel.check_out_time::time
            else time '11:00'
          end
        )
      ) at time zone 'Africa/Freetown'
    ) <= now() - interval '24 hours';

  get diagnostics eligible_count = row_count;
  return eligible_count;
end;
$$;

revoke all on function public.process_due_booking_checkouts()
  from public, anon, authenticated;
grant execute on function public.process_due_booking_checkouts()
  to service_role;

do $$
declare
  existing_job_id bigint;
begin
  select jobid into existing_job_id
  from cron.job
  where jobname = 'process-due-booking-checkouts';

  if existing_job_id is not null then
    perform cron.unschedule(existing_job_id);
  end if;

  perform cron.schedule(
    'process-due-booking-checkouts',
    '* * * * *',
    'select public.process_due_booking_checkouts();'
  );
end;
$$;

create or replace function public.get_vendor_booking_contacts(p_booking_ids uuid[])
returns table (
  booking_id uuid,
  guest_name text,
  guest_phone text,
  guest_email text
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  if not exists (
    select 1
    from public.users as vendor
    where vendor.id = auth.uid()
      and vendor.role = 'vendor'
      and vendor.disabled = false
  ) then
    raise exception 'An active vendor account is required';
  end if;

  return query
  select booking.id, coalesce(guest.fullname, guest.email), guest.phone, guest.email
  from public.bookings as booking
  join public.hotels as hotel on hotel.id = booking.hotel_id
  join public.users as guest on guest.id = booking.user_id
  where booking.id = any(coalesce(p_booking_ids, '{}'::uuid[]))
    and hotel.owner_id = auth.uid()
    and (booking.payment_status = 'paid' or booking.booking_status = 'confirmed');
end;
$$;

revoke all on function public.get_vendor_booking_contacts(uuid[])
  from public, anon;
grant execute on function public.get_vendor_booking_contacts(uuid[])
  to authenticated;

notify pgrst, 'reload schema';
