# Final delivery and payment route evidence

The OpenAPI path inventory in 05-openapi.yaml now describes registered HTTP
operations, not proposed SRS aliases. Prefix every route with `/api/v1`.
No generic delivery endpoint or client-controlled actor selector has been
added. Driver operations require an INTERNAL session, DRIVER role and approved
driver; pharmacy operations require INTERNAL session, OWNER/PHARMACIST role
and active assignment membership; customer operations require CUSTOMER session
and resource ownership.

## Legacy/path contract mapping

| Former OpenAPI operation | Actual secure operation or release blocker | Source and verification |
|---|---|---|
| POST /payments | Blocked; no registered initiation route | payments.service.ts refuses unverified webhook; provider contract §26 and settlement gate prevent real charges. |
| GET /payments/{paymentId} | Blocked; no registered payment-record read route. GET /orders/{orderId} exposes the authenticated customer's order state, not trusted provider proof. | orders.controller.ts and orders.service.ts customer-owned order projection; future payment read model requires explicit reconciliation and ownership contract. |
| POST /payments/webhook | Same legacy path, always 503 PAYMENT_PROVIDER_UNAVAILABLE | payments.controller.ts and payments.service.ts; HTTP tests assert rejection and no financial writes. |
| POST /payments/webhooks/{provider} | Blocked; no registered provider-named webhook | Verified provider signature and idempotent reconciliation contract required. |
| GET /drivers/me | GET /driver/me | driver.controller.ts profile; approvedDriver in delivery.service.ts. |
| PATCH /drivers/me/availability | POST /driver/availability, body {availability: OFFLINE or AVAILABLE} | Driver cannot claim BUSY or release an active trip. |
| GET /deliveries | GET /driver/offers, /driver/active, /driver/history; customer orders list arrives via GET /orders | Driver's own offer/active/history only; customer order-scoped (not arbitrary trip enumeration). |
| GET /deliveries/{deliveryId} | GET /driver/active, GET /customer-delivery/orders/{id}, GET /pharmacy-delivery/orders/{id} | Caller-specific projections; last two use order ID. No unrestricted admin delivery-detail alias. |
| POST /deliveries/{deliveryId}/accept | POST /driver/offers/{id}/accept | Uses assigned **offer ID**, not a caller-chosen delivery ID. Locks order/driver/delivery; one valid winner. |
| POST /deliveries/{deliveryId}/arrive-pharmacy | POST /driver/deliveries/{id}/status with ARRIVED_AT_PHARMACY | Requires preceding GOING_TO_PHARMACY. |
| POST /deliveries/{deliveryId}/handover/confirm | POST /pharmacy-delivery/orders/{id}/handover, then POST /driver/deliveries/{id}/pickup | Actor derived from authenticated role and membership, never from body.actor. Pharmacy handover must precede driver pickup. |
| POST /deliveries/{deliveryId}/pickup | POST /driver/deliveries/{id}/pickup | Assigned driver's own delivery; HANDOVER_PENDING only. |
| POST /deliveries/{deliveryId}/status | POST /driver/deliveries/{id}/status | Enumerated next driver-controlled state only; no direct PAID, DELIVERED or COMPLETED transition. |
| POST /deliveries/{deliveryId}/otp/verify | POST /driver/deliveries/{id}/otp/verify | Only latest active OTP; six digits, one-time, hashed, expiring, three attempts; authenticated owning customer obtains code via separate issue route. |
| POST /deliveries/{deliveryId}/cash | POST /driver/deliveries/{id}/complete or /cash-exception | Exact authoritative cash snapshot or partial/unpaid outcome; no arbitrary body.status accepted; unresolved exception keeps driver BUSY. |

## Other implemented operations

| Registered operation | Actor-scoped behavior |
|---|---|
| POST /driver/location | Driver records own location; customer sees at most the latest point in eligible en-route states. |
| POST /pharmacy-delivery/orders/{id}/dispatch | Active pharmacy for READY_FOR_PICKUP creates/retries eligible offers. |
| POST /customer-delivery/deliveries/{id}/otp | Only owning customer, OTP_PENDING, rate-limited, no-store. No external message. |
| POST /driver/deliveries/{id}/exception | Assigned driver reports UNABLE_TO_COMPLETE, does not cancel or reassign. |

All operations are evidenced by the decorators and handler methods in
`src/delivery/driver.controller.ts`, `src/delivery/participant-delivery.controller.ts`
and `src/payments/payments.controller.ts`. Authorization and state checks
are in `src/delivery/delivery.service.ts`; the release gate is in
`src/payments/settlement-gate.ts`. `test/delivery.e2e-spec.ts` proves
ownership, first valid driver acceptance, handover/OTP order, cash exception,
amount/currency mismatch and transaction rollback. Browser acceptance on a
marked isolated PostgreSQL database confirmed driver, pharmacy and customer
sessions and downstream synthetic delivery. Real payment, real fulfillment
and settlement remain **blocked** pending verified provider documentation
and cash-vs-electronic fee policy approval; exceptions remain unresolved
until approved custody/reassignment policy is implemented.
