# Order lifecycle P1

- `POST /api/v1/orders` requires `Idempotency-Key` (1–128 ASCII letters/digits/._:-). The transaction locks the customer row and stores a SHA-256 payload fingerprint and customer-scoped unique key on the order; same key/same normalized JSON returns the same order, different payload returns 409. Legacy rows remain nullable. Fingerprints and keys are not in responses. The initial customer draft with a prescription is offered only after upload.
- Customer-only `GET /api/v1/orders` and `GET /api/v1/orders/:orderId` return only the authenticated customer's order details, item prices, statuses, assignment pharmacy names and non-sensitive state history. Foreign IDs return 404. Quote response remains customer-only; closing a rejected quote cancels remaining assignments.
- Active pharmacy membership, current assignment, allowed state, accepted prescription when applicable, one matching confirmed payment (amount, currency, paidAt), and no unknown/refund states are required for preparation; ready additionally rejects conflicting active deliveries. `POST /orders/:id/prepare` and `/ready` commit transitions and history transactionally. No real payment simulator or payment mutation endpoint was added.
- `GET /pharmacy/assignments/active` and `/transfer-history` expose scoped operational queues; customer addresses are not included in offered orders. The existing transfer service, quote workflow, and owner open/close routes are now used by mobile screens.
- `GET /pharmacies/my-memberships` returns the authenticated actor's active matching memberships, including approval and operational statuses.
- Migration is forward only. Draft submission key should persist securely until success or explicit draft changes. If a browser loses its session-local draft, determine whether submission succeeded via the customer order list before making a fresh order. A retained request key never bypasses customer ownership.
- Payment provider remains unavailable until verified official merchant/API/webhook contract. Real-world Android and deployment verification are separate release gates.


## Release acceptance: uncertain submissions and financial/state integrity

When submission status is unknown, the customer may check the original key or call `POST /orders/submission-abandon` using the same `Idempotency-Key`. Under the same customer-row lock as order creation, the server either returns the previously created order ID or stores a durable customer-scoped tombstone. A delayed request with an abandoned key cannot create an order. This never cancels a real order. The app persists the reserved key before network I/O, prevents different-payload retries, and clears the key only after a confirmed outcome.

The order transition service rejects absent matrix edges before state/history writes. Price confirmation checks complete, authoritative persisted totals, pricing source and prescription acceptance; quote price precision is restricted to the database currency scale to avoid rounding discrepancies. Transfer expiry is recognized on rejection as well as acceptance, and no-candidate outcomes cancel the former active assignment transactionally. Payment-provider proof and D-016 delivery cash/E-payment fee settlement interpretation remain unresolved: preparation is available only in the guarded isolated test mode; no real monetary workflow is enabled.

An in-app order status notification is written to the owning customer's inbox only in the same committed transition transaction. Replays and rejected transitions generate no duplicate notification; intermediate automatic PHARMACY_CONFIRMED is not a separate notification. No medical details, financial amount, location, or push integration is included.

Transfer deadlines are enforced on acceptance/rejection and by a bounded 30-second periodic server sweep, with order-level row lock and conditional expiry update to prevent duplicate offers across concurrent backend instances. Test mode invokes the sweep explicitly against its guarded database.


> Candidate supplement: see [15-new-lira-and-medication-safety.md](15-new-lira-and-medication-safety.md) for the explicit NEW_LIRA/UNVERIFIED snapshot and independent pharmacist gate. Provider/fee settlement and regulatory approval remain unresolved.
