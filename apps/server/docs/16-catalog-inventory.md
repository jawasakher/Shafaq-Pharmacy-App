# Catalog and pharmacy inventory foundation (synthetic acceptance only)

## Scope and hard rollout gate

This candidate introduces structured, immutable product identities and pharmacy-reported availability. It contains **no official Syrian medicine data, prices, legal classification or medical advice**. There is no live catalog import, stock reservation/deduction, supplier integration, or automatic substitution. Production and development runtime cannot publish, edit, select or fulfill catalog products; public search is empty outside the isolated test runtime. The API verifies NODE_ENV=test plus the actual loopback PostgreSQL identity and marker on every catalog mutation/selection/read. Every publishable item must have an explicitly synthetic source reference. Merely setting an environment flag cannot activate a real catalog. Existing manual requests and independent medication/prescription review remain unchanged.

Before enabling production: obtain an authorized, versioned Ministry of Health catalog with package/strength identity, verified legal and prescribing status; verify professional licenses and administrative authority, approve source/version ingestion, correction/retirement and review policy; confirm pricing circulars and legal pharmacy workflow. The Ministry potential catalogue https://moh.gov.sy/drugs could not be verified; [SANA](https://sana.sy/health/2459684/) reports the pharmacists association warning to use authorized ministry/union pricing circulars, with [SANA reporting updated pricing circulars and package differences](https://sana.sy/health/2626026/). None is used as a product dataset or price authority here.

## Lifecycle and access

* Admin with existing authenticated internal session and MFA submits a structured DRAFT. Source reference/version and explicit identity are mandatory; normalized identity and optional barcode are unique. No edit-in-place or delete endpoint: correction requires a new reviewed identity, and lifecycle retirement preserves snapshots.
* Active PHARMACIST in an approved pharmacy independently records REVIEWED. OWNER role alone cannot review. Admin approval requires an eligible independent pharmacist review, records actor/timestamp and allows only synthetic publication. This is a test attestation, not proof of licensure or regulatory authorization.
* Admin may RETIRE with recorded actor/timestamp. Draft, REVIEWED and RETIRED are hidden from public search, blocked for selection and blocked at medication review/fulfillment gates. Authorized historical read continues.
* A pharmacy OWNER or PHARMACIST may view/update stock only with same-role active membership of that approved pharmacy. Stock records are private, versioned and audited. Public visibility uses approved/open pharmacy reports and never returns quantity, actor or version. Within the conservative 24-hour test freshness window, availability is a report only; absent or older reports become UNKNOWN, not OUT_OF_STOCK. A public listing with no pharmacy context summarizes fresh reports, not all pharmacies. No quantity is promised. Exact pharmacy availability must be confirmed manually in the quote. The 24h policy is a test-only assumption requiring production approval.
* Version 0 means no existing report; update requires expectedVersion, quantity and availability explicitly. AVAILABLE may have null quantity or positive known quantity; OUT_OF_STOCK requires zero; UNKNOWN requires null. Product row lock serializes both first insert and changes, including retirement. Conflicting write receives 409 and requires reload; no last-write-wins. Audit records old/new version, pharmacy and actor. Quantity remains in stock table.
* Customer selects ID plus exact tradeName; server copies complete catalog identity and provenance to OrderItem at admission, includes ID in idempotency fingerprint, and preserves the original manual request fingerprint when absent. No catalog identity can be silently substituted. Independent pharmacist still has to review the exact selected product fields and separate prescription decision; quote, confirmation and fulfillment remain PR8 gated. The snapshot does not constitute authorization or reservation.

## Endpoints

All paths are under /api/v1/catalog, use JSON envelope {success,data}. Public data fields are public product identity and availability, latest report time (nullable), paging metadata. Internal stock listing includes same identity plus private quantity, version, updatedAt and stale.

| Method | Path | Authorization |
|---|---|---|
| GET | /products?q=&page=1&limit=20&pharmacyId= | Public; only synthetic approved rows in marked test runtime |
| POST | /products | MFA admin; draft fields genericName, tradeName, strength, dosageForm, packageDescription, optional numeric barcode 8–14 chars, sourceReference, sourceVersion |
| POST | /products/:productId/review | Active pharmacist; body pharmacyId |
| POST | /products/:productId/approve | MFA admin; independent review |
| POST | /products/:productId/retire | MFA admin |
| GET | /pharmacies/:pharmacyId/stock?q=&page=1&limit=20 | Active same-role pharmacy member |
| PUT | /pharmacies/:pharmacyId/stock/:productId | Active same-role pharmacy member; availability, quantity, expectedVersion |

List page bounds: 1–10000, limit 1–50, search max 200 characters; normalized Arabic marks and alef variants, Unicode normalization/case folding, deterministic order. Catalog records have distinct stable identifiers; quantities and price are not inferred. No real patient or provider data was used. 
