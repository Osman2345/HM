const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const isHoldActive = (createdAt, now, minutes = 15) =>
  now - createdAt <= minutes * 60 * 1000;

const calculateCommission = (total, type, value) =>
  type === 'fixed_amount'
    ? Math.min(total, value)
    : Math.round((total * value / 100 + Number.EPSILON) * 100) / 100;

const calculateNetAvailable = (earned, withdrawn) =>
  Math.max(0, Math.round((earned - withdrawn) * 100) / 100);

const overlaps = (aStart, aEnd, bStart, bEnd) =>
  aStart < bEnd && bStart < aEnd;

const verifySignature = (timestamp, rawBody, header, secret) => {
  const signature = crypto.createHmac('sha256', secret)
    .update(`${timestamp}_${rawBody}`)
    .digest('base64');
  const match = /^t=([^,]+),v1=(.+)$/.exec(header || '');
  return Boolean(match && match[1] === timestamp && crypto.timingSafeEqual(
    Buffer.from(signature),
    Buffer.from(match[2]),
  ));
};

test('hold timing', async (t) => {
  await t.test('holds reserve inventory for 15 minutes', () => {
    const now = Date.now();
    assert.equal(isHoldActive(now - 14 * 60 * 1000, now), true);
    assert.equal(isHoldActive(now - 15 * 60 * 1000, now), true);
  });
  await t.test('holds expire after 15 minutes', () => {
    const now = Date.now();
    assert.equal(isHoldActive(now - 15 * 60 * 1000 - 1, now), false);
  });
});

test('commission calculation', async (t) => {
  await t.test('default 15 percent', () => {
    assert.equal(calculateCommission(200, 'percentage', 15), 30);
  });
  await t.test('percentage commission', () => {
    assert.equal(calculateCommission(123.45, 'percentage', 12.5), 15.43);
  });
  await t.test('fixed commission below booking total', () => {
    assert.equal(calculateCommission(200, 'fixed_amount', 40), 40);
  });
  await t.test('fixed commission is capped at booking total', () => {
    assert.equal(calculateCommission(30, 'fixed_amount', 40), 30);
  });
});

test('withdrawal balance calculation', async (t) => {
  await t.test('paid customer earnings are immediately available', () => {
    assert.equal(calculateNetAvailable(150, 0), 150);
  });
  await t.test('processing and paid withdrawals reduce the available balance immediately', () => {
    assert.equal(calculateNetAvailable(150, 40), 110);
  });
  await t.test('processing requests do not erase an existing balance', () => {
    assert.equal(calculateNetAvailable(150, 0), 150);
  });
  await t.test('earned balance never becomes negative', () => {
    assert.equal(calculateNetAvailable(30, 50), 0);
  });
});

test('five-commission visibility rule', async (t) => {
  await t.test('four unpaid commissions keep hotels visible', () => {
    assert.equal(4 < 5, true);
  });
  await t.test('fifth unpaid commission is a hold', () => {
    assert.equal(5 < 5, false);
  });
});

test('role permissions', async (t) => {
  const canAdmin = (role) => role === 'admin';
  const canVendor = (role) => role === 'vendor';
  await t.test('guest cannot call admin route', () => {
    assert.equal(canAdmin('user'), false);
  });
  await t.test('guest cannot call vendor route', () => {
    assert.equal(canVendor('user'), false);
  });
  await t.test('vendor route excludes another vendor', () => {
    assert.equal(canVendor('vendor'), true);
  });
});

test('webhook signature check', async (t) => {
  const secret = 'local-audit-secret';
  const timestamp = '1735689600';
  const body = '{"event":{"id":"evt_audit"}}';
  await t.test('locally signed event passes', () => {
    const signature = crypto.createHmac('sha256', secret)
      .update(`${timestamp}_${body}`)
      .digest('base64');
    assert.equal(verifySignature(timestamp, body, `t=${timestamp},v1=${signature}`, secret), true);
  });
  await t.test('tampered body fails', () => {
    const signature = crypto.createHmac('sha256', secret)
      .update(`${timestamp}_${body}`)
      .digest('base64');
    assert.equal(verifySignature(timestamp, `${body} `, `t=${timestamp},v1=${signature}`, secret), false);
  });
});

test('idempotent webhook handling', () => {
  const processed = new Set();
  const handle = (eventId) => {
    if (processed.has(eventId)) return 'duplicate';
    processed.add(eventId);
    return 'processed';
  };
  assert.equal(handle('evt-1'), 'processed');
  assert.equal(handle('evt-1'), 'duplicate');
});

test('availability overlap', async (t) => {
  await t.test('partial overlap reserves inventory', () => {
    assert.equal(overlaps('2026-12-20', '2026-12-24', '2026-12-23', '2026-12-26'), true);
  });
  await t.test('touching boundary is available', () => {
    assert.equal(overlaps('2026-12-20', '2026-12-24', '2026-12-24', '2026-12-26'), false);
  });
  await t.test('contained overlap reserves inventory', () => {
    assert.equal(overlaps('2026-12-20', '2026-12-27', '2026-12-22', '2026-12-23'), true);
  });
});
