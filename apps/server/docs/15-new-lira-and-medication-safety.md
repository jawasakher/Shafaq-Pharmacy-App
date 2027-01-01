# P0 — new Syrian lira and medication safety gate (candidate)

Scope: additive migrations and staged UI/API controls. Not a production approval.

## New lira

- Preserve currency code SYP and existing decimals. Internal unit metadata is distinct: NEW_LIRA denotes an explicitly configured new-Syrian-lira amount; UNVERIFIED denotes historical or otherwise ambiguous unit. Existing numeric values are never divided, multiplied, rounded, or reclassified by the migration. Authorized historical reads remain possible; unsafe transitions are blocked, not silently repaired.
- Only new requests created by the API get NEW_LIRA; receiving an existing idempotent request returns its original row. Existing unresolved orders require a separately approved reconciliation, not automatic reinterpretation.
- Operators must explicitly configure SHAFAQ_PRICING_CURRENCY_UNIT=NEW_LIRA together with actual new-lira base/per-kilometer fees after confirming pricing. Quote, customer acceptance, cash completion and cash exception require explicit unit acknowledgement; previous versions lacking it cannot authorize financial transitions.
- Order/pricing unit snapshots, paid amount/currency/unit, and cash expected amount/currency/unit must agree. No new provider format, exchange rate, rounding for denominations, cash policy, or regulatory settlement rules are inferred. Decimal numeric precision stays as before; actual government/merchant denomination and settlement semantics require approval. Real payment and fulfillment gate stays fail-closed. Direct synthetic fixture rows must explicitly mark their unit.

## Medication safety

- Client-submitted requiresPrescription is only a non-downgradable hint. Every free-text item starts without evidence; not automatically OTC even if the customer sends false.
- Only a PHARMACIST with matching ACTIVE membership in the current APPROVED pharmacy can POST /orders/:orderId/items/:itemId/safety-review while the order is in PHARMACY_REVIEWING with no pending transfer. OWNER can operate but cannot clinically classify. The current design verifies role, membership and pharmacy approval, **not professional licensure itself**.
- Every change appends a revision, actor, assignment and timestamp; stale expectedRevision returns conflict. NON_PRESCRIPTION and PRESCRIPTION_REQUIRED require exact product name, strength, dosage form, package and a non-empty reference to the pharmacist's approved evidence; the source string is an attestation, not network-verified or a government catalog. Do not enter personal health information into the reference.
- UNVERIFIED and NOT_PERMITTED block pricing. Availability-only handling cannot authorize partial fulfillment. A transfer requires fresh review by the receiving assignment; previous approvals are not automatically reused. When the pharmacist identifies a prescription requirement, the server sets it true (cannot silently downgrade), and the customer can upload later.
- Pricing/confirmation/preparation/dispatch/handover/pickup recheck current assignment and pharmacist review. If prescribed or a prescription image exists, the latest accepted version must be bound to the current assignment, have a verified image hash and eligible reviewer; legacy accepted versions without assignment evidence must be re-reviewed, or reuploaded if their digest is unknown. Valid review cannot be replaced after the quote is finalized. Historical amounts and old review records remain visible rather than fabricated.
- This mechanism verifies assignment and attestation, not clinical correctness, the authenticity/validity of a real prescription, approved product classification, regulated drugs, or licensure. Before public launch: approved official catalog/source and regulatory policy for excluded products, verified professional licenses, appropriate independent clinical review, and real prescription validation rules including expiration/quantity/strength. Never populate a real drug classification from synthetic examples.
- Keep old APK links removed; Android production signing, update and deployment remain blocked by all unresolved acceptance gates.

## Acceptance
Run all existing regression suites and synthetic tests on marked loopback DB. Test false customer flag, absent/unknown/not-permitted classification, competing review revisions, missed/stale prescription review, currency acknowledgement, ambiguous historical amounts/snapshots, role ownership, and actual HTTP positive flows. Re-test on a physical device after building a fresh acceptance APK; no device result is claimed by this change alone.

### Reproducible historical upgrade test

On a *fresh dedicated* PostgreSQL database precisely named `shafaq_currency_upgrade_test`, reachable only over loopback and deliberately marked `SHAFQ_ISOLATED_TEST_DATABASE_V1`, run `NODE_ENV=test TEST_DATABASE_URL=... node scripts/verify-new-lira-upgrade.mjs` from the server root. It verifies the database marker/identity and empty schema before replaying baseline migrations and synthetic values, then applies candidate migrations. It never falls back to DATABASE_URL and refuses to mutate an existing schema. The test confirmed old order, payment and cash decimal values and states remain unchanged, all monetary units remain UNVERIFIED, and prior prescription acceptance does not fabricate assignment or item-review evidence.
