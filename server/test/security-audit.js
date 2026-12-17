const base = 'http://localhost:3000';

const cases = [
  ['missing token', '/api/bookings', { method: 'GET' }],
  ['expired token', '/api/admin/settings', {
    method: 'PUT',
    headers: { Authorization: 'Bearer expired.invalid.token', 'Content-Type': 'application/json' },
    body: '{}',
  }],
  ['guest admin', '/api/admin/vendors/reject', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  }],
  ['guest withdraw', '/api/withdrawals/execute', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  }],
  ['sql login', '/api/auth/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: "x' OR 1=1 --@test.invalid",
      password: 'x',
      fullName: 'x',
      role: 'user',
      phone: '+23200000000',
      country: 'Sierra Leone',
    }),
  }],
  ['sql search', '/api/hotels?q=%27%20OR%201%3D1--', { method: 'GET' }],
  ['sql booking', '/api/payments/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bookingId: "x' OR 1=1 --" }),
  }],
  ['script text', '/api/auth/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'invalid-script',
      password: 'x',
      fullName: '<script>alert(1)</script>',
      role: 'user',
      phone: 'bad',
      country: 'bad',
    }),
  }],
  ['withdraw above balance', '/api/withdrawals/execute', {
    method: 'POST',
    headers: { Authorization: 'Bearer expired.invalid.token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount: 999999999 }),
  }],
];

(async () => {
  for (const [name, path, init] of cases) {
    try {
      const response = await fetch(base + path, init);
      const text = (await response.text()).slice(0, 180).replace(/\s+/g, ' ');
      console.log(JSON.stringify({ name, status: response.status, body: text }));
    } catch (error) {
      console.log(JSON.stringify({ name, error: error.message }));
    }
  }
})();
