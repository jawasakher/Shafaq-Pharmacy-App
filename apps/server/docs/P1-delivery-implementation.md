# P1 delivery workflow (current implementation)

The canonical state, permission matrix and concurrency plan remain binding.
This implementation uses the following existing and additional concrete routes
under /api/v1. Every response is scoped and all writes require the indicated
role/session.

- OWNER/PHARMACIST: GET /pharmacy-delivery/orders/:orderId (status);
  POST /pharmacy-delivery/orders/:orderId/dispatch (READY_FOR_PICKUP, active
  assignment; creates searching delivery and expiring offers for approved,
  available drivers, returns id/status/offerCount); POST
  /pharmacy-delivery/orders/:orderId/handover (ARRIVED_AT_PHARMACY → HANDOVER_PENDING).
  Repeated dispatch while searching refreshes eligible/expired offers without
  duplicating delivery or active offers.
- DRIVER (approved): GET /driver/me, /driver/offers, /driver/active,
  /driver/history; POST /driver/availability {availability:AVAILABLE|OFFLINE},
  /driver/location {latitude,longitude}, /driver/offers/:id/accept,
  /driver/deliveries/:id/status {status} (next driver-controlled state only),
  /pickup, /otp/verify {otp}, /complete {receivedAmount},
  /exception {reason:UNABLE_TO_COMPLETE}, /cash-exception {receivedAmount}.
  Exact fee and destination appear only after acceptance. Pharmacy confirmation
  precedes driver pickup. Cash completion is possible only after OTP and an exact
  declared delivery fee, including zero; unpaid/partial cash becomes explicit
  exception and cannot complete or release the driver.
- CUSTOMER: GET /customer-delivery/orders/:orderId (customer's order, latest
  delivery, last recorded location only while en route); POST
  /customer-delivery/deliveries/:id/otp (owned OTP_PENDING trip, returns fresh
  six-digit code privately with no-store cache header, not external SMS).
  Only latest active code is valid; six-minute expiry, salted scrypt hash,
  three attempts per code, at most three issues/15 minutes. Concurrent requests
  lock the delivery. OTP is never returned to the driver or recorded as plaintext.

Driver and order ownership checks, transactional row locks, conditional state
updates and P0 partial unique indexes enforce first valid acceptance and one
active trip per driver/order. Delivery/order state history is written in the
same transaction as changes. Customer physical delivery remains distinct from
cash resolution and completion.

Current limits: no provider payment calls; READY_FOR_PICKUP must result from a
real authoritative PAID order flow (or an isolated synthetic test fixture).
No automatic geofence/ranking or background location tracking is assumed; the
city-scope dispatch uses approved available drivers and the driver can update
foreground location during the trip. Polling shows backend status. Exception
resolution and reassignment require formally approved admin/custody business
rules and remain blocked, not bypassed. Driver reports and cash exceptions
preserve BUSY ownership and unresolved financial state.

Final release gate: this workflow's fulfillment and monetary transitions
are restricted to verified isolated synthetic test databases until the
provider/settlement ambiguity is resolved. See FINAL-payment-delivery-release-gate.md.
