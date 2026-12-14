alter table public.withdrawal_requests
  drop constraint if exists withdrawal_requests_status_check;

update public.withdrawal_requests
set status = case
  when status in ('pending', 'approved', 'processing') then 'processing'
  when status in ('rejected', 'failed') then 'failed'
  when status = 'paid' then 'paid'
  else 'failed'
end;

alter table public.withdrawal_requests
  add constraint withdrawal_requests_status_check
  check (status in ('processing', 'paid', 'failed'));

update public.withdrawal_methods
set phone_number =
  case
    when regexp_replace(phone_number, '[^0-9]', '', 'g') like '00%' then
      '+' || substr(regexp_replace(phone_number, '[^0-9]', '', 'g'), 3)
    when length(regexp_replace(phone_number, '[^0-9]', '', 'g')) = 9
      and regexp_replace(phone_number, '[^0-9]', '', 'g') like '0%' then
      '+232' || substr(regexp_replace(phone_number, '[^0-9]', '', 'g'), 2)
    when regexp_replace(phone_number, '[^0-9]', '', 'g') like '232%'
      and length(regexp_replace(phone_number, '[^0-9]', '', 'g')) between 11 and 15 then
      '+' || regexp_replace(phone_number, '[^0-9]', '', 'g')
    else
      '+232' || regexp_replace(phone_number, '[^0-9]', '', 'g')
  end,
  updated_at = now();

update public.withdrawal_requests
set phone_number =
  case
    when regexp_replace(phone_number, '[^0-9]', '', 'g') like '00%' then
      '+' || substr(regexp_replace(phone_number, '[^0-9]', '', 'g'), 3)
    when length(regexp_replace(phone_number, '[^0-9]', '', 'g')) = 9
      and regexp_replace(phone_number, '[^0-9]', '', 'g') like '0%' then
      '+232' || substr(regexp_replace(phone_number, '[^0-9]', '', 'g'), 2)
    when regexp_replace(phone_number, '[^0-9]', '', 'g') like '232%'
      and length(regexp_replace(phone_number, '[^0-9]', '', 'g')) between 11 and 15 then
      '+' || regexp_replace(phone_number, '[^0-9]', '', 'g')
    else
      '+232' || regexp_replace(phone_number, '[^0-9]', '', 'g')
  end,
  updated_at = now();

alter table public.withdrawal_methods
  drop constraint if exists withdrawal_methods_phone_number_check;

alter table public.withdrawal_methods
  add constraint withdrawal_methods_phone_number_check
  check (phone_number ~ '^\+[1-9][0-9]{7,14}$');

alter table public.withdrawal_requests
  drop constraint if exists withdrawal_requests_phone_number_check;

alter table public.withdrawal_requests
  add constraint withdrawal_requests_phone_number_check
  check (phone_number ~ '^\+[1-9][0-9]{7,14}$');

create or replace function public.save_withdrawal_method(
  p_provider text,
  p_phone_number text
)
returns public.withdrawal_methods
language plpgsql
security definer
set search_path = public
as $$
declare
  current_role public.user_role;
  is_disabled boolean;
  saved_method public.withdrawal_methods%rowtype;
  phone_digits text := regexp_replace(coalesce(p_phone_number, ''), '[^0-9]', '', 'g');
  normalized_phone text;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  select role, disabled into current_role, is_disabled
  from public.users
  where id = auth.uid();

  if current_role is null
    or current_role not in ('admin', 'vendor')
    or is_disabled is distinct from false then
    raise exception 'An active admin or vendor account is required';
  end if;

  if p_provider not in ('orange_money', 'afri_money') then
    raise exception 'Choose Orange Money or AfriMoney';
  end if;

  if phone_digits like '00%' then
    phone_digits := substr(phone_digits, 3);
  elsif length(phone_digits) = 9 and phone_digits like '0%' then
    phone_digits := '232' || substr(phone_digits, 2);
  elsif phone_digits not like '232%' and length(phone_digits) between 8 and 10 then
    phone_digits := '232' || phone_digits;
  end if;

  normalized_phone := '+' || phone_digits;
  if normalized_phone !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception 'Enter a valid mobile money phone number';
  end if;

  insert into public.withdrawal_methods (owner_id, provider, phone_number)
  values (auth.uid(), p_provider, normalized_phone)
  on conflict (owner_id) do update
    set provider = excluded.provider,
        phone_number = excluded.phone_number,
        updated_at = now()
  returning * into saved_method;

  return saved_method;
end;
$$;

revoke all on function public.save_withdrawal_method(text, text) from public;
grant execute on function public.save_withdrawal_method(text, text) to authenticated;

notify pgrst, 'reload schema';
