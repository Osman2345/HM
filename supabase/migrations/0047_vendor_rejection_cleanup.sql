update public.users as vendor
set vendor_payment_policy_agreed = true,
    vendor_payment_policy_agreed_at = coalesce(
      vendor.vendor_payment_policy_agreed_at,
      nullif(auth_user.raw_user_meta_data->>'vendor_payment_policy_agreed_at', '')::timestamptz,
      auth_user.created_at
    ),
    vendor_payment_policy_version = coalesce(
      vendor.vendor_payment_policy_version,
      nullif(auth_user.raw_user_meta_data->>'vendor_payment_policy_version', '')
    )
from auth.users as auth_user
where vendor.id = auth_user.id
  and vendor.role = 'vendor'
  and (
    coalesce(auth_user.raw_user_meta_data->>'vendor_payment_policy_agreed', 'false') = 'true'
    or vendor.vendor_payment_policy_agreed = true
  )
  and (
    vendor.vendor_payment_policy_agreed = false
    or vendor.vendor_payment_policy_agreed_at is null
    or vendor.vendor_payment_policy_version is null
  );

notify pgrst, 'reload schema';
