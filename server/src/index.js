/* global __dirname, Buffer */
const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const path = require('path');
const dotenv = require('dotenv');
const nodemailer = require('nodemailer');
const { createClient } = require('@supabase/supabase-js');

dotenv.config({ path: path.resolve(__dirname, '..', '.env') });
dotenv.config({ path: path.resolve(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.resolve(__dirname, '..', '..', '.env.local') });

const app = express();
app.get('/', (_req, res) => {
  res.status(200).json({
    message: 'SL STAY API is LIVE - WAIIS 2026!',
    status: 'Ready',
    version: '1.0',
    endpoints: {
      hotels: '/api/hotels',
      bookings: '/api/bookings',
      health: '/api/health',
    },
  });
});

app.get('/api/status', (_req, res) => {
  res.json({ status: 'OK', uptime: process.uptime() });
});

const port = process.env.PORT || 3000;
const { getAIConfig } = require('./config/ai');
const { getRecommendations } = require('./ai-recommendations');
const allowedOrigins = Array.from(new Set([
  'https://sl-stays-frontend.onrender.com',
  ...(process.env.ALLOWED_ORIGINS || 'http://localhost:8081,exp://localhost:8081,http://127.0.0.1:8081')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
]));
const isPrivateDevelopmentOrigin = (origin) => {
  if (process.env.NODE_ENV === 'production') return false;
  try {
    const url = new URL(origin);
    if (!['http:', 'https:'].includes(url.protocol)) return false;
    const host = url.hostname;
    return host === 'localhost'
      || host === '127.0.0.1'
      || /^10(?:\.\d{1,3}){3}$/.test(host)
      || /^192\.168(?:\.\d{1,3}){2}$/.test(host)
      || /^172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}$/.test(host);
  } catch {
    return false;
  }
};

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin) || isPrivateDevelopmentOrigin(origin)) {
        callback(null, true);
        return;
      }

      callback(new Error('Origin not allowed by CORS'));
    },
    credentials: true,
  }),
);

app.use(
  ['/api/payments/monime-webhook', '/api/webhooks/monime'],
  express.raw({ type: 'application/json', limit: '1mb' }),
);
app.use(express.json({ limit: '1mb' }));

const authEmailCooldowns = new Map();
const authEmailCooldownMs = 60_000;
const getAuthOtpExpiresInSeconds = () => {
  const configuredExpiry = Number(process.env.AUTH_OTP_EXPIRES_IN_SECONDS || 3600);
  if (!Number.isSafeInteger(configuredExpiry) || configuredExpiry < 60 || configuredExpiry > 86400) {
    throw new Error('AUTH_OTP_EXPIRES_IN_SECONDS must be between 60 and 86400 and match the Supabase Auth email OTP expiry');
  }
  return configuredExpiry;
};

const getSupabaseAdminClient = () => {
  const { url, serviceRoleKey } = getSupabaseConfig();
  return createClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
};

const createEmailTransporter = (defaultFromName = 'SL Stay') => {
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT || 587);
  const user = process.env.SMTP_USER;
  const password = process.env.SMTP_PASS;

  if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || !user || !password) {
    throw new Error('Configure SMTP_HOST, SMTP_PORT, SMTP_USER, and SMTP_PASS in server/.env');
  }

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: process.env.SMTP_SECURE
      ? process.env.SMTP_SECURE.toLowerCase() === 'true'
      : port === 465,
    auth: { user, pass: password },
  });

  return {
    transporter,
    fromEmail: process.env.SMTP_FROM_EMAIL || user,
    fromName: process.env.SMTP_FROM_NAME || defaultFromName,
  };
};

const sendSignupCode = async ({ email, code }) => {
  const { transporter, fromEmail, fromName } = createEmailTransporter('HM Hotel Vendor Portal');
  await transporter.sendMail({
    from: { name: fromName, address: fromEmail },
    to: email,
    subject: 'Your SL Stay verification code',
    text: `Your SL Stay verification code is ${code}. It expires according to your Supabase Auth OTP settings.`,
    html: `<p>Your SL Stay verification code is:</p><p style="font-size:28px;font-weight:bold;letter-spacing:8px">${code}</p><p>Enter this code in the app to verify your email.</p>`,
  });
};

const escapeHtml = (value) => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

const sendVendorDecisionEmail = async ({ email, name, status }) => {
  const approved = status === 'approved';
  const subject = approved ? 'Your HM vendor account was accepted' : 'Update about your HM vendor application';
  const greeting = name ? `Hello ${name},` : 'Hello,';
  const decision = approved
    ? 'You have been accepted as an HM hotel vendor. You can now log in and list your property.'
    : 'Your vendor account has been rejected. Please try signing up again with valid documents.';
  const { transporter, fromEmail, fromName } = createEmailTransporter();

  await transporter.sendMail({
    from: { name: fromName, address: fromEmail },
    to: email,
    subject,
    text: `${greeting}\n\n${decision}\n\nThank you,\nHM Hotel Vendor Portal`,
    html: `<p>${escapeHtml(greeting)}</p><p>${escapeHtml(decision)}</p><p>Thank you,<br>HM Hotel Vendor Portal</p>`,
  });
};

const emailCooldownRemaining = (email) => {
  const now = Date.now();
  for (const [address, lastSentAt] of authEmailCooldowns) {
    if (now - lastSentAt >= authEmailCooldownMs) {
      authEmailCooldowns.delete(address);
    }
  }
  const lastSentAt = authEmailCooldowns.get(email);
  return lastSentAt ? Math.max(0, authEmailCooldownMs - (now - lastSentAt)) : 0;
};

const sendGeneratedAuthCode = async (email, verificationType, generateLink, cleanupFailedSignup) => {
  const cooldownRemaining = emailCooldownRemaining(email);
  if (cooldownRemaining > 0) {
    return { cooldownRemaining };
  }

  const otpExpiresInSeconds = getAuthOtpExpiresInSeconds();
  const { data, error } = await generateLink();
  if (error) {
    throw error;
  }
  const code = data?.properties?.email_otp;
  if (!code) {
    throw new Error(`Supabase did not return an email OTP for ${verificationType}`);
  }
  const generatedAt = Date.now();
  const expiresAt = generatedAt + otpExpiresInSeconds * 1000;

  authEmailCooldowns.set(email, Date.now());
  try {
    await sendSignupCode({ email, code });
  } catch (error) {
    console.error('Unable to send signup verification email:', error.message);
    if (verificationType === 'signup' && data?.user?.id && cleanupFailedSignup) {
      try {
        const { error: cleanupError } = await cleanupFailedSignup(data.user.id);
        if (cleanupError) {
          console.error('Unable to remove unverified account after email delivery failed:', cleanupError.message);
        }
      } catch (cleanupError) {
        console.error('Unable to remove unverified account after email delivery failed:', cleanupError.message);
      }
    }
    throw new Error(
      verificationType === 'signup'
        ? 'The verification email could not be sent. Check the backend SMTP settings, wait one minute, and try registering again.'
        : 'The verification email could not be resent. Check the backend SMTP settings, wait one minute, and try again.',
    );
  }

  return {
    cooldownRemaining: 0,
    data,
    otpLength: code.length,
    expiresInSeconds: Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)),
  };
};

