alter table public.users
  add column if not exists country text,
  add column if not exists postal_code text;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  is_vendor boolean := coalesce(new.raw_user_meta_data->>'role', 'user') = 'vendor';
begin
  insert into public.usears (
    id, fullname, email, phone, country, postal_code, role, vendor_status,
    business_name, business_description, business_document_url,
    vendor_terms_accepted_at, vendor_terms_version,
    vendor_payment_policy_agreed, vendor_payment_policy_agreed_at, vendor_payment_policy_version
  ) values (
    new.id,
    coalesce(new.raw_user_meta_data->>'fullname', split_part(new.email, '@', 1)),
    new.email,
    case when is_vendor then nullif(new.raw_user_meta_data->>'phone', '') else null end,
    case when is_vendor then nullif(new.raw_user_meta_data->>'country', '') else null end,
    case when is_vendor then nullif(new.raw_user_meta_data->>'postal_code', '') else null end,
    case when is_vendor then 'vendor'::public.user_role else 'user'::public.user_role end,
    case when is_vendor then 'pending' else 'approved' end,
    case when is_vendor then nullif(new.raw_user_meta_data->>'business_name', '') else null end,
    new.raw_user_meta_data->>'business_description',
    new.raw_user_meta_data->>'business_document_url',
    case when is_vendor then nullif(new.raw_user_meta_data->>'vendor_terms_accepted_at', '')::timestamptz else null end,
    case when is_vendor then new.raw_user_meta_data->>'vendor_terms_version' else null end,
    is_vendor and coalesce(new.raw_user_meta_data->>'vendor_payment_policy_agreed', 'false') = 'true',
    case when is_vendor then nullif(new.raw_user_meta_data->>'vendor_payment_policy_agreed_at', '')::timestamptz else null end,
    case when is_vendor then new.raw_user_meta_data->>'vendor_payment_policy_version' else null end
  );
  return new;
end;
$$;

notify pgrst, 'reload schema';
