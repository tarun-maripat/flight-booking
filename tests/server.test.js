// End-to-end tests of server.js against the stand-in providers.
// Run with: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { startMocks } from './mock-providers.js';

let mocks; const servers = [];
async function startApp(env, port) {
  const p = spawn(process.execPath, ['server.js'], { cwd: new URL('..', import.meta.url), env: { PATH: process.env.PATH, PORT: String(port), ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  servers.push(p);
  await new Promise((ok) => p.stdout.on('data', (d) => String(d).includes('running') && ok()));
  const base = `http://127.0.0.1:${port}`;
  return {
    get: (u) => fetch(base + u).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null), text: r.headers.get('content-type') })),
    post: (u, b) => fetch(base + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, body: await r.json() })),
  };
}
const ENV = () => ({ DUFFEL_ACCESS_TOKEN: 'duffel_test_mock', DUFFEL_API_URL: mocks.duffelUrl, RAZORPAY_API_URL: mocks.razorpayUrl });
const PAX = [{ title: 'ms', given_name: 'Asha', family_name: 'Rao', born_on: '1990-04-02', gender: 'f' }];
const CONTACT = { email: 'asha@example.com', phone: '+919876543210' };
const sign = (o, p) => crypto.createHmac('sha256', 'mocksecret').update(`${o}|${p}`).digest('hex');

let demo, testMode, paid;
before(async () => {
  mocks = await startMocks();
  demo = await startApp({ DUFFEL_API_URL: mocks.duffelUrl }, 3911);
  testMode = await startApp(ENV(), 3912);
  paid = await startApp({ ...ENV(), RAZORPAY_KEY_ID: 'rzp_test_mock', RAZORPAY_KEY_SECRET: 'mocksecret' }, 3913);
});
after(() => { servers.forEach((p) => p.kill()); mocks.close(); });

test('without keys the server stays in demo mode', async () => {
  assert.deepEqual((await demo.get('/api/config')).body, { live: false, test: false, payments: 'not-configured', razorpay_key_id: null });
  assert.equal((await demo.post('/api/search', {})).status, 503);
  assert.match((await fetch('http://127.0.0.1:3911/')).headers.get('content-type'), /text\/html/);
  assert.equal((await demo.get('/server.js')).status, 404);
  assert.equal((await demo.get('/.env')).status, 404);
});

test('search returns cheapest offers first and checks input', async () => {
  const r = await testMode.post('/api/search', { origin: 'DEL', destination: 'BOM', departure_date: '2027-01-20', adults: 2, cabin: 'economy' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.offers.map((o) => o.total_amount), ['10400.00', '12800.00']);
  const o = r.body.offers[0];
  assert.equal(o.slices[0].segments[0].carrier.name, 'Air India');
  assert.equal(o.passengers.length, 2);
  assert.equal((await testMode.post('/api/search', { origin: 'DEL', destination: 'DEL', departure_date: '2027-01-20' })).status, 400);
  assert.equal((await testMode.post('/api/search', { origin: 'del', destination: 'BOM', departure_date: '2027-01-20' })).status, 400);
});

test('test mode books without payment and returns a PNR and e-ticket', async () => {
  const { body } = await testMode.post('/api/search', { origin: 'DEL', destination: 'BOM', departure_date: '2027-01-21', adults: 1 });
  const ids = [body.offers[0].id];
  const c = await testMode.post('/api/checkout', { offer_ids: ids });
  assert.equal(c.body.payment, 'none-test-mode');
  const b = await testMode.post('/api/book', { offer_ids: ids, passengers: PAX, contact: CONTACT });
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal(b.body.test, true);
  assert.match(b.body.orders[0].booking_reference, /^RZ\d+$/);
  assert.equal(b.body.orders[0].tickets.length, 1);
  const sent = mocks.state.orders.at(-1);
  assert.equal(sent.passengers[0].id, `pas_${ids[0]}_0`);
  assert.equal(sent.passengers[0].phone_number, '+919876543210');
  assert.deepEqual(sent.payments, [{ type: 'balance', currency: 'INR', amount: '5200.00' }]);
});

test('international offers need passport details', async () => {
  const { body } = await testMode.post('/api/search', { origin: 'DEL', destination: 'LHR', departure_date: '2027-02-01', adults: 1 });
  const ids = [body.offers[0].id];
  assert.equal(body.offers[0].passenger_identity_documents_required, true);
  const bad = await testMode.post('/api/book', { offer_ids: ids, passengers: PAX, contact: CONTACT });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /passport/);
  const ok = await testMode.post('/api/book', { offer_ids: ids, passengers: [{ ...PAX[0], passport: { number: 'Z1234567', country: 'IN', expires_on: '2031-01-01' } }], contact: CONTACT });
  assert.equal(ok.status, 200);
  assert.deepEqual(mocks.state.orders.at(-1).passengers[0].identity_documents, [{ type: 'passport', unique_identifier: 'Z1234567', issuing_country_code: 'IN', expires_on: '2031-01-01' }]);
});

