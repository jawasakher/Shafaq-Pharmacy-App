# Final payment and delivery release gate

Status: **BLOCKED for real monetary settlement and fulfillment.**
The provider webhook remains disabled (503), and the backend does not create
real payments. The historical webhook accepted unverified events; merely
finding a PAID row from a historical database is not provider proof.

## Settlement policy contradiction

- Decision log D-016 (01-decision-log.md): the delivery fee is paid in cash
  to the driver on delivery.
- Payment contract §8 (06-payment-contract.md): provider charge equals the
  persisted totalAmount = medicineSubtotal + deliveryFee.
- The previous downstream workflow therefore represented an electronic total
  plus a cash fee, potentially charging the same amount twice.

The owner must resolve and approve the settlement split and authoritative
currency/rounding rules; obtain the official Sham Cash merchant contract,
including signature/replay/transaction-reference and reconciliation semantics;
and approve a reviewed reconciliation plan for any existing PAID records.
No state or historical payment data is automatically altered.

Until then no deployment/development configuration can enable preparation,
dispatch, pickup, OTP settlement or cash resolution. The downstream flow may
be exercised only with synthetic PAID rows in a marked loopback test database,
verified by the existing Prisma isolation guard. Synthetic payment records
must be seeded directly in a test harness, not accepted from a payment route.
These fixture flows demonstrate state-machine/cash mechanics, not real
financial correctness or provider interoperability.

Within the test flow, dispatch/accept/OTP/cash enforce one paid record with
paidAt and exact amount/currency, medicineSubtotal plus fee equals the
authoritative total, no ambiguous/refunded status, and cash record amount and
currency agree with the order snapshot. Invalid attempts do not advance
delivery, order, driver or financial state. Existing explicit exceptions
remain unresolved and BUSY; no invented admin settlement/reassignment.

## Browser UX

A searching delivery with zero available drivers can be re-dispatched by the
authorized active pharmacy membership; the UI exposes a retry instead of
locking the order into a permanent searching state. Driver screens expose
explicit refresh on web/native and discard stale private data on failure or
blur. Reporting an exception or recording cash requires in-app confirmation
before the mutation. No background GPS access is implied or initiated.
