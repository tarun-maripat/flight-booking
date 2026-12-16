# Fareway — flight search and booking

A flight booking app that searches any city in the list to any other, cheapest fares first:
within India, between India and abroad, and between two cities abroad (for example Dubai to London).

It runs in two modes:

- **Live mode**, with the included server and your own keys: real fares from
  airlines through [Duffel](https://duffel.com), payment through
  [Razorpay](https://razorpay.com), and real bookings with an airline PNR and
  e-ticket number.
- **Demo mode**, when there are no keys or you open `index.html` directly: fares come from a
  built-in fare model and bookings are samples.

## Features

- Results sorted cheapest first, with Fastest, Earliest, Best value and Highest fare sorts
- Lowest, average and highest fare summary, and a Low / Mid / High fare label on every flight
- Airlines: IndiGo, Air India, Air India Express, Akasa Air and SpiceJet, plus Emirates, Qatar Airways,
  Etihad, Singapore Airlines, Thai Airways, Malaysia Airlines, SriLankan, Lufthansa, British Airways,
  Virgin Atlantic, Air France, Qantas, United, American, flydubai and Nepal Airlines
- Every city to every city: 28 cities, 756 routes, each with non-stop or connecting flights
- International cities: Dubai, Abu Dhabi, Doha, Singapore, Bangkok, Kuala Lumpur, Colombo,
  Kathmandu, London, Frankfurt, Paris, New York, San Francisco and Sydney
- International details: local times with time-zone differences, passport, visa and transit notes,
  international baggage, fare rules and check-in times, connections through Gulf, Asian and European hubs
- Non-stop, 1-stop and 2-stop connecting flights, with layover times and self-transfer warnings
- Flight details: aircraft, terminals, distance, baggage, typical fare rules, meals and check-in times
- Seven-day fare calendar and low-fare deals for the next 30 days
- Fare insight: price check, cheapest day, when to book, cheapest weekday, non-stop vs connecting
- Filters for stops, departure time, maximum price and airline
- One-way and round trips, traveller details with form validation, and a booking confirmation
- Text-size control, keyboard and screen-reader support, works on phones

## Run it with live fares and real bookings

You need Node.js 18.17 or later. There are no packages to install.

1. Create a [Duffel](https://app.duffel.com) account. Under Developers, create an
   access token. Start with a **test** token (`duffel_test_…`): it gives test
   airlines and test bookings, and charges nothing.
2. Create a [Razorpay](https://dashboard.razorpay.com) account and generate API
   keys. Use test keys (`rzp_test_…`) together with a Duffel test token.
   In Duffel test mode you can leave Razorpay empty: bookings then go through without payment.
3. Copy `.env.example` to `.env` and fill in the keys. Never commit `.env`.
4. Start the server, then open http://localhost:3000.

```bash
npm start
```

The page detects the server and switches to live mode on its own.

### Going live

- **Duffel live mode:** Duffel must verify your business first. Tickets are
  paid from your Duffel balance, so keep it topped up.
- **Razorpay live keys:** these need a KYC-verified account. Customers pay
  Razorpay, the money settles to your bank account, and you fund the Duffel
  balance from it.
- **Matching modes:** use a live Duffel token with live Razorpay keys, and test
  with test. The server refuses to start with a mix.
- **Hosting:** host the server on any Node host with HTTPS, for example Render,
  Railway, Fly.io or a VPS. Put the keys in the host's environment settings,
  not in the code.
- **Selling tickets:** check whether you need an IATA or travel agent
  registration in your country.

### How a booking works

1. **Search:** `/api/search` asks Duffel for offers and returns them cheapest first.
2. **Checkout:** `/api/checkout` re-prices the chosen flights with Duffel and
   opens a Razorpay order for that exact amount.
3. **Payment:** the traveller pays in Razorpay's secure window (UPI, cards or net banking).
4. **Booking:** `/api/book` does the following:
   - Checks Razorpay's payment signature, and accepts each payment only once.
   - Re-prices the flights again.
   - Books with the airline through Duffel and returns the PNR and e-ticket numbers.
5. **Refunds:** if the fare went up, or the airline rejects the booking, the payment is refunded through Razorpay. For a round trip where only the first flight books, only the unbooked part is refunded.

Keys stay on the server. The browser never sees the Duffel token or the
Razorpay secret.

### Tests

```bash
npm test
```

The tests run the server against stand-in Duffel and Razorpay services in
`tests/mock-providers.js`. They cover search, test-mode booking, passport
details, payment checks, refunds and the mode check. They do not contact
the real services.

## Limitations

- **Without keys:** fares, schedules and terminals are estimates from the
  built-in fare model, and bookings are samples (no ticket, no payment).
- **Live mode coverage:**
  - Flights are one-way or round trip, for adults only.
  - Seat selection, extra bags and meals are not offered.
  - Cancelling or changing a booking is done in the Duffel dashboard, not in the app.
  - The fare calendar, fare insight and deals sections use the fare model, so
    they are hidden in live mode.
- **No accounts:** the app has no user accounts. Past trips are kept only in the browser.