app.post('/api/auth/signup', async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : '';
  const role = req.body?.role === 'vendor' ? 'vendor' : 'user';
  const businessName = typeof req.body?.businessName === 'string' ? req.body.businessName.trim() : '';
  const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
  const country = typeof req.body?.country === 'string' ? req.body.country.trim() : '';
  const postalCode = typeof req.body?.postalCode === 'string' ? req.body.postalCode.trim() : '';
  const termsVersion = typeof req.body?.termsVersion === 'string' ? req.body.termsVersion : '';
  const paymentPolicyVersion = typeof req.body?.paymentPolicyVersion === 'string' ? req.body.paymentPolicyVersion : '';
  const paymentPolicyAgreed = req.body?.paymentPolicyAgreed === true;
  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    || !fullName
    || password.length < 6
    || !/^\+[1-9]\d{7,14}$/.test(phone)
    || !/^[A-Za-z][A-Za-z .()'-]{1,79}$/.test(country)
  ) {
    return res.status(400).json({ ok: false, error: 'Enter a valid email, full name, phone number, country, and password of at least six characters.' });
  }
  if (
    role === 'vendor'
    && (
      !businessName
      || !/^\+[1-9]\d{7,14}$/.test(phone)
      || !country
      || !/^[a-zA-Z0-9][a-zA-Z0-9 -]{0,19}$/.test(postalCode)
      || !termsVersion
      || !paymentPolicyVersion
      || !paymentPolicyAgreed
    )
  ) {
    return res.status(400).json({ ok: false, error: 'Enter valid vendor contact details and accept the vendor and payment policies.' });
  }

  const cooldownRemaining = emailCooldownRemaining(email);
  if (cooldownRemaining > 0) {
    return res.status(429).json({ ok: false, error: 'Please wait one minute before requesting another verification email.' });
  }

  const userMetadata = {
    fullname: fullName,
    role,
    phone,
    country,
    ...(role === 'vendor'
      ? {
          business_name: businessName,
          postal_code: postalCode,
          vendor_terms_version: termsVersion,
          vendor_terms_accepted_at: new Date().toISOString(),
          vendor_payment_policy_agreed: true,
          vendor_payment_policy_agreed_at: new Date().toISOString(),
          vendor_payment_policy_version: paymentPolicyVersion,
        }
      : {}),
  };

  try {
    const admin = getSupabaseAdminClient();
    const result = await sendGeneratedAuthCode(email, 'signup', () =>
      admin.auth.admin.generateLink({
        type: 'signup',
        email,
        password,
        options: { data: userMetadata },
      }),
      (userId) => admin.auth.admin.deleteUser(userId),
    );
    if (result.cooldownRemaining > 0) {
      return res.status(429).json({ ok: false, error: 'Please wait one minute before requesting another verification email.' });
    }
    return res.status(201).json({
      ok: true,
      message: 'Verification code sent',
      userId: result.data.user.id,
      verificationType: result.data.properties.verification_type,
      otpLength: result.otpLength,
      expiresInSeconds: result.expiresInSeconds,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to create account';
    const duplicateEmail = /already (registered|exists)|user already/i.test(message);
    console.error('Unable to create account:', message);
    return res.status(duplicateEmail ? 409 : 502).json({
      ok: false,
      error: duplicateEmail
        ? 'This email is already registered. Sign in or reset its password instead.'
        : message,
    });
  }
});

app.post('/api/auth/resend-signup-otp', async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const userId = typeof req.body?.userId === 'string' ? req.body.userId : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !userId) {
    return res.status(400).json({ ok: false, error: 'A valid email and registration reference are required.' });
  }
  const cooldownRemaining = emailCooldownRemaining(email);
  if (cooldownRemaining > 0) {
    return res.status(429).json({ ok: false, error: 'Please wait one minute before requesting another verification email.' });
  }

  try {
    const admin = getSupabaseAdminClient();
    const { data: userData, error: userError } = await admin.auth.admin.getUserById(userId);
    if (userError) throw userError;
    const user = userData.user;
    if (!user || user.email?.toLowerCase() !== email) {
      return res.status(404).json({ ok: false, error: 'The pending registration was not found. Please register again.' });
    }
    if (user.email_confirmed_at) {
      return res.status(409).json({ ok: false, error: 'This email is already verified. Please sign in.' });
    }

    const result = await sendGeneratedAuthCode(email, 'magiclink', () =>
      admin.auth.admin.generateLink({ type: 'magiclink', email }),
    );
    if (result.cooldownRemaining > 0) {
      return res.status(429).json({ ok: false, error: 'Please wait one minute before requesting another verification email.' });
    }
    return res.json({
      ok: true,
      message: 'A new verification code was sent',
      verificationType: result.data.properties.verification_type,
      otpLength: result.otpLength,
      expiresInSeconds: result.expiresInSeconds,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to resend the verification code';
    console.error('Unable to resend signup verification email:', message);
    return res.status(502).json({ ok: false, error: message });
  }
});

app.post('/api/admin/vendors/decision-email', async (req, res) => {
  const vendorId = typeof req.body?.vendorId === 'string' ? req.body.vendorId : '';
  const status = req.body?.status;
  if (!vendorId || !['approved', 'rejected'].includes(status)) {
    return res.status(400).json({ ok: false, error: 'A vendor ID and approved/rejected decision are required.' });
  }

  try {
    const adminUser = await authenticateRequest(req);
    if (!adminUser?.id) {
      return res.status(401).json({ ok: false, error: 'Administrator sign-in is required.' });
    }

    const adminRows = await supabaseAdminRequest(
      `users?id=eq.${encodeURIComponent(adminUser.id)}&role=eq.admin&disabled=eq.false&select=id&limit=1`,
    );
    if (!adminRows?.length) {
      return res.status(403).json({ ok: false, error: 'Administrator access is required.' });
    }

    const vendorRows = await supabaseAdminRequest(
      `users?id=eq.${encodeURIComponent(vendorId)}&role=eq.vendor&vendor_status=eq.${status}&select=email,fullname,business_name&limit=1`,
    );
    const vendor = vendorRows?.[0];
    if (!vendor?.email) {
      return res.status(409).json({
        ok: false,
        error: 'The vendor decision was not saved or the vendor email could not be found.',
      });
    }

    await sendVendorDecisionEmail({
      email: vendor.email,
      name: vendor.fullname || vendor.business_name || '',
      status,
    });
    return res.json({ ok: true, sent: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to send the vendor decision email.';
    console.error('Unable to send vendor decision email:', message);
    return res.status(502).json({ ok: false, error: message });
  }
});

const listVendorStoragePaths = async (storage, bucket, folder) => {
  const paths = [];
  let offset = 0;
  const pageSize = 100;

  while (true) {
    const { data, error } = await storage.from(bucket).list(folder, {
      limit: pageSize,
      offset,
    });
    if (error) throw error;

    for (const entry of data ?? []) {
      const path = `${folder}/${entry.name}`;
      if (entry.id === null) {
        paths.push(...await listVendorStoragePaths(storage, bucket, path));
      } else {
        paths.push(path);
      }
    }

    if (!data || data.length < pageSize) break;
    offset += pageSize;
  }

  return paths;
};

const removeVendorStorage = async (admin, vendorId) => {
  for (const bucket of ['vendor-documents', 'hotel-images', 'profile-images']) {
    const paths = await listVendorStoragePaths(admin.storage, bucket, vendorId);
    for (let start = 0; start < paths.length; start += 100) {
      const { error } = await admin.storage.from(bucket).remove(paths.slice(start, start + 100));
      if (error) throw error;
    }
  }
};

app.post('/api/admin/vendors/reject', async (req, res) => {
  const vendorId = typeof req.body?.vendorId === 'string' ? req.body.vendorId : '';
  if (!vendorId) {
    return res.status(400).json({ ok: false, error: 'A vendor ID is required.' });
  }

  try {
    const adminUser = await authenticateRequest(req);
    if (!adminUser?.id) {
      return res.status(401).json({ ok: false, error: 'Administrator sign-in is required.' });
    }

    const adminRows = await supabaseAdminRequest(
      `users?id=eq.${encodeURIComponent(adminUser.id)}&role=eq.admin&disabled=eq.false&select=id&limit=1`,
    );
    if (!adminRows?.length) {
      return res.status(403).json({ ok: false, error: 'Administrator access is required.' });
    }

    const vendorRows = await supabaseAdminRequest(
      `users?id=eq.${encodeURIComponent(vendorId)}&role=eq.vendor&select=id,email,fullname,business_name&limit=1`,
    );
    const vendor = vendorRows?.[0];
    if (!vendor) {
      return res.status(404).json({ ok: false, error: 'Vendor account not found.' });
    }

    const admin = getSupabaseAdminClient();
    await removeVendorStorage(admin, vendorId);

    const { error: deleteError } = await admin.auth.admin.deleteUser(vendorId);
    if (deleteError) throw deleteError;

    const remainingProfiles = await supabaseAdminRequest(
      `users?id=eq.${encodeURIComponent(vendorId)}&select=id&limit=1`,
    );
    if (remainingProfiles?.length) {
      throw new Error('The vendor Auth account was deleted, but its profile data remains in Supabase.');
    }

    let emailSent = false;
    let emailError = null;
    try {
      await sendVendorDecisionEmail({
        email: vendor.email,
        name: vendor.fullname || vendor.business_name || '',
        status: 'rejected',
      });
      emailSent = true;
    } catch (error) {
      emailError = error instanceof Error ? error.message : 'Unable to send the vendor rejection email.';
      console.error('Vendor was deleted but the rejection email could not be sent:', emailError);
    }

    return res.json({ ok: true, deleted: true, emailSent, ...(emailError ? { emailError } : {}) });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to reject and remove this vendor.';
    console.error('Unable to reject and remove vendor:', message);
    return res.status(502).json({ ok: false, error: message });
  }
});

const createResponse = (message, data = {}) => ({ ok: true, message, ...data });

app.get('/api/ai/status', (_req, res) => {
  const { isConfigured, model } = getAIConfig();
  return res.json({
    apiKeyConfigured: isConfigured,
    model,
    competition: 'WAIIS 2026 Build',
  });
});

app.post('/api/ai/recommend', async (req, res) => {
  const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
  const userLanguage = req.body?.userLanguage ?? 'en';
  if (!query) {
    return res.status(400).json({ error: 'Query required' });
  }
  if (!['en', 'fr', 'es'].includes(userLanguage)) {
    return res.status(400).json({ error: 'userLanguage must be en, fr, or es.' });
  }
  if (query.length > 500) {
    return res.status(400).json({ error: 'Query must be 500 characters or fewer.' });
  }

  try {
    return res.json(await getRecommendations(query, userLanguage));
  } catch (error) {
    if (error?.code === 'HOTEL_DATABASE_NOT_CONFIGURED') {
      return res.status(503).json({
        error: 'Hotel search database not configured',
        recommendations: [],
      });
    }
    console.error('Unable to generate hotel recommendations.', {
      code: error?.code,
      message: error?.message,
    });
    return res.status(502).json({
      error: 'AI search is temporarily unavailable.',
      recommendations: [],
    });
  }
});

const getSupabaseConfig = () => {
  const url = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRoleKey) {
    throw new Error('SUPABASE_URL and SUPABASE_SECRET_KEY are required for booking payments');
  }
  return { url: url.replace(/\/$/, ''), serviceRoleKey };
};

const getSupabaseAuthApiKey = () => {
  const apiKey = process.env.SUPABASE_ANON_KEY || process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  if (!apiKey) {
    throw new Error('SUPABASE_ANON_KEY is required to verify signed-in users');
  }
  return apiKey;
};

const supabaseAdminRequest = async (resource, { method = 'GET', body, prefer } = {}) => {
  const { url, serviceRoleKey } = getSupabaseConfig();
  const response = await fetch(`${url}/rest/v1/${resource}`, {
    method,
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      'Content-Type': 'application/json',
      ...(prefer ? { Prefer: prefer } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const responseText = await response.text();
  const payload = responseText ? JSON.parse(responseText) : null;
  if (!response.ok) {
    if (payload?.message === 'Unregistered API key') {
      throw new Error(
        'Supabase rejected the backend API key as unregistered. Set SUPABASE_SECRET_KEY in server/.env to an enabled secret key from the same project as SUPABASE_URL, then restart the backend.',
      );
    }
    if (/exp claim timestamp check failed|jwt expired/i.test(payload?.message || '')) {
      throw new Error(
        'The Supabase backend key has expired. Update SUPABASE_SECRET_KEY in server/.env with a current sb_secret_ key from the same Supabase project, remove any expired legacy SUPABASE_SERVICE_ROLE_KEY fallback, and restart the backend.',
      );
    }
    throw new Error(payload?.message || payload?.hint || 'Supabase request failed');
  }
  return payload;
};

const authenticateRequest = async (req) => {
  const authorization = req.headers.authorization;
  const accessToken = authorization?.startsWith('Bearer ') ? authorization.slice(7) : '';
  if (!accessToken) {
    return null;
  }

  const { url } = getSupabaseConfig();
  const response = await fetch(`${url}/auth/v1/user`, {
    headers: {
      apikey: getSupabaseAuthApiKey(),
      Authorization: `Bearer ${accessToken}`,
    },
  });
  if (!response.ok) {
    return null;
  }
  return response.json();
};

app.get('/api/hotels', async (req, res) => {
  const requestedLimit = Number(req.query.limit ?? 30);
  if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100) {
    return res.status(400).json({ error: 'limit must be an integer between 1 and 100' });
  }

  try {
    const { data, error } = await getSupabaseAdminClient().rpc('search_hotels', {
      p_limit: requestedLimit,
      p_offset: 0,
      p_sort: 'featured',
    });
    if (error) throw error;

    return res.json({ hotels: data ?? [] });
  } catch (error) {
    console.error('Unable to fetch approved hotels:', error);
    return res.status(503).json({ error: 'Hotel service is temporarily unavailable' });
  }
});

app.get('/api/bookings', async (req, res) => {
  try {
    const user = await authenticateRequest(req);
    if (!user?.id) {
      return res.status(401).json({ error: 'A valid Bearer token is required' });
    }

    const { data, error } = await getSupabaseAdminClient()
      .from('bookings')
      .select('id, hotel_id, booking_status, payment_status, payment_method, voucher_code, total_price, check_in, check_out, created_at, hotels(name, city)')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw error;

    return res.json({ bookings: data ?? [] });
  } catch (error) {
    console.error('Unable to fetch user bookings:', error);
    return res.status(503).json({ error: 'Booking service is temporarily unavailable' });
  }
});

const getOwnedBooking = async (bookingId, userId) => {
  if (typeof bookingId !== 'string' || !bookingId || typeof userId !== 'string' || !userId) {
    return null;
  }

  const rows = await supabaseAdminRequest(
    `bookings?id=eq.${encodeURIComponent(bookingId)}&user_id=eq.${encodeURIComponent(userId)}&select=id,user_id,hotel_id,total_price,payment_status,booking_status,payment_method,created_at,is_test,hotels(name)&limit=1`,
  );
  return rows?.[0] ?? null;
};

const reconcileBookingAfterMonimePayment = async (bookingId) => {
  const rows = await supabaseAdminRequest(
    `bookings?id=eq.${encodeURIComponent(bookingId)}&payment_method=eq.monime&select=id,payment_status,booking_status&limit=1`,
  );
  const booking = rows?.[0];
  if (!booking) {
    throw new Error('Booking for Monime payment was not found');
  }
  if (booking.payment_status === 'paid' && booking.booking_status !== 'pending') {
    try {
      await supabaseAdminRequest('rpc/ensure_paid_booking_transaction', {
        method: 'POST',
        body: { p_booking_id: bookingId },
      });
    } catch (error) {
      console.error('Could not backfill paid booking transaction:', error);
    }
    return;
  }

  const body = {
    payment_status: 'paid',
    ...(booking.booking_status === 'pending' ? { booking_status: 'confirmed' } : {}),
  };
  const updated = await supabaseAdminRequest(
    `bookings?id=eq.${encodeURIComponent(bookingId)}&payment_method=eq.monime`,
    {
      method: 'PATCH',
      body,
      prefer: 'return=representation',
    },
  );
  if (!updated?.length) {
    throw new Error('Booking could not be updated after Monime confirmed payment');
  }
  try {
    await supabaseAdminRequest('rpc/ensure_paid_booking_transaction', {
      method: 'POST',
      body: { p_booking_id: bookingId },
    });
  } catch (error) {
    console.error('Could not backfill paid booking transaction:', error);
  }
};

const getPaymentByReference = async (reference) => {
  const rows = await supabaseAdminRequest(
    `payments?provider_reference=eq.${encodeURIComponent(reference)}&select=id,booking_id,amount,status,provider_reference,provider_session_id,payment_method&limit=1`,
  );
  return rows?.[0] ?? null;
};

const getPaymentBySessionId = async (sessionId) => {
  const rows = await supabaseAdminRequest(
    `payments?provider_session_id=eq.${encodeURIComponent(sessionId)}&select=id,booking_id,amount,status,provider_reference,provider_session_id,payment_method&limit=1`,
  );
  return rows?.[0] ?? null;
};

const getPaymentForVerification = async (identifier) => {
  const byReference = await getPaymentByReference(identifier);
  if (byReference) return byReference;

  const bySessionId = await getPaymentBySessionId(identifier);
  if (bySessionId) return bySessionId;

  const rows = await supabaseAdminRequest(
    `payments?id=eq.${encodeURIComponent(identifier)}&select=id,booking_id,amount,status,provider_reference,provider_session_id,payment_method&limit=1`,
  );
  return rows?.[0] ?? null;
};

const getMonimeCheckoutState = async (payment) => {
  if (!payment.provider_session_id) {
    throw new Error('Monime payment session is not available for verification yet');
  }

  const { mode, currency } = getMonimeConfig();
  if (mode === 'TEST') {
    const monimePayload = await monimeRequest(
      `payment-codes/${encodeURIComponent(payment.provider_session_id)}`,
    );
    const paymentCode = monimePayload?.result;
    if (paymentCode?.id !== payment.provider_session_id) {
      throw new Error('Monime payment code did not match this payment');
    }
    if (paymentCode.reference !== payment.provider_reference) {
      throw new Error('Monime payment reference did not match this booking');
    }
    const providerStatus = String(paymentCode.status ?? '').toLowerCase();
    const codeAmount = paymentCode.amount;
    if (
      String(codeAmount?.currency ?? '').toUpperCase() !== currency
      || Number(codeAmount?.value) !== Math.round(Number(payment.amount) * 100)
    ) {
      throw new Error('Monime payment code amount or currency is invalid');
    }
    if (providerStatus === 'completed') return { paymentStatus: 'paid', providerStatus };
    if (['cancelled', 'expired'].includes(providerStatus)) return { paymentStatus: 'failed', providerStatus };
    if (!['pending', 'processing'].includes(providerStatus)) {
      throw new Error(`Unsupported Monime payment code status: ${providerStatus || 'unknown'}`);
    }
    return { paymentStatus: 'pending', providerStatus };
  }

  const monimePayload = await monimeRequest(
    `checkout-sessions/${encodeURIComponent(payment.provider_session_id)}`,
  );
  const checkoutSession = monimePayload?.result;
  if (checkoutSession?.id !== payment.provider_session_id) {
    throw new Error('Monime checkout session did not match this payment');
  }
  if (checkoutSession.reference !== payment.provider_reference) {
    throw new Error('Monime payment reference did not match this booking');
  }

  const providerStatus = String(checkoutSession.status ?? '').toLowerCase();
  let paymentStatus = 'pending';
  if (providerStatus === 'completed') {
    const lineItems = checkoutSession.lineItems?.data;
    if (!Array.isArray(lineItems) || lineItems.length === 0) {
      throw new Error('Monime checkout did not return verifiable line items');
    }

    const { currency } = getMonimeConfig();
    let verifiedAmount = 0;
    for (const item of lineItems) {
      const value = Number(item?.price?.value);
      const quantity = Number(item?.quantity ?? 1);
      const itemCurrency = String(item?.price?.currency ?? '').toUpperCase();
      if (
        !Number.isSafeInteger(value) ||
        value <= 0 ||
        !Number.isSafeInteger(quantity) ||
        quantity <= 0 ||
        itemCurrency !== currency
      ) {
        throw new Error('Monime checkout amount or currency is invalid');
      }
      verifiedAmount += value * quantity;
    }

    if (verifiedAmount !== Math.round(Number(payment.amount) * 100)) {
      throw new Error('Verified Monime amount does not match the booking total');
    }
    paymentStatus = 'paid';
  } else if (providerStatus === 'cancelled' || providerStatus === 'expired') {
    paymentStatus = 'failed';
  } else if (!['pending', 'processing'].includes(providerStatus)) {
    throw new Error(`Unsupported Monime checkout status: ${providerStatus || 'unknown'}`);
  }

  return { paymentStatus, providerStatus };
};

const verifyMonimeWebhookSignature = (rawBody, signatureHeader, secret) => {
  if (!Buffer.isBuffer(rawBody) || typeof signatureHeader !== 'string' || !secret) {
    return false;
  }

  const signatureParts = new Map();
  for (const part of signatureHeader.split(',')) {
    const separatorIndex = part.indexOf('=');
    if (separatorIndex > 0) {
      signatureParts.set(part.slice(0, separatorIndex).trim(), part.slice(separatorIndex + 1).trim());
    }
  }

  const timestamp = signatureParts.get('t');
  const providedSignature = signatureParts.get('v1');
  if (!timestamp || !/^\d+$/.test(timestamp) || !providedSignature) {
    return false;
  }

  const timestampSeconds = Number(timestamp);
  if (!Number.isSafeInteger(timestampSeconds) || Math.abs(Date.now() / 1000 - timestampSeconds) > 300) {
    return false;
  }

  const expectedSignature = crypto
    .createHmac('sha256', secret)
    .update(`${timestampSeconds}_${rawBody.toString('utf8')}`)
    .digest('base64');
  const expected = Buffer.from(expectedSignature, 'utf8');
  const provided = Buffer.from(providedSignature, 'utf8');
  return expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
};

const updateProviderSessionId = async (reference, sessionId) => {
  const rows = await supabaseAdminRequest(
    `payments?provider_reference=eq.${encodeURIComponent(reference)}&provider_session_id=is.null`,
    {
      method: 'PATCH',
      body: { provider_session_id: sessionId },
      prefer: 'return=representation',
    },
  );
  if (!rows?.length) {
    throw new Error('Monime checkout session could not be linked to the payment');
  }
  return rows[0];
};

const updatePaymentStatus = async (reference, status, testDetails) => {
  const payment = await getPaymentByReference(reference);
  if (!payment) {
    throw new Error('Payment record was not found');
  }

  if (payment.status === 'paid' && status !== 'paid') {
    return payment;
  }

  const statusGuard = status === 'paid' ? '' : '&status=neq.paid';
  const rows = await supabaseAdminRequest(
    `payments?id=eq.${encodeURIComponent(payment.id)}${statusGuard}`,
    {
      method: 'PATCH',
      body: {
        status,
        ...(testDetails ? {
          test_payment_method: testDetails.method,
          test_phone_number: testDetails.phone,
        } : {}),
      },
      prefer: 'return=representation',
    },
  );
  if (!rows?.length && status !== 'paid') {
    const latestPayment = await getPaymentByReference(reference);
    if (latestPayment?.status === 'paid') {
      return latestPayment;
    }
  }
  if (!rows?.length) {
    throw new Error('Payment status could not be updated');
  }

  return rows[0];
};

const getMonimeConfig = () => {
  const mode = String(process.env.MONIME_MODE || '').trim().toUpperCase();
  if (mode !== 'LIVE') {
    throw new Error('MONIME_MODE must be LIVE. Test and simulated payments are disabled.');
  }
  const accessToken = process.env.MONIME_ACCESS_TOKEN;
  const spaceId = process.env.MONIME_SPACE_ID;
  if (!accessToken || !spaceId) {
    throw new Error('MONIME_ACCESS_TOKEN and MONIME_SPACE_ID are required for Monime payments');
  }
  const isTestToken = accessToken.startsWith('mon_test_');
  if ((mode === 'TEST' && !isTestToken) || (mode === 'LIVE' && isTestToken)) {
    throw new Error(`MONIME_MODE=${mode} does not match the configured Monime access token`);
  }
  if (!/^spc-/.test(spaceId)) {
    throw new Error('MONIME_SPACE_ID must be a Monime Space ID beginning with spc-');
  }
  return {
    accessToken,
    spaceId,
    mode,
    currency: String(process.env.MONIME_CURRENCY || 'SLE').toUpperCase(),
    version: process.env.MONIME_API_VERSION || 'caph.2025-08-23',
  };
};

const monimeRequest = async (resource, { method = 'GET', body, idempotencyKey } = {}) => {
  const { accessToken, spaceId, version } = getMonimeConfig();
  const response = await fetch(`https://api.monime.io/v1/${resource}`, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Monime-Space-Id': spaceId,
      'Monime-Version': version,
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const responseText = await response.text();
  let payload;
  try {
    payload = responseText ? JSON.parse(responseText) : null;
  } catch (_error) {
    throw new Error(`Monime returned an invalid response (${response.status})`);
  }
  if (!response.ok) {
    const providerMessage = payload?.message || payload?.error?.message;
    throw new Error(providerMessage || `Monime request failed (${response.status})`);
  }
  return payload;
};

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'hotel-management-backend',
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/health', (_req, res) => {
  try {
    const { mode } = getMonimeConfig();
    return res.json({
      ok: true,
      status: 'ready',
      provider: 'monime',
      mode,
      testMode: mode === 'TEST',
    });
  } catch (error) {
    console.error('Monime configuration health check failed:', error);
    return res.status(503).json({
      ok: false,
      status: 'configuration_error',
      provider: 'monime',
      error: error instanceof Error ? error.message : 'Monime configuration is invalid',
    });
  }
});

const handleMonimePaymentReturn = (req, res) => {
  const { reference, bookingId, status } = req.query;
  if (
    typeof reference !== 'string'
    || typeof bookingId !== 'string'
    || !/^[0-9a-f-]{36}$/i.test(reference)
    || !/^[0-9a-f-]{36}$/i.test(bookingId)
    || !['success', 'cancelled'].includes(status)
  ) {
    return res.status(400).send('Invalid payment return details');
  }

  const callbackBase = process.env.PAYMENT_CALLBACK_URL;
  if (!callbackBase) {
    return res.status(503).send('Payment return URL is not configured');
  }
  let appUrl;
  try {
    appUrl = new URL('/payment-success', callbackBase);
  } catch (_error) {
    return res.status(500).send('Payment return URL is invalid');
  }
  appUrl.searchParams.set('reference', reference);
  appUrl.searchParams.set('bookingId', bookingId);
  appUrl.searchParams.set('status', status);
  return res.redirect(302, appUrl.toString());
};

app.get('/api/payments/return', handleMonimePaymentReturn);
app.post('/api/payments/return', handleMonimePaymentReturn);

const getPlatformSettings = async () => {
  const rows = await supabaseAdminRequest(
    'platform_settings?id=eq.1&select=id,commission_type,commission_value,currency,updated_at&limit=1',
  );
  return rows?.[0] ?? {
    id: 1,
    commission_type: 'percentage',
    commission_value: 15,
    currency: 'SLE',
  };
};

const requireAdmin = async (req, res) => {
  const user = await authenticateRequest(req);
  if (!user?.id) {
    res.status(401).json({ ok: false, error: 'Sign in is required.' });
    return false;
  }
  const rows = await supabaseAdminRequest(
    `users?id=eq.${encodeURIComponent(user.id)}&role=eq.admin&disabled=eq.false&select=id&limit=1`,
  );
  if (!rows?.length) {
    res.status(403).json({ ok: false, error: 'Administrator access is required.' });
    return false;
  }
  return user.id;
};

app.get('/api/settings', async (_req, res) => {
  try {
    const settings = await getPlatformSettings();
    return res.json({ ok: true, settings });
  } catch (error) {
    console.error('Unable to load platform settings:', error);
    return res.status(500).json({ ok: false, error: 'Unable to load platform settings.' });
  }
});

app.put('/api/admin/settings', async (req, res) => {
  try {
    const adminId = await requireAdmin(req, res);
    if (!adminId) return;

    const commissionType = req.body?.commission_type;
    const commissionValue = Number(req.body?.commission_value);
    const currency = req.body?.currency;
    if (!['percentage', 'fixed_amount'].includes(commissionType)) {
      return res.status(400).json({ ok: false, error: 'Choose percentage or fixed amount.' });
    }
    if (!Number.isFinite(commissionValue) || commissionValue < 0) {
      return res.status(400).json({ ok: false, error: 'Enter a valid commission value.' });
    }
    if (commissionType === 'percentage' && (commissionValue < 5 || commissionValue > 30)) {
      return res.status(400).json({ ok: false, error: 'Percentage commission must be between 5% and 30%.' });
    }
    if (commissionType === 'fixed_amount' && commissionValue > 1_000_000_000) {
      return res.status(400).json({ ok: false, error: 'Fixed commission exceeds the allowed amount.' });
    }
    if (currency !== 'SLE') {
      return res.status(400).json({ ok: false, error: 'Only Sierra Leonean leones (SLE) are available for bookings.' });
    }

    const rows = await supabaseAdminRequest('platform_settings?on_conflict=id', {
      method: 'POST',
      body: {
        id: 1,
        commission_type: commissionType,
        commission_value: commissionValue,
        currency,
        updated_by: adminId,
      },
      prefer: 'resolution=merge-duplicates,return=representation',
    });
    return res.json({ ok: true, settings: rows?.[0] ?? await getPlatformSettings() });
  } catch (error) {
    console.error('Unable to update platform settings:', error);
    return res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Unable to update platform settings.' });
  }
});

app.put('/api/admin/bookings/release-all-test', async (req, res) => {
  try {
    const adminId = await requireAdmin(req, res);
    if (!adminId) return;

    const releases = await supabaseAdminRequest(
      'rpc/admin_release_all_pending_test_booking_funds',
      { method: 'POST', body: {} },
    );
    return res.json({ ok: true, releases: Array.isArray(releases) ? releases : [] });
  } catch (error) {
    console.error('Unable to release pending TEST booking funds:', error);
    return res.status(500).json({
      ok: false,
      error: error instanceof Error ? error.message : 'Unable to release pending TEST booking funds.',
    });
  }
});

app.put('/api/admin/bookings/:id/release', async (req, res) => {
  const bookingId = typeof req.params.id === 'string' ? req.params.id : '';
  if (!/^[0-9a-f-]{36}$/i.test(bookingId)) {
    return res.status(400).json({ ok: false, error: 'A valid booking ID is required.' });
  }

  try {
    const adminId = await requireAdmin(req, res);
    if (!adminId) return;

    const release = await supabaseAdminRequest(
      'rpc/admin_release_test_booking_funds',
      { method: 'POST', body: { p_booking_id: bookingId } },
    );
    return res.json({ ok: true, release });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to release TEST booking funds.';
    console.error('Unable to release TEST booking funds:', message);
    if (message.includes('Already released')) {
      return res.status(409).json({ ok: false, error: 'Already released' });
    }
    if (
      message.includes('Only TEST bookings')
      || message.includes('Complete the TEST payment')
      || message.includes('No pending vendor earnings')
      || message.includes('Cancelled or no-show bookings')
    ) {
      return res.status(409).json({ ok: false, error: message });
    }
    return res.status(500).json({ ok: false, error: message });
  }
});

const escapePdfText = (value) => value
  .replaceAll('\\', '\\\\')
  .replaceAll('(', '\\(')
  .replaceAll(')', '\\)')
  .replace(/[^\x20-\x7E]/g, '?');

const wrapPdfText = (value, maxLength = 88) => {
  const words = value.split(/\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    const nextLine = line ? `${line} ${word}` : word;
    if (nextLine.length > maxLength && line) {
      lines.push(line);
      line = word;
    } else {
      line = nextLine;
    }
  }
  if (line) lines.push(line);
  return lines;
};

const buildVendorTermsAndPoliciesPdf = () => {
  const total = 1_000_000;
  const contentLines = [
    { text: 'SL Stay Vendor Terms and Policies', font: 'F2', size: 19, gap: 10 },
    { text: 'Partner onboarding, marketplace standards, commission, and payout guide', font: 'F1', size: 10, gap: 20 },
    { text: '1. Vendor registration and approval', font: 'F2', size: 12, gap: 6 },
    { text: 'Complete the vendor application with your business name, contact name, country, phone number, postal or ZIP code, business email, and password. Provide accurate information that you are authorized to submit.', font: 'F1', size: 10 },
    { text: 'Verify your email using the code sent to your inbox. After verification, submit the requested identity, property, and business documents. These include a National ID or passport, a hotel or property document, and government business registration or licence documents.', font: 'F1', size: 10 },
    { text: 'SL Stay reviews vendor applications and documents. Your account or property may remain pending during review; you may list and publish a property after vendor approval. SL Stay may request clarification or reject an application that is incomplete, inaccurate, or does not meet these policies.', font: 'F1', size: 10, gap: 15 },
    { text: '2. Vendor and listing standards', font: 'F2', size: 12, gap: 6 },
    { text: 'Provide genuine business and contact details, and keep them current. Submit valid documents and cooperate with verification.', font: 'F1', size: 10 },
    { text: 'Describe your accommodation honestly. Keep photos, prices, room availability, amenities, policies, and check-in information accurate and up to date. Do not impersonate another property or mislead guests.', font: 'F1', size: 10 },
    { text: 'Keep availability current, respond to booking requests promptly, and honor confirmed reservations. Communicate changes or cancellations honestly and as early as possible.', font: 'F1', size: 10 },
    { text: 'Treat guests fairly, follow applicable laws, do not discriminate or use fake reviews, and protect guest personal and payment information.', font: 'F1', size: 10 },
    { text: 'Keep reservations and payments on SL Stay. Guest and vendor contact details are protected before a booking is paid or confirmed. On-platform bookings remain recorded and eligible for platform support.', font: 'F1', size: 10, gap: 15 },
    { text: '3. Booking commission', font: 'F2', size: 12, gap: 6 },
    { text: 'The administrator sets the platform commission as a percentage or a fixed fee. The applicable rate or fee is shown before the guest completes payment. If the rate changes, the rate displayed at payment applies to that booking.', font: 'F1', size: 10 },
    { text: 'Commission is recorded only for paid bookings. A percentage commission is calculated from the booking total. A fixed fee is deducted from the booking total, up to the amount of that total.', font: 'F1', size: 10 },
    { text: `Example only: at a 15% commission, a SLE ${total.toLocaleString('en-US')} paid booking has a SLE 150,000 commission and a SLE 850,000 vendor share. This is an illustration, not a quoted rate; the rate or fee shown for each booking determines the actual amounts.`, font: 'F1', size: 10, gap: 15 },
    { text: '4. Payouts', font: 'F2', size: 12, gap: 6 },
    { text: 'After the guest checks out, the vendor share becomes eligible for payout. Transfers are processed manually. Earnings and withdrawal availability are shown in your vendor dashboard. A booking that is not paid does not earn a commission or payout under this policy.', font: 'F1', size: 10, gap: 15 },
    { text: 'By continuing with vendor registration, you confirm that the information you provide is accurate and that you have read and agree to these Terms and Policies. These policies do not replace laws, permits, or licences that apply to your business.', font: 'F1', size: 10 },
  ];

  const pages = [[]];
  let y = 744;
  for (const line of contentLines) {
    const wrapped = wrapPdfText(line.text);
    const lineHeight = line.size === 19 ? 24 : line.size === 12 ? 18 : 15;
    const requiredHeight = wrapped.length * lineHeight + (line.gap ?? 0);
    if (y - requiredHeight < 54 && pages[pages.length - 1].length > 0) {
      pages.push([]);
      y = 744;
    }

    for (const text of wrapped) {
      if (y - lineHeight < 54) {
        pages.push([]);
        y = 744;
      }
      pages[pages.length - 1].push(`BT /${line.font} ${line.size} Tf 54 ${y} Td (${escapePdfText(text)}) Tj ET`);
      y -= lineHeight;
    }
    y -= line.gap ?? 0;
  }

  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
  ];
  const pageObjectIds = [];
  pages.forEach((commands) => {
    const pageObjectId = objects.length + 1;
    const contentObjectId = pageObjectId + 1;
    const stream = `${commands.join('\n')}\n`;
    pageObjectIds.push(`${pageObjectId} 0 R`);
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjectId} 0 R >>`,
      `<< /Length ${Buffer.byteLength(stream, 'ascii')} >>\nstream\n${stream}endstream`,
    );
  });
  objects[1] = `<< /Type /Pages /Kids [${pageObjectIds.join(' ')}] /Count ${pages.length} >>`;

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf, 'ascii'));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  offsets.slice(1).forEach((offset) => { pdf += `${String(offset).padStart(10, '0')} 00000 n \n`; });
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(pdf, 'ascii');
};

app.get([
  '/docs/vendor-terms-and-policies.pdf',
  '/docs/vendor-commission-policy.pdf',
  '/docs/vendor-payment-system.pdf',
], (_req, res) => {
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': 'inline; filename="vendor-terms-and-policies.pdf"',
    'Cache-Control': 'no-store',
  });
  return res.send(buildVendorTermsAndPoliciesPdf());
});

app.post('/api/payments/create', async (req, res) => {
  try {
    const user = await authenticateRequest(req);
    if (!user?.id) {
      return res.status(401).json({ ok: false, error: 'Sign in is required to initialize payment' });
    }

    const bookingId = typeof req.body?.bookingId === 'string' ? req.body.bookingId : '';
    const booking = bookingId ? await getOwnedBooking(bookingId, user.id) : null;
    if (!booking) {
      return res.status(404).json({ ok: false, error: 'Booking was not found for this account' });
    }
    if (booking.payment_status === 'paid') {
      return res.status(409).json({ ok: false, error: 'This booking has already been paid' });
    }
    if (booking.payment_method !== 'monime') {
      return res.status(409).json({ ok: false, error: 'This booking is set to pay at the hotel.' });
    }
    if (booking.payment_status === 'failed' || booking.payment_status === 'refunded') {
      return res.status(409).json({ ok: false, error: 'This booking hold was released after payment failed. Create a new booking to check availability again.' });
    }
    if (booking.booking_status === 'cancelled') {
      return res.status(409).json({ ok: false, error: 'This booking was cancelled. Create a new booking to continue.' });
    }
    if (['completed', 'checked_out', 'no_show'].includes(booking.booking_status)) {
      return res.status(409).json({ ok: false, error: 'Payment is not available because this booking is already completed or closed.' });
    }

    const bookingCreatedAt = Date.parse(booking.created_at);
    if (!Number.isFinite(bookingCreatedAt) || Date.now() >= bookingCreatedAt + 15 * 60 * 1000) {
      return res.status(409).json({ ok: false, error: 'This room hold has expired. Create a new booking to check current availability.' });
    }

    const amount = Number(booking.total_price);
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ ok: false, error: 'Booking amount must be greater than zero' });
    }

    const provider = 'monime';
    const { currency, mode } = getMonimeConfig();
    const reference = crypto.randomUUID();
    let authorizationUrl;

    if (currency !== 'SLE') {
      return res.status(500).json({ ok: false, error: 'Monime Checkout currently requires MONIME_CURRENCY=SLE' });
    }

    if (booking.is_test !== (mode === 'TEST')) {
      const updatedBookings = await supabaseAdminRequest(
        `bookings?id=eq.${encodeURIComponent(booking.id)}&user_id=eq.${encodeURIComponent(user.id)}&payment_status=neq.paid`,
        {
          method: 'PATCH',
          body: { is_test: mode === 'TEST' },
          prefer: 'return=representation',
        },
      );
      if (!updatedBookings?.length) {
        return res.status(409).json({ ok: false, error: 'Booking payment state changed. Refresh and try again.' });
      }
    }

    await supabaseAdminRequest('payments', {
      method: 'POST',
      body: {
        booking_id: booking.id,
        amount,
        status: 'pending',
        payment_method: 'monime',
        provider_reference: reference,
      },
      prefer: 'return=minimal',
    });

    try {
      const callbackBase = process.env.PAYMENT_CALLBACK_URL;
      if (!callbackBase) {
        throw new Error('Set PAYMENT_CALLBACK_URL to the public HTTPS frontend URL before accepting Monime payments');
      }
      let callbackEndpoint;
      try {
        callbackEndpoint = new URL(callbackBase);
      } catch (_error) {
        throw new Error('PAYMENT_CALLBACK_URL must be a valid public HTTPS URL');
      }
      if (callbackEndpoint.protocol !== 'https:') {
        throw new Error('PAYMENT_CALLBACK_URL must use HTTPS');
      }
      const callbackUrl = (status) => {
        const url = new URL('/payment-success', callbackEndpoint);
        url.searchParams.set('reference', reference);
        url.searchParams.set('bookingId', booking.id);
        url.searchParams.set('status', status);
        return url.toString();
      };
      if (mode === 'TEST') {
        const codeResponse = await monimeRequest('payment-codes', {
          method: 'POST',
          idempotencyKey: reference,
          body: {
            mode: 'one_time',
            name: `Hotel booking ${booking.id.slice(0, 8)}`,
            enable: true,
            duration: '15m',
            reference,
            amount: {
              currency,
              value: Math.round(amount * 100),
            },
            metadata: {
              bookingId: booking.id,
              environment: 'test',
            },
          },
        });
        const paymentCode = codeResponse?.result;
        if (typeof paymentCode?.id !== 'string' || typeof paymentCode?.ussdCode !== 'string') {
          throw new Error('Monime did not return a test payment code');
        }
        await updateProviderSessionId(reference, paymentCode.id);
        return res.status(201).json(
          createResponse('Monime test payment code initialized', {
            success: true,
            amount,
            currency,
            bookingId: booking.id,
            reference,
            provider,
            mode,
            payment_code: paymentCode.ussdCode,
            payment_code_id: paymentCode.id,
          }),
        );
      }

      const sessionResponse = await monimeRequest('checkout-sessions', {
        method: 'POST',
        idempotencyKey: reference,
        body: {
          name: `Hotel booking ${booking.id.slice(0, 8)}`,
          description: `Payment for booking ${booking.id}`,
          reference,
          callbackState: reference,
          successUrl: callbackUrl('success'),
          cancelUrl: callbackUrl('cancelled'),
          paymentOptions: {
            card: { disable: false },
            momo: { disable: false },
          },
          lineItems: [
            {
              type: 'custom',
              name: 'Hotel stay',
              description: `Booking ${booking.id}`,
              reference: booking.id,
              price: {
                currency,
                value: Math.round(amount * 100),
              },
              quantity: 1,
            },
          ],
        },
      });
      const checkoutSession = sessionResponse?.result;
      if (
        typeof checkoutSession?.id !== 'string' ||
        typeof checkoutSession?.redirectUrl !== 'string' ||
        !checkoutSession.redirectUrl
      ) {
        throw new Error('Monime did not return a checkout URL and session ID');
      }

      await updateProviderSessionId(reference, checkoutSession.id);
      authorizationUrl = checkoutSession.redirectUrl;
    } catch (error) {
      try {
        await updatePaymentStatus(reference, 'failed');
      } catch (statusError) {
        console.error('Unable to mark failed Monime initialization:', statusError);
      }
      throw error;
    }

    return res.status(201).json(
      createResponse('Monime checkout initialized', {
        success: true,
        amount,
        currency,
        bookingId: booking.id,
        reference,
        provider,
        mode: getMonimeConfig().mode,
        authorization_url: authorizationUrl,
      }),
    );

  } catch (error) {
    console.error('Unable to initialize payment:', error);
    return res.status(500).json({
      ok: false,
      error: error instanceof Error ? error.message : 'Unable to initialize payment',
    });
  }
});

const handlePaymentVerification = async (req, res) => {
  const source = req.method === 'GET' ? req.query : req.body;
  const identifier = [
    source?.reference,
    source?.paymentReference,
    source?.payment_reference,
    source?.transactionId,
    source?.transaction_id,
    source?.paymentId,
    source?.payment_id,
    source?.sessionId,
    source?.session_id,
  ].find((value) => typeof value === 'string' && value.trim());
  const requestedBookingId = [source?.bookingId, source?.booking_id]
    .find((value) => typeof value === 'string' && value.trim());

  if (!identifier) {
    return res.status(400).json({ ok: false, error: 'A payment reference or ID is required' });
  }

  let user;
  let payment;
  let booking;
  try {
    user = await authenticateRequest(req);
    if (!user?.id) {
      return res.status(401).json({ ok: false, error: 'Sign in is required to verify payment' });
    }
    payment = await getPaymentForVerification(identifier);
    if (!payment) {
      return res.status(404).json({ ok: false, error: 'Payment reference was not found' });
    }
    if (requestedBookingId && requestedBookingId !== payment.booking_id) {
      return res.status(403).json({ ok: false, error: 'Payment does not match the supplied booking' });
    }
    booking = await getOwnedBooking(payment.booking_id, user.id);
    if (!booking) {
      return res.status(403).json({ ok: false, error: 'This payment does not belong to your account' });
    }
  } catch (error) {
    console.error('Unable to load payment:', error);
    return res.status(500).json({
      ok: false,
      error: error instanceof Error ? error.message : 'Unable to load payment',
    });
  }

  if (payment.payment_method !== 'monime') {
    return res.status(400).json({ ok: false, error: 'Unsupported payment provider for this transaction' });
  }

  try {
    const { mode, currency } = getMonimeConfig();
    let paymentStatus = payment.status;
    let providerStatus = payment.status;

    if (payment.status !== 'paid') {
      const providerState = await getMonimeCheckoutState(payment);
      paymentStatus = providerState.paymentStatus;
      providerStatus = providerState.providerStatus;

      if (paymentStatus === 'paid' && mode === 'TEST') {
        await supabaseAdminRequest('rpc/mark_monime_test_payment_paid', {
          method: 'POST',
          body: { p_reference: payment.provider_reference },
        });
      } else if (paymentStatus !== 'pending' && paymentStatus !== payment.status) {
        await updatePaymentStatus(payment.provider_reference, paymentStatus);
      }
    }

    if (paymentStatus === 'paid') {
      await reconcileBookingAfterMonimePayment(payment.booking_id);
    }

    const updatedBooking = await getOwnedBooking(payment.booking_id, user.id);
    const updatedPayment = await getPaymentByReference(payment.provider_reference);
    const status = updatedPayment?.status === 'paid' || paymentStatus === 'paid'
      ? 'success'
      : updatedPayment?.status ?? paymentStatus;

    return res.json(
      createResponse('Monime payment status verified', {
        success: true,
        verified: status === 'success',
        booking: updatedBooking,
        data: {
          reference: payment.provider_reference,
          status,
          providerStatus,
          mode,
          amount: Math.round(Number(payment.amount) * 100),
          currency,
          booking: updatedBooking,
        },
      }),
    );
  } catch (error) {
    console.error('Unable to verify Monime payment:', error);
    return res.status(502).json({
      ok: false,
      error: error instanceof Error ? error.message : 'Monime verification request failed',
    });
  }
};

app.get('/api/payments/verify', handlePaymentVerification);
app.post('/api/payments/verify', handlePaymentVerification);

const handleMonimeWebhook = async (req, res) => {
  let mode;
  try {
    ({ mode } = getMonimeConfig());
  } catch (error) {
    console.error('Unable to determine Monime mode for webhook:', error);
    return res.status(500).json({ ok: false, error: 'Monime payment mode is not configured correctly' });
  }
  if (mode === 'TEST') {
    return res.status(200).json({ ok: true, received: true, ignored: true, reason: 'test_mode_verification' });
  }

  const webhookSecret = process.env.MONIME_WEBHOOK_SECRET;
  const rawBody = req.body;
  if (!webhookSecret) {
    return res.status(503).json({ ok: false, error: 'MONIME_WEBHOOK_SECRET is not configured' });
  }
  if (!Buffer.isBuffer(rawBody)) {
    return res.status(400).json({ ok: false, error: 'Monime webhook body must be raw JSON' });
  }
  if (!verifyMonimeWebhookSignature(rawBody, req.headers['monime-signature'], webhookSecret)) {
    return res.status(401).json({ ok: false, error: 'Invalid Monime webhook signature' });
  }

  let event;
  try {
    event = JSON.parse(rawBody.toString('utf8'));
  } catch (_error) {
    return res.status(400).json({ ok: false, error: 'Malformed Monime webhook payload' });
  }

  const eventName = typeof event.event?.name === 'string' ? event.event.name : '';
  if (!eventName.startsWith('checkout_session.')) {
    return res.status(200).json({ ok: true, received: true, ignored: true });
  }

  const sessionId = typeof event.data?.id === 'string'
    ? event.data.id
    : typeof event.object?.id === 'string'
      ? event.object.id
      : '';
  if (!sessionId || (event.object?.type && event.object.type !== 'checkout_session')) {
    return res.status(400).json({ ok: false, error: 'Monime checkout session ID is missing or invalid' });
  }

  try {
    const payment = await getPaymentBySessionId(sessionId);
    if (!payment) {
      return res.status(503).json({ ok: false, error: 'Payment for this Monime checkout session is not linked yet' });
    }

    const { paymentStatus } = await getMonimeCheckoutState(payment);
    const eventRequiresTerminalState = eventName === 'checkout_session.completed'
      ? paymentStatus !== 'paid'
      : ['checkout_session.cancelled', 'checkout_session.expired'].includes(eventName) && paymentStatus === 'pending';
    if (eventRequiresTerminalState) {
      return res.status(503).json({ ok: false, error: 'Monime has not finalized this checkout session yet' });
    }
    if (paymentStatus !== 'pending' && payment.status !== paymentStatus) {
      await updatePaymentStatus(payment.provider_reference, paymentStatus);
    }
    if (paymentStatus === 'paid') {
      await reconcileBookingAfterMonimePayment(payment.booking_id);
    }

    return res.status(200).json({
      ok: true,
      received: true,
      event: eventName,
      paymentType: 'booking',
    });
  } catch (error) {
    console.error('Unable to process Monime webhook:', error);
    return res.status(500).json({
      ok: false,
      error: error instanceof Error ? error.message : 'Unable to process Monime webhook',
    });
  }
};

app.post(['/api/payments/monime-webhook', '/api/webhooks/monime'], handleMonimeWebhook);

app.get('/api/wallet/summary', async (req, res) => {
  try {
    const user = await authenticateRequest(req);
    if (!user?.id) {
      return res.status(401).json({ ok: false, error: 'A valid sign-in session is required.' });
    }

    const profiles = await supabaseAdminRequest(
      `users?id=eq.${encodeURIComponent(user.id)}&select=role,disabled&limit=1`,
    );
    const profile = profiles?.[0];
    if (!profile || profile.disabled === true || !['admin', 'vendor'].includes(profile.role)) {
      return res.status(403).json({ ok: false, error: 'Only active admin and vendor accounts can view their wallet.' });
    }

    const paidBookings = await supabaseAdminRequest(
      'bookings?payment_status=eq.paid&is_test=eq.false&select=id,hotel_id,total_price,commission',
    );
    const paidBookingIds = new Set((paidBookings ?? []).map((booking) => booking.id));
    let earnedBalance = 0;
    let availableBalance = 0;

    if (profile.role === 'admin') {
      const transactions = await supabaseAdminRequest(
        'transactions?is_test=eq.false&select=commission_amount,booking_id',
      );
      const ledgerCommission = (transactions ?? [])
        .filter((transaction) => paidBookingIds.has(transaction.booking_id))
        .reduce((sum, transaction) => sum + Number(transaction.commission_amount || 0), 0);
      const settings = await getPlatformSettings();
      const calculatedCommission = (paidBookings ?? []).reduce((sum, booking) => {
        const total = Number(booking.total_price || 0);
        const storedCommission = Number(booking.commission || 0);
        if (storedCommission > 0) return sum + storedCommission;
        if (settings.commission_type === 'fixed_amount') {
          return sum + Math.min(total, Number(settings.commission_value || 0));
        }
        return sum + Math.round((total * Number(settings.commission_value || 15)) / 100 * 100) / 100;
      }, 0);
      earnedBalance = Math.max(ledgerCommission, calculatedCommission);
      availableBalance = earnedBalance;
    } else {
      const transactions = await supabaseAdminRequest(
        `transactions?vendor_id=eq.${encodeURIComponent(user.id)}&is_test=eq.false&select=hotel_payout_amount,booking_id,vendor_payout_status`,
      );
      const liveTransactions = (transactions ?? [])
        .filter((transaction) => paidBookingIds.has(transaction.booking_id));
      earnedBalance = liveTransactions.reduce(
        (sum, transaction) => sum + Number(transaction.hotel_payout_amount || 0),
        0,
      );
      availableBalance = liveTransactions
        .filter((transaction) => ['eligible', 'paid'].includes(transaction.vendor_payout_status))
        .reduce((sum, transaction) => sum + Number(transaction.hotel_payout_amount || 0), 0);
    }

    const withdrawalRows = await supabaseAdminRequest(
      `withdrawal_requests?requester_id=eq.${encodeURIComponent(user.id)}&status=in.(processing,paid)&select=amount`,
    );
    const withdrawnInSystem = (withdrawalRows ?? [])
      .reduce((sum, withdrawal) => sum + Number(withdrawal.amount || 0), 0);
    const paidWithdrawalRows = await supabaseAdminRequest(
      `withdrawal_requests?requester_id=eq.${encodeURIComponent(user.id)}&status=in.(processing,paid)&select=amount`,
    );
    const withdrawnTotal = (paidWithdrawalRows ?? [])
      .reduce((sum, withdrawal) => sum + Number(withdrawal.amount || 0), 0);

    const methods = await supabaseAdminRequest(
      `withdrawal_methods?owner_id=eq.${encodeURIComponent(user.id)}&select=provider,phone_number&limit=1`,
    );
    const method = methods?.[0] ?? null;
    const netAvailable = Math.max(
      0,
      Math.round((availableBalance - withdrawnInSystem) * 100) / 100,
    );

    return res.json({
      ok: true,
      wallet: {
        earned_balance: Math.round(earnedBalance * 100) / 100,
        available_balance: netAvailable,
        withdrawn_total: Math.round(withdrawnTotal * 100) / 100,
        provider: method?.provider ?? null,
        phone_number: method?.phone_number ?? null,
      },
    });
  } catch (error) {
    console.error('Unable to load wallet summary:', error);
    return res.status(502).json({
      ok: false,
      error: error instanceof Error ? error.message : 'Unable to load your wallet.',
    });
  }
});

app.post('/api/withdrawals/execute', async (req, res) => {
  try {
    const user = await authenticateRequest(req);
    if (!user?.id) {
      return res.status(401).json({ ok: false, error: 'A valid sign-in session is required.' });
    }

    const rawAmount = Number(req.body?.amount);
    const amount = Number.isFinite(rawAmount) ? Math.round(rawAmount * 100) / 100 : 0;
    if (!Number.isFinite(rawAmount) || rawAmount <= 0 || rawAmount !== amount) {
      return res.status(400).json({ ok: false, error: 'Enter a valid withdrawal amount.' });
    }

    const profiles = await supabaseAdminRequest(
      `users?id=eq.${encodeURIComponent(user.id)}&select=role,disabled&limit=1`,
    );
    const profile = profiles?.[0];
    if (!profile || profile.disabled === true || !['admin', 'vendor'].includes(profile.role)) {
      return res.status(403).json({ ok: false, error: 'Only active admin and vendor accounts can withdraw.' });
    }

    const methods = await supabaseAdminRequest(
      `withdrawal_methods?owner_id=eq.${encodeURIComponent(user.id)}&select=provider,phone_number&limit=1`,
    );
    const method = methods?.[0];
    if (!method) {
      return res.status(400).json({ ok: false, error: 'Add a withdrawal method before withdrawing.' });
    }
    let phoneDigits = String(method.phone_number || '').replace(/\D/g, '');
    if (phoneDigits.startsWith('00')) phoneDigits = phoneDigits.slice(2);
    else if (phoneDigits.length === 9 && phoneDigits.startsWith('0')) phoneDigits = `232${phoneDigits.slice(1)}`;
    else if (!phoneDigits.startsWith('232') && phoneDigits.length >= 8 && phoneDigits.length <= 10) {
      phoneDigits = `232${phoneDigits}`;
    }
    const normalizedPhone = `+${phoneDigits}`;
    if (!/^\+[1-9]\d{7,14}$/.test(normalizedPhone)) {
      return res.status(400).json({ ok: false, error: 'The saved mobile-money number is invalid. Update it using digits only.' });
    }

    const paidBookings = await supabaseAdminRequest(
      'bookings?payment_status=eq.paid&is_test=eq.false&select=id,total_price,commission',
    );
    const paidBookingIds = new Set((paidBookings ?? []).map((booking) => booking.id));
    let availableBalance = 0;

    if (profile.role === 'admin') {
      const transactions = await supabaseAdminRequest(
        'transactions?is_test=eq.false&select=commission_amount,booking_id',
      );
      const ledgerCommission = (transactions ?? [])
        .filter((transaction) => paidBookingIds.has(transaction.booking_id))
        .reduce((sum, transaction) => sum + Number(transaction.commission_amount || 0), 0);
      const settings = await getPlatformSettings();
      const calculatedCommission = (paidBookings ?? []).reduce((sum, booking) => {
        const total = Number(booking.total_price || 0);
        const storedCommission = Number(booking.commission || 0);
        if (storedCommission > 0) return sum + storedCommission;
        if (settings.commission_type === 'fixed_amount') {
          return sum + Math.min(total, Number(settings.commission_value || 0));
        }
        return sum + Math.round((total * Number(settings.commission_value || 15)) / 100 * 100) / 100;
      }, 0);
      availableBalance = Math.max(ledgerCommission, calculatedCommission);
    } else {
      const transactions = await supabaseAdminRequest(
        `transactions?vendor_id=eq.${encodeURIComponent(user.id)}&vendor_payout_status=in.(eligible,paid)&is_test=eq.false&select=hotel_payout_amount,booking_id`,
      );
      availableBalance = (transactions ?? [])
        .filter((transaction) => paidBookingIds.has(transaction.booking_id))
        .reduce((sum, transaction) => sum + Number(transaction.hotel_payout_amount || 0), 0);
    }

    const withdrawalRows = await supabaseAdminRequest(
      `withdrawal_requests?requester_id=eq.${encodeURIComponent(user.id)}&status=in.(processing,paid)&select=amount`,
    );
    const withdrawnInSystem = (withdrawalRows ?? [])
      .reduce((sum, withdrawal) => sum + Number(withdrawal.amount || 0), 0);
    const netAvailable = Math.max(
      0,
      Math.round((availableBalance - withdrawnInSystem) * 100) / 100,
    );
    if (amount > netAvailable) {
      return res.status(400).json({
        ok: false,
        error: `Withdrawal amount exceeds your available balance of ${netAvailable.toFixed(2)} SLE.`,
      });
    }

    const [reservation] = await supabaseAdminRequest('withdrawal_requests', {
      method: 'POST',
      prefer: 'return=representation',
      body: {
        requester_id: user.id,
        requester_role: profile.role,
        amount,
        currency: 'SLE',
        provider: method.provider,
        phone_number: method.phone_number,
        status: 'processing',
        admin_note: 'Payout submission in progress',
        reviewed_by: null,
        reviewed_at: null,
        paid_at: null,
      },
    });
    if (!reservation?.id) {
      throw new Error('Unable to reserve the withdrawal balance.');
    }

    const providerId = method.provider === 'orange_money' ? 'm17' : 'm18';
    let payout;
    try {
      const payoutResponse = await monimeRequest('payouts', {
        method: 'POST',
        idempotencyKey: crypto.randomUUID(),
        body: {
          amount: {
            currency: 'SLE',
            value: Math.round(amount * 100),
          },
          destination: {
            type: 'momo',
            providerId,
            phoneNumber: normalizedPhone,
          },
          metadata: {
            purpose: 'SL Stay wallet withdrawal',
            requesterId: user.id,
            withdrawalRequestId: reservation.id,
          },
        },
      });
      payout = payoutResponse?.result;
      if (!payout?.id) {
        throw new Error('Monime did not return a payout confirmation.');
      }
    } catch (payoutError) {
      await supabaseAdminRequest(
        `withdrawal_requests?id=eq.${encodeURIComponent(reservation.id)}`,
        {
          method: 'PATCH',
          prefer: 'return=minimal',
          body: {
            status: 'failed',
            admin_note: payoutError instanceof Error ? payoutError.message : 'Monime payout failed.',
            reviewed_at: new Date().toISOString(),
            paid_at: null,
          },
        },
      );
      throw payoutError;
    }

    const payoutStatus = String(payout.status || '').toLowerCase();
    const status = ['completed', 'success', 'succeeded', 'paid'].includes(payoutStatus)
      ? 'paid'
      : payoutStatus === 'failed'
        ? 'failed'
        : 'processing';
    const now = new Date().toISOString();
    await supabaseAdminRequest(
      `withdrawal_requests?id=eq.${encodeURIComponent(reservation.id)}`,
      {
        method: 'PATCH',
        prefer: 'return=minimal',
        body: {
          status,
          admin_note: payoutStatus === 'failed'
            ? String(payout.failureDetail?.message || 'Monime payout failed.')
            : `Monime payout ${payout.id}`,
          reviewed_at: status === 'failed' ? now : null,
          paid_at: status === 'paid' ? now : null,
        },
      },
    );

    return res.json({
      ok: true,
      status,
      payoutId: payout.id,
      amount,
    });
  } catch (error) {
    console.error('Unable to execute withdrawal:', error);
    return res.status(502).json({
      ok: false,
      error: error instanceof Error ? error.message : 'The mobile-money payout could not be processed.',
    });
  }
});

if (require.main === module) {
  app.listen(port, '0.0.0.0', () => {
    console.log(`Hotel backend listening on port ${port} on all network interfaces`);
  });
}

module.exports = app;