// Stand-in Duffel and Razorpay APIs for tests. They copy the shape of the real
// responses closely enough for Fareway's server; they are not the real services.
import http from 'node:http';

const ap = (code, city, tz, cc) => ({ iata_code: code, name: city + ' Airport', city_name: city, time_zone: tz, iata_country_code: cc, latitude: 0, longitude: 0 });
const AP = {
  DEL: ap('DEL', 'New Delhi', 'Asia/Kolkata', 'IN'), BOM: ap('BOM', 'Mumbai', 'Asia/Kolkata', 'IN'),
  LHR: ap('LHR', 'London', 'Europe/London', 'GB'), DOH: ap('DOH', 'Doha', 'Asia/Qatar', 'QA'),
};
const seg = (o, d, dep, arr, carrier, no, extra = {}) => ({
  origin: AP[o], destination: AP[d], departing_at: dep, arriving_at: arr, origin_terminal: '3', destination_terminal: '2',
  marketing_carrier: carrier, operating_carrier: carrier, marketing_carrier_flight_number: no,
  aircraft: { name: 'Airbus A320neo' }, distance: '1138', duration: 'PT2H10M',
  passengers: [{ cabin_class_marketing_name: 'Economy', baggages: [{ type: 'checked', quantity: 1 }, { type: 'carry_on', quantity: 1 }] }], ...extra,
});
const AI = { name: 'Air India', iata_code: 'AI' }, QR = { name: 'Qatar Airways', iata_code: 'QR' }, ZZ = { name: 'Duffel Airways', iata_code: 'ZZ' };

export function startMocks() {
  const state = { offers: new Map(), orders: [], refunds: [], rzpOrders: [], bumpPrice: 0, failOrder: false, n: 0 };
  const json = (res, s, b) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
  const body = (req) => new Promise((ok) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => ok(d ? JSON.parse(d) : {})); });

  const duffel = http.createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer duffel_test_mock' || req.headers['duffel-version'] !== 'v2')
      return json(res, 401, { errors: [{ message: 'Bad token' }] });
    const b = await body(req), u = new URL(req.url, 'http://x');
    if (req.method === 'POST' && u.pathname === '/air/offer_requests') {
      const { slices: [s], passengers } = b.data, n = passengers.length, d = s.departure_date;
      const mk = (price, segs, docs) => {
        const id = 'off_' + (++state.n).toString().padStart(4, '0') + 'x';
        const o = { id, total_amount: (price * n).toFixed(2), total_currency: 'INR', base_amount: (price * n * 0.85).toFixed(2), tax_amount: (price * n * 0.15).toFixed(2),
          expires_at: new Date(Date.now() + 30 * 60e3).toISOString(), owner: segs[0].marketing_carrier, passenger_identity_documents_required: docs,
          total_emissions_kg: '120', conditions: { change_before_departure: { allowed: true, penalty_amount: '3000.00', penalty_currency: 'INR' }, refund_before_departure: { allowed: false } },
          passengers: passengers.map((_, i) => ({ id: `pas_${id}_${i}`, type: 'adult' })), slices: [{ duration: 'PT2H10M', segments: segs }] };
        state.offers.set(id, o); return o;
      };
      const offers = s.destination === 'LHR'
        ? [mk(48000, [seg(s.origin, 'DOH', `${d}T03:00:00`, `${d}T05:00:00`, QR, '571'), seg('DOH', 'LHR', `${d}T07:30:00`, `${d}T12:45:00`, QR, '9')], true),
           mk(61000, [seg(s.origin, 'LHR', `${d}T13:00:00`, `${d}T18:20:00`, AI, '111')], true)]
        : [mk(6400, [seg(s.origin, s.destination, `${d}T09:00:00`, `${d}T11:10:00`, ZZ, '204')], false),
           mk(5200, [seg(s.origin, s.destination, `${d}T06:00:00`, `${d}T08:10:00`, AI, '805')], false)];
      return json(res, 201, { data: { id: 'orq_1', offers } });
    }
    const m = u.pathname.match(/^\/air\/offers\/(off_\w+)$/);
    if (req.method === 'GET' && m) {
      const o = state.offers.get(m[1]);
      if (!o) return json(res, 404, { errors: [{ message: 'Offer not found' }] });
      return json(res, 200, { data: { ...o, total_amount: (Number(o.total_amount) + state.bumpPrice).toFixed(2) } });
    }
    if (req.method === 'POST' && u.pathname === '/air/orders') {
      if (state.failOrder) return json(res, 422, { errors: [{ message: 'Offer no longer available' }] });
      state.orders.push(b.data);
      const ref = 'RZ' + (1000 + state.orders.length);
      return json(res, 201, { data: { id: 'ord_' + state.orders.length, booking_reference: ref, documents: [{ type: 'electronic_ticket', unique_identifier: '0981234' + state.orders.length }] } });
    }
    json(res, 404, { errors: [{ message: 'Not found' }] });
  });

  const razorpay = http.createServer(async (req, res) => {
    if (req.headers.authorization !== 'Basic ' + Buffer.from('rzp_test_mock:mocksecret').toString('base64')) return json(res, 401, { error: { description: 'Bad key' } });
    const b = await body(req), u = new URL(req.url, 'http://x');
    if (req.method === 'POST' && u.pathname === '/v1/orders') { const o = { id: 'order_' + (state.rzpOrders.length + 1), ...b, status: 'created' }; state.rzpOrders.push(o); return json(res, 200, o); }
    const m = u.pathname.match(/^\/v1\/payments\/(\w+)\/refund$/);
    if (req.method === 'POST' && m) { state.refunds.push({ payment: m[1], amount: b.amount }); return json(res, 200, { id: 'rfnd_1' }); }
    json(res, 404, { error: { description: 'Not found' } });
  });

  return new Promise((ok) => duffel.listen(0, () => razorpay.listen(0, () => ok({
    state, duffelUrl: `http://127.0.0.1:${duffel.address().port}`, razorpayUrl: `http://127.0.0.1:${razorpay.address().port}`,
    close: () => { duffel.close(); razorpay.close(); },
  }))));
}
