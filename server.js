// Fareway server: serves the app and connects it to live flight data and payments.
//
//   Duffel   (https://duffel.com)   live flight search, booking and ticketing
//   Razorpay (https://razorpay.com) taking the customer's payment
//
// Secrets stay on this server; the browser never sees them. With no Duffel token
// set, /api/config reports live:false and the page runs its built-in demo instead.
// No dependencies: needs Node.js 18 or newer.

import http from 'node:http';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

// --- configuration -----------------------------------------------------------
try {
  const env = await readFile(new URL('.env', import.meta.url), 'utf8');
  for (const line of env.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
} catch { /* no .env file: use the real environment */ }

const DUFFEL_TOKEN = process.env.DUFFEL_ACCESS_TOKEN || '';
const DUFFEL_URL = process.env.DUFFEL_API_URL || 'https://api.duffel.com';
const RZP_ID = process.env.RAZORPAY_KEY_ID || '';
const RZP_SECRET = process.env.RAZORPAY_KEY_SECRET || '';
const RZP_URL = process.env.RAZORPAY_API_URL || 'https://api.razorpay.com';
const PORT = Number(process.env.PORT) || 3000;
const TEST = DUFFEL_TOKEN.startsWith('duffel_test_');
const PAY = Boolean(RZP_ID && RZP_SECRET);
// Never mix modes: live tickets paid with test money, or real money for test tickets.
if (PAY && DUFFEL_TOKEN && TEST !== RZP_ID.startsWith('rzp_test_')) {
  console.error(TEST
    ? 'Refusing to start: Duffel is in test mode but Razorpay has live keys. Customers would pay for tickets that are never issued.'
    : 'Refusing to start: Duffel is live but Razorpay has test keys. Real tickets would be issued without real payment.');
  process.exit(1);
}

// --- helpers -----------------------------------------------------------------
class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

async function duffel(method, path, data) {
  const res = await fetch(DUFFEL_URL + path, {
    method,
    headers: {
      Authorization: `Bearer ${DUFFEL_TOKEN}`, 'Duffel-Version': 'v2',
      Accept: 'application/json', 'Content-Type': 'application/json',
    },
    body: data ? JSON.stringify({ data }) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = json.errors?.[0]?.message || `Flight provider error (${res.status})`;
    throw new ApiError(res.status >= 500 ? 502 : 400, msg);
  }
  return json.data;
}

async function razorpay(method, path, body) {
  const res = await fetch(RZP_URL + path, {
    method,
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${RZP_ID}:${RZP_SECRET}`).toString('base64'),
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(502, json.error?.description || `Payment provider error (${res.status})`);
  return json;
}

const IATA = /^[A-Z]{3}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CABINS = { economy: 'economy', premium: 'premium_economy', business: 'business' };
const minor = (amount) => Math.round(Number(amount) * 100); // Razorpay amounts are in paise/cents

function airport(a) {
  return {
    iata_code: a.iata_code, name: a.name, city_name: a.city_name || a.city?.name || a.name,
    latitude: a.latitude, longitude: a.longitude, time_zone: a.time_zone,
    iata_country_code: a.iata_country_code,
  };
}
const cond = (c) => (c ? { allowed: c.allowed, penalty_amount: c.penalty_amount, penalty_currency: c.penalty_currency } : null);

// Trim a Duffel offer to what the page needs.
function compactOffer(o) {
  return {
    id: o.id, total_amount: o.total_amount, total_currency: o.total_currency,
    base_amount: o.base_amount, tax_amount: o.tax_amount, expires_at: o.expires_at,
    owner: { name: o.owner?.name, iata_code: o.owner?.iata_code },
    passenger_identity_documents_required: Boolean(o.passenger_identity_documents_required),
    total_emissions_kg: o.total_emissions_kg ?? null,
    conditions: { change: cond(o.conditions?.change_before_departure), refund: cond(o.conditions?.refund_before_departure) },
    passengers: (o.passengers || []).map((p) => p.id),
    slices: (o.slices || []).map((s) => ({
      duration: s.duration,
      segments: (s.segments || []).map((g) => ({
        origin: airport(g.origin), destination: airport(g.destination),
        departing_at: g.departing_at, arriving_at: g.arriving_at,
        origin_terminal: g.origin_terminal, destination_terminal: g.destination_terminal,
        carrier: { name: g.marketing_carrier?.name, iata_code: g.marketing_carrier?.iata_code },
        operating_carrier: g.operating_carrier?.name, flight_number: g.marketing_carrier_flight_number,
        aircraft: g.aircraft?.name || null, distance: g.distance ? Number(g.distance) : null, duration: g.duration,
        baggage: g.passengers?.[0]?.baggages || [],
        cabin: g.passengers?.[0]?.cabin_class_marketing_name || null,
      })),
    })),
  };
}

// Payments waiting to be turned into bookings: Razorpay order id -> what was priced.
const pending = new Map();
setInterval(() => { const now = Date.now(); for (const [k, v] of pending) if (v.expires < now) pending.delete(k); }, 60_000).unref();

async function freshOffers(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 2 || !ids.every((x) => typeof x === 'string' && /^off_[A-Za-z0-9]+$/.test(x)))
    throw new ApiError(400, 'Choose one or two flights to book.');
  const offers = await Promise.all(ids.map((id) => duffel('GET', `/air/offers/${id}`)));
  const cur = offers[0].total_currency;
  if (offers.some((o) => o.total_currency !== cur)) throw new ApiError(400, 'These flights are priced in different currencies; book them separately.');
  const total = offers.reduce((s, o) => s + Number(o.total_amount), 0);
  return { offers, cur, total: Math.round(total * 100) / 100 };
}

function checkPassengers(list, n, needDocs) {
  if (!Array.isArray(list) || list.length !== n) throw new ApiError(400, 'Traveller details are missing.');
  const NAME = /^[A-Za-z][A-Za-z' .-]{0,39}$/;
  return list.map((p, i) => {
    const who = `Traveller ${i + 1}`;
    if (!['mr', 'ms', 'mrs', 'miss', 'dr'].includes(p.title)) throw new ApiError(400, `${who}: choose a title.`);
    if (!NAME.test(p.given_name || '') || !NAME.test(p.family_name || '')) throw new ApiError(400, `${who}: enter first and last name in English letters.`);
    if (!DATE.test(p.born_on || '')) throw new ApiError(400, `${who}: enter a date of birth.`);
    if (!['m', 'f'].includes(p.gender)) throw new ApiError(400, `${who}: choose a gender.`);
    const out = { title: p.title, given_name: p.given_name.trim(), family_name: p.family_name.trim(), born_on: p.born_on, gender: p.gender };
    if (needDocs) {
      const d = p.passport || {};
      if (!/^[A-Z0-9]{5,20}$/i.test(d.number || '') || !/^[A-Z]{2}$/.test(d.country || '') || !DATE.test(d.expires_on || ''))
        throw new ApiError(400, `${who}: enter passport number, issuing country and expiry date.`);
      out.identity_documents = [{ type: 'passport', unique_identifier: d.number.toUpperCase(), issuing_country_code: d.country, expires_on: d.expires_on }];
    }
    return out;
  });
}

// --- API routes ----------------------------------------------------------------
const routes = {
  'GET /api/config': async () => ({
    live: Boolean(DUFFEL_TOKEN), test: TEST,
    payments: PAY ? 'razorpay' : TEST ? 'none-test-mode' : 'not-configured',
    razorpay_key_id: PAY ? RZP_ID : null,
  }),

  'POST /api/search': async (b) => {
    const { origin, destination, departure_date, adults = 1, cabin = 'economy' } = b;
    if (!IATA.test(origin) || !IATA.test(destination) || origin === destination) throw new ApiError(400, 'Choose two different airports.');
    if (!DATE.test(departure_date)) throw new ApiError(400, 'Choose a departure date.');
    if (!Number.isInteger(adults) || adults < 1 || adults > 9) throw new ApiError(400, 'Choose 1 to 9 travellers.');
    if (!CABINS[cabin]) throw new ApiError(400, 'Choose a travel class.');
    const req = await duffel('POST', '/air/offer_requests?return_offers=true&supplier_timeout=20000', {
      slices: [{ origin, destination, departure_date }],
      passengers: Array.from({ length: adults }, () => ({ type: 'adult' })),
      cabin_class: CABINS[cabin], max_connections: 2,
    });
    const offers = (req.offers || []).sort((a, c) => Number(a.total_amount) - Number(c.total_amount)).slice(0, 80);
    return { offers: offers.map(compactOffer) };
  },

  // Re-price the chosen flights and open a payment for that exact amount.
  'POST /api/checkout': async (b) => {
    const { offers, cur, total } = await freshOffers(b.offer_ids);
    const priced = { total_amount: total.toFixed(2), currency: cur, expires_at: offers.map((o) => o.expires_at).sort()[0] };
    if (!PAY) {
      if (TEST) return { ...priced, payment: 'none-test-mode' };
      throw new ApiError(503, 'Online payment is not set up on this server yet.');
    }
    const order = await razorpay('POST', '/v1/orders', {
      amount: minor(total), currency: cur, receipt: 'fw_' + crypto.randomBytes(6).toString('hex'),
      notes: { offers: b.offer_ids.join(',') },
    });
    pending.set(order.id, { offer_ids: b.offer_ids, amount: minor(total), currency: cur, expires: Date.now() + 30 * 60_000 });
    return { ...priced, payment: 'razorpay', razorpay_order_id: order.id, amount_minor: order.amount, key_id: RZP_ID };
  },

  // Confirm payment, then book every chosen flight with the airline.
  'POST /api/book': async (b) => {
    let paid = null;
    if (PAY) {
      const p = b.payment || {};
      const want = crypto.createHmac('sha256', RZP_SECRET).update(`${p.razorpay_order_id}|${p.razorpay_payment_id}`).digest('hex');
      const got = String(p.razorpay_signature || '');
      if (got.length !== want.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))) throw new ApiError(400, 'Payment could not be verified.');
      paid = pending.get(p.razorpay_order_id);
      if (!paid) throw new ApiError(400, 'This payment has expired or was already used.');
      if (JSON.stringify(paid.offer_ids) !== JSON.stringify(b.offer_ids)) throw new ApiError(400, 'Payment does not match the chosen flights.');
      pending.delete(p.razorpay_order_id);
      paid.payment_id = p.razorpay_payment_id;
    } else if (!TEST) {
      throw new ApiError(503, 'Online payment is not set up on this server yet.');
    }

    const contact = b.contact || {};
    const email = String(contact.email || '').trim();
    const phone = String(contact.phone || '').replace(/[^\d+]/g, '');
    const refundAll = async (why) => {
      if (paid) await razorpay('POST', `/v1/payments/${paid.payment_id}/refund`, { amount: paid.amount }).catch(() => {});
      throw new ApiError(400, why + (paid ? ' Your payment is being refunded.' : ''));
    };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\+\d{8,15}$/.test(phone)) await refundAll('Enter a valid email and mobile number.');

    let offers, total;
    try { ({ offers, total } = await freshOffers(b.offer_ids)); } catch (e) { await refundAll(e.message); }
    if (paid && minor(total) > paid.amount) await refundAll('The fare went up before the booking was made.');
    let people;
    try { people = checkPassengers(b.passengers, offers[0].passengers.length, offers.some((o) => o.passenger_identity_documents_required)); }
    catch (e) { await refundAll(e.message); }

    const orders = [];
    for (const o of offers) {
      try {
        const order = await duffel('POST', '/air/orders', {
          type: 'instant', selected_offers: [o.id],
          passengers: o.passengers.map((op, i) => ({ id: op.id, ...people[i], email, phone_number: phone })),
          payments: [{ type: 'balance', currency: o.total_currency, amount: o.total_amount }],
        });
        orders.push({ id: order.id, booking_reference: order.booking_reference,
          tickets: (order.documents || []).filter((d) => d.type === 'electronic_ticket').map((d) => d.unique_identifier) });
      } catch (e) {
        // Refund the part of the payment for flights that could not be booked.
        if (paid) {
          const done = offers.slice(0, orders.length).reduce((s, x) => s + minor(x.total_amount), 0);
          await razorpay('POST', `/v1/payments/${paid.payment_id}/refund`, { amount: paid.amount - done }).catch(() => {});
        }
        throw new ApiError(502, (orders.length ? `Your first flight is booked (reference ${orders[0].booking_reference}), but the second could not be: ` : 'The airline could not confirm this booking: ')
          + e.message.replace(/\.?$/, '.') + (paid ? ' The unbooked amount is being refunded.' : ''));
      }
    }
    return { test: TEST, paid: Boolean(paid), orders, total_amount: total.toFixed(2), currency: offers[0].total_currency };
  },
};

// --- HTTP server ---------------------------------------------------------------------
const SEC = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY',
};

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...SEC });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

async function readJson(req) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > 100_000) throw new ApiError(413, 'Request too large.'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new ApiError(400, 'Invalid request.'); }
}

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html'))
      return send(res, 200, await readFile(new URL('index.html', import.meta.url), 'utf8'), 'text/html; charset=utf-8');
    const route = routes[`${req.method} ${url.pathname}`];
    if (!route) return send(res, 404, { error: 'Not found' });
    if (url.pathname !== '/api/config' && !DUFFEL_TOKEN) throw new ApiError(503, 'Live flights are not set up on this server.');
    const body = req.method === 'POST' ? await readJson(req) : {};
    send(res, 200, await route(body));
  } catch (e) {
    const status = e instanceof ApiError ? e.status : 500;
    if (!(e instanceof ApiError)) console.error(e);
    send(res, status, { error: e instanceof ApiError ? e.message : 'Something went wrong. Please try again.' });
  }
});

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  server.listen(PORT, () => {
    console.log(`Fareway running on http://localhost:${PORT}`);
    console.log(DUFFEL_TOKEN ? `Live flights: Duffel ${TEST ? 'TEST' : 'LIVE'} mode` : 'Live flights: off (no DUFFEL_ACCESS_TOKEN), demo mode');
    console.log(PAY ? 'Payments: Razorpay' : TEST ? 'Payments: none (test bookings only)' : 'Payments: not configured, booking disabled');
  });
}
