# Fareway — flight booking demo

A single-page flight booking app for domestic routes between Indian cities
and international routes from India. Open
`index.html` in any browser; it needs no build step or server.

## Features

- Results sorted cheapest first, with Fastest, Earliest, Best value and Highest fare sorts
- Lowest, average and highest fare summary, and a Low / Mid / High fare label on every flight
- Airlines: IndiGo, Air India, Air India Express, Akasa Air and SpiceJet, plus Emirates, Qatar Airways,
  Etihad, Singapore Airlines, Thai Airways, Malaysia Airlines, SriLankan, Lufthansa, British Airways,
  Virgin Atlantic, Air France and Qantas
- International destinations: Dubai, Abu Dhabi, Doha, Singapore, Bangkok, Kuala Lumpur, Colombo,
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

## Limitations

This is a demo. Flight numbers, times, aircraft, terminals and fares are
estimates from a built-in fare model, not live airline data. Confirming a
booking only creates a sample reference: no ticket is issued and no payment
is taken. Real bookings need a flight data and booking provider (for example
Amadeus or Duffel), a payment gateway and a backend.
