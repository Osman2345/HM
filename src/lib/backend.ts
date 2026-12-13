import { appConfig } from '@/env';
import { supabase } from '@/lib/supabase';

const backendBaseUrl = appConfig.backendUrl.replace(/\/$/, '');
const accountRequestTimeoutMs = 30_000;

export const buildBackendUrl = (path: string) => `${backendBaseUrl}${path.startsWith('/') ? path : `/${path}`}`;

const postBackendJson = async (path: string, body: Record<string, unknown>) => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), accountRequestTimeoutMs);
  let response: Response;
  try {
    response = await fetch(buildBackendUrl(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(
        'The account server did not respond within 30 seconds. Check that it is running, your phone and computer are connected, and EXPO_PUBLIC_BACKEND_URL uses your computer’s current hotspot IP. Allow port 3000 through the firewall, then restart Expo.',
      );
    }
    if (error instanceof TypeError) {
      throw new Error(
        'Cannot reach the account server. Start it with "npm run server". On a phone, set EXPO_PUBLIC_BACKEND_URL in the project .env to your computer’s current hotspot IP (for example, http://192.168.137.1:3000), allow port 3000 through the firewall, and restart Expo.',
      );
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  const responseText = await response.text();
  let payload: { ok?: boolean; error?: string; [key: string]: unknown } | null = null;
  try {
    payload = responseText ? JSON.parse(responseText) : null;
  } catch {
    if (response.status === 404 && path === '/api/auth/signup') {
      throw new Error('The account server is running an older version. Stop it and restart with "npm run server", then try again.');
    }
    throw new Error(`The account server returned an unreadable response (HTTP ${response.status}). Restart it with "npm run server" and try again.`);
  }

  if (!response.ok || !payload?.ok) {
    throw new Error(payload?.error || 'Unable to contact the account service');
  }
  return payload;
};

export const createBackendAccount = async (account: {
  email: string;
  password: string;
  fullName: string;
  role: 'user' | 'vendor';
  businessName?: string;
  phone?: string;
  country?: string;
  postalCode?: string;
  termsVersion?: string;
  paymentPolicyVersion?: string;
  paymentPolicyAgreed?: boolean;
}): Promise<{ userId: string; otpLength: number; expiresInSeconds: number }> => {
  const payload = await postBackendJson('/api/auth/signup', account);
  if (
    typeof payload.userId !== 'string'
    || typeof payload.otpLength !== 'number'
    || !Number.isSafeInteger(payload.otpLength)
    || payload.otpLength < 1
    || typeof payload.expiresInSeconds !== 'number'
    || !Number.isSafeInteger(payload.expiresInSeconds)
    || payload.expiresInSeconds <= 0
  ) {
    throw new Error('The account service returned invalid verification details');
  }
  return {
    userId: payload.userId,
    otpLength: payload.otpLength,
    expiresInSeconds: payload.expiresInSeconds,
  };
};

export const resendBackendSignupOtp = async (
  email: string,
  userId: string,
): Promise<{ verificationType: 'signup' | 'magiclink'; otpLength: number; expiresInSeconds: number }> => {
  const payload = await postBackendJson('/api/auth/resend-signup-otp', { email, userId });
  const verificationType = payload.verificationType;
  if (
    (verificationType === 'signup' || verificationType === 'magiclink')
    && typeof payload.otpLength === 'number'
    && Number.isSafeInteger(payload.otpLength)
    && payload.otpLength > 0
    && typeof payload.expiresInSeconds === 'number'
    && Number.isSafeInteger(payload.expiresInSeconds)
    && payload.expiresInSeconds > 0
  ) {
    return {
      verificationType,
      otpLength: payload.otpLength,
      expiresInSeconds: payload.expiresInSeconds,
    };
  }
  throw new Error('The account service returned invalid verification details');
};

const getAuthorizationHeaders = async (refreshSession = false) => {
  const { data, error } = refreshSession
    ? await supabase.auth.refreshSession()
    : await supabase.auth.getSession();
  if (error) {
    if (refreshSession) {
      throw new Error('Your sign-in session has expired. Sign in again to continue.');
    }
    throw error;
  }
  const session = data.session;
  if (!session) {
    if (!refreshSession) {
      return getAuthorizationHeaders(true);
    }
    throw new Error('Your sign-in session could not be restored. Sign in again to continue.');
  }
  if (
    !refreshSession
    && session.expires_at
    && session.expires_at <= Math.floor(Date.now() / 1000) + 30
  ) {
    return getAuthorizationHeaders(true);
  }
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${data.session.access_token}`,
  };
};

export interface PlatformSettings {
  id: number;
  commission_type: 'percentage' | 'fixed_amount';
  commission_value: number;
  currency: 'SLE';
  updated_at?: string;
}

const requestPlatformSettings = async (
  method: 'GET' | 'PUT',
  body?: Pick<PlatformSettings, 'commission_type' | 'commission_value' | 'currency'>,
): Promise<PlatformSettings> => {
  const response = await fetch(buildBackendUrl(method === 'GET' ? '/api/settings' : '/api/admin/settings'), {
    method,
    headers: method === 'GET' ? undefined : await getAuthorizationHeaders(),
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const payload = await response.json() as { ok?: boolean; settings?: PlatformSettings; error?: string };
  if (!response.ok || !payload.ok || !payload.settings) {
    throw new Error(payload.error || `Unable to ${method === 'GET' ? 'load' : 'save'} platform settings.`);
  }
  return payload.settings;
};

export const loadPlatformSettings = () => requestPlatformSettings('GET');

export const savePlatformSettings = (settings: Pick<PlatformSettings, 'commission_type' | 'commission_value' | 'currency'>) =>
  requestPlatformSettings('PUT', settings);

export const sendVendorDecisionEmail = async (
  vendorId: string,
  status: 'approved' | 'rejected',
): Promise<void> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), accountRequestTimeoutMs);
  let response: Response;

  try {
    response = await fetch(buildBackendUrl('/api/admin/vendors/decision-email'), {
      method: 'POST',
      headers: await getAuthorizationHeaders(),
      body: JSON.stringify({ vendorId, status }),
      signal: controller.signal,
    });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error('The account server did not respond within 30 seconds. The vendor decision was saved; retry sending the email.');
    }
    if (error instanceof TypeError) {
      throw new Error('Cannot reach the account server. The vendor decision was saved; check the server connection and retry sending the email.');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  const responseText = await response.text();
  let payload: { sent?: boolean; error?: string } = {};
  try {
    payload = responseText ? JSON.parse(responseText) as { sent?: boolean; error?: string } : {};
  } catch {
    throw new Error(`The account server returned an unreadable response (HTTP ${response.status}).`);
  }

  if (!response.ok || payload.sent !== true) {
    throw new Error(payload.error || `The account server could not send the decision email (HTTP ${response.status}).`);
  }
};

export const rejectAdminVendor = async (
  vendorId: string,
): Promise<{ emailSent: boolean; emailError: string | null }> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), accountRequestTimeoutMs);
  let response: Response;

  try {
    response = await fetch(buildBackendUrl('/api/admin/vendors/reject'), {
      method: 'POST',
      headers: await getAuthorizationHeaders(),
      body: JSON.stringify({ vendorId }),
      signal: controller.signal,
    });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error('The account server did not respond within 30 seconds. The vendor account may not have been removed; refresh the vendor list before retrying.');
    }
    if (error instanceof TypeError) {
      throw new Error('Cannot reach the account server. Check the server connection, then refresh the vendor list before retrying.');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  const responseText = await response.text();
  let payload: { ok?: boolean; deleted?: boolean; emailSent?: boolean; emailError?: string; error?: string } = {};
  try {
    payload = responseText ? JSON.parse(responseText) as typeof payload : {};
  } catch {
    throw new Error(`The account server returned an unreadable response (HTTP ${response.status}).`);
  }

  if (!response.ok || payload.ok !== true || payload.deleted !== true || typeof payload.emailSent !== 'boolean') {
    throw new Error(payload.error || `The account server could not remove this vendor (HTTP ${response.status}).`);
  }

  return {
    emailSent: payload.emailSent,
    emailError: payload.emailError ?? null,
  };
};

export interface AdminTestFundRelease {
  bookingId: string;
  vendorId: string;
  vendorName: string | null;
  vendorPhone: string | null;
  amount: number;
  isTest: true;
  note: string;
  releasedAt: string;
}

const releaseAdminTestFunds = async (
  path: string,
  body?: Record<string, unknown>,
): Promise<AdminTestFundRelease[]> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), accountRequestTimeoutMs);
  let response: Response;

  try {
    let headers = await getAuthorizationHeaders();
    response = await fetch(buildBackendUrl(path), {
      method: 'PUT',
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
    });
    if (response.status === 401) {
      headers = await getAuthorizationHeaders(true);
      response = await fetch(buildBackendUrl(path), {
        method: 'PUT',
        headers,
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal,
      });
    }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error('The account server did not respond within 30 seconds.');
    }
    if (error instanceof TypeError) {
      throw new Error('Cannot reach the account server. Check that the backend is running and reachable.');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  const responseText = await response.text();
  let payload: {
    ok?: boolean;
    error?: string;
    release?: AdminTestFundRelease;
    releases?: AdminTestFundRelease[];
  } = {};
  try {
    payload = responseText ? JSON.parse(responseText) as typeof payload : {};
  } catch {
    throw new Error(`The account server returned an unreadable response (HTTP ${response.status}).`);
  }
  if (!response.ok || !payload.ok) {
    throw new Error(payload.error || `The account server could not release TEST funds (HTTP ${response.status}).`);
  }
  if (payload.release) return [payload.release];
  return payload.releases ?? [];
};

export const releaseAdminTestBookingFunds = (bookingId: string) =>
  releaseAdminTestFunds(`/api/admin/bookings/${encodeURIComponent(bookingId)}/release`);

export const releaseAllAdminTestBookingFunds = () =>
  releaseAdminTestFunds('/api/admin/bookings/release-all-test');

type PaymentResponse = {
  success?: boolean;
  error?: string;
  simulated?: boolean;
  pin?: string;
  reference?: string;
  authorization_url?: string;
  amount?: number;
  currency?: string;
  status?: string;
  verified?: boolean;
  booking?: PaymentBooking;
  data?: { status?: string; booking?: PaymentBooking };
  [key: string]: unknown;
};

export type PaymentBooking = {
  id: string;
  total_price: number | string | null;
  payment_status: string | null;
  booking_status: string | null;
  hotels?: { name?: string | null } | null;
};

const postPaymentRequest = async (
  path: string,
  body: Record<string, unknown>,
): Promise<PaymentResponse> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  let response: Response;
  try {
    const url = buildBackendUrl(path);
    let headers = await getAuthorizationHeaders();
    response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (response.status === 401) {
      headers = await getAuthorizationHeaders(true);
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error('The payment server did not respond within 15 seconds. Check that it is running and reachable, then try Pay now again.');
    }
    if (error instanceof TypeError) {
      throw new Error(
        'Cannot reach the payment server. Confirm "npm run server" is running and your phone and computer share the same network. Allow port 3000 through the firewall. Expo development mode uses the current Expo host automatically; if you use a custom backend, set EXPO_PUBLIC_BACKEND_URL to its reachable URL and restart Expo. Your booking is saved; return to its details and tap Pay now to retry.',
      );
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  const responseText = await response.text();
  let payload: PaymentResponse;
  try {
    payload = responseText ? JSON.parse(responseText) as PaymentResponse : {};
  } catch {
    throw new Error(`The payment server returned an unreadable response (HTTP ${response.status}).`);
  }

  if (!response.ok) {
    if (response.status === 401) {
      throw new Error('Your sign-in session could not be verified. Sign out and sign in again, then retry payment.');
    }
    throw new Error(payload.error || `The payment server returned HTTP ${response.status}.`);
  }
  return payload;
};

const getPaymentRequest = async (path: string, timeoutMs = 8000): Promise<PaymentResponse> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const url = buildBackendUrl(path);
  let response: Response;
  try {
    let headers = await getAuthorizationHeaders();
    response = await fetch(url, { headers, signal: controller.signal });
    if (response.status === 401) {
      headers = await getAuthorizationHeaders(true);
      response = await fetch(url, { headers, signal: controller.signal });
    }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error('Payment status verification timed out. Refresh to try again.');
    }
    if (error instanceof TypeError) {
      throw new Error('Cannot reach the payment server. Check your connection and try again.');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  const responseText = await response.text();
  let payload: PaymentResponse;
  try {
    payload = responseText ? JSON.parse(responseText) as PaymentResponse : {};
  } catch {
    throw new Error(`The payment server returned an unreadable response (HTTP ${response.status}).`);
  }
  if (!response.ok || !payload.success) {
    throw new Error(payload.error || `Unable to verify payment (HTTP ${response.status}).`);
  }
  return payload;
};

export const createBackendPayment = async ({ bookingId }: { bookingId: string }) => {
  const payload = await postPaymentRequest('/api/payments/create', { bookingId });

  if (!payload.success) {
    throw new Error(payload?.error || 'Unable to initialize payment');
  }

  return payload as {
    success: true;
    simulated?: boolean;
    status?: string;
    pin?: string;
    reference: string;
    mode?: string;
    authorization_url?: string;
    amount: number;
    currency: string;
    payment_code?: string;
    payment_code_id?: string;
  };
};

export const verifyBackendPayment = async (
  reference: string,
  pin?: string,
  testDetails?: { method: 'orange' | 'afri'; phone: string },
) => {
  const payload = await postPaymentRequest('/api/payments/verify', {
    reference,
    ...(pin ? { pin } : {}),
    ...(testDetails ? testDetails : {}),
  });

  if (!payload?.success) {
    throw new Error(payload?.error || 'Unable to verify payment');
  }

  return payload;
};

export const verifyBackendPaymentByGet = async (
  identifier: string,
  bookingId?: string,
  timeoutMs?: number,
) => {
  const query = new URLSearchParams({ reference: identifier });
  if (bookingId) query.set('bookingId', bookingId);
  return getPaymentRequest(`/api/payments/verify?${query.toString()}`, timeoutMs);
};