test('with Razorpay: pay, verify signature, then book', async () => {
  const { body } = await paid.post('/api/search', { origin: 'DEL', destination: 'BOM', departure_date: '2027-01-22', adults: 1 });
  const ids = [body.offers[0].id, body.offers[1].id];
  const c = await paid.post('/api/checkout', { offer_ids: ids });
  assert.equal(c.body.payment, 'razorpay');
  assert.equal(c.body.amount_minor, 1160000);
  assert.equal(c.body.key_id, 'rzp_test_mock');
  const before = mocks.state.orders.length;
  const forged = await paid.post('/api/book', { offer_ids: ids, passengers: PAX, contact: CONTACT, payment: { razorpay_order_id: c.body.razorpay_order_id, razorpay_payment_id: 'pay_1', razorpay_signature: 'f'.repeat(64) } });
  assert.equal(forged.status, 400);
  assert.equal(mocks.state.orders.length, before, 'no booking without a valid payment');
  const pay = { razorpay_order_id: c.body.razorpay_order_id, razorpay_payment_id: 'pay_1', razorpay_signature: sign(c.body.razorpay_order_id, 'pay_1') };
  const b = await paid.post('/api/book', { offer_ids: ids, passengers: PAX, contact: CONTACT, payment: pay });
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal(b.body.test, true);
  assert.equal(b.body.orders.length, 2);
  const again = await paid.post('/api/book', { offer_ids: ids, passengers: PAX, contact: CONTACT, payment: pay });
  assert.equal(again.status, 400, 'a payment can be used once');
});

test('with Razorpay: refunds when the fare rises or the airline fails', async () => {
  const { body } = await paid.post('/api/search', { origin: 'DEL', destination: 'BOM', departure_date: '2027-01-23', adults: 1 });
  const ids = [body.offers[0].id];
  const pay = async (p) => { const c = await paid.post('/api/checkout', { offer_ids: ids }); return { razorpay_order_id: c.body.razorpay_order_id, razorpay_payment_id: p, razorpay_signature: sign(c.body.razorpay_order_id, p) }; };

  const p1 = await pay('pay_up');
  mocks.state.bumpPrice = 500;
  const r1 = await paid.post('/api/book', { offer_ids: ids, passengers: PAX, contact: CONTACT, payment: p1 });
  mocks.state.bumpPrice = 0;
  assert.equal(r1.status, 400);
  assert.match(r1.body.error, /fare went up.*refunded/);
  assert.deepEqual(mocks.state.refunds.at(-1), { payment: 'pay_up', amount: 520000 });

  const p2 = await pay('pay_fail');
  mocks.state.failOrder = true;
  const r2 = await paid.post('/api/book', { offer_ids: ids, passengers: PAX, contact: CONTACT, payment: p2 });
  mocks.state.failOrder = false;
  assert.equal(r2.status, 502);
  assert.deepEqual(mocks.state.refunds.at(-1), { payment: 'pay_fail', amount: 520000 });
});

test('refuses to start with mismatched Duffel and Razorpay modes', async () => {
  for (const env of [{ DUFFEL_ACCESS_TOKEN: 'duffel_live_x', RAZORPAY_KEY_ID: 'rzp_test_x', RAZORPAY_KEY_SECRET: 's' },
                     { DUFFEL_ACCESS_TOKEN: 'duffel_test_x', RAZORPAY_KEY_ID: 'rzp_live_x', RAZORPAY_KEY_SECRET: 's' }]) {
    const p = spawn(process.execPath, ['server.js'], { cwd: new URL('..', import.meta.url), env: { PATH: process.env.PATH, PORT: '3919', ...env }, stdio: 'ignore' });
    assert.equal(await new Promise((ok) => p.on('exit', ok)), 1);
  }
});
