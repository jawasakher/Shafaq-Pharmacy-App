# Support tickets, complaints and incident reports

This feature replaces the placeholder contact action with an authenticated in-app operational support channel. It is not emergency dispatch, a clinical consultation, a prescription channel, a patient record, or a payment/refund authorization. No external notification or message is sent. Users are warned not to include health details, credentials, financial account details or prescriptions. For emergency care use the appropriate local emergency service, not this ticket system.

## Scope
- Customer creates GENERAL, ORDER, DELIVERY, PAYMENT or INCIDENT ticket with subject (1–120 characters, single line), description (1–2000 characters), optional order ID from their own orders. Server checks ownership, never links an unrelated order. No attachments.
- Customer can list and read only their own tickets, and append messages (1–2000 characters) while open/in review. Internal users cannot enter customer endpoints. MFA-authenticated ADMIN only can list queue metadata and explicitly load the support conversation; queue never includes subject, order ID, description/messages, customer ID or contact data. Admin detailed access is audited. Support endpoints never read prescriptions, consultation messages, patient files, payment instruments or full order records. A linked order ID is a reference only and not a transfer of ownership.
- Admin can append an operational reply and progress OPEN → IN_REVIEW → RESOLVED. Version 1 on creation; append/status changes increment version. RESOLVED is terminal. No reopen, transfer, SLA, emergency triage, cancellation, refund, return or compensation policy is presumed. If a ticket is reopened in the future it needs a separately approved workflow.
- A 100-message limit per ticket and search/list page cap (1–10000, max 50 records) bound resource exposure. Durable idempotency keys scoped to the customer (creation), or ticket/actor (mutation); replay of identical request returns current ticket, different request under the same key fails 409. Ticket lock and optimistic expectedVersion serialize concurrent edits. Only one matching version can succeed. Audit records actor, operation, version, category or previous/new status; no subject, description or message text in audit metadata. No mutation changes order, delivery or payment state.
- Existing MFA and account ownership guards are preserved; no new staff role is introduced before a permissions policy is approved.

## Contract
All responses use {success,data}. Queue data {items,page,limit,total}; item metadata includes id, category, status, version, createdAt, updatedAt; customer list also includes subject and orderId. Admin detail includes subject and orderId. Detail adds description and message list (id, authorRole, message, createdAt). Private actor IDs and idempotency fingerprints are never returned.
| Method | Path | Role |
|---|---|---|
| GET | /api/v1/support/tickets?page=&limit= | Customer, own list |
| POST | /api/v1/support/tickets | Customer, Idempotency-Key |
| GET | /api/v1/support/tickets/:id | Customer, own detail |
| POST | /api/v1/support/tickets/:id/messages | Customer, Idempotency-Key + message/expectedVersion |
| GET | /api/v1/admin/support/tickets?page=&limit=&status= | MFA admin, metadata |
| GET | /api/v1/admin/support/tickets/:id | MFA admin, audited detail |
| POST | /api/v1/admin/support/tickets/:id/messages | MFA admin, Idempotency-Key + message/expectedVersion |
| POST | /api/v1/admin/support/tickets/:id/status | MFA admin, Idempotency-Key + status/expectedVersion |

## Production readiness remains unresolved
Support transcripts are operational data and may contain inadvertently submitted sensitive text. Production activation requires explicit retention/deletion, encrypted database and backup/restore approval, incident-response escalation rules, restricted staff role/access policy, complaint service-level targets, rate/abuse limits appropriate for deployment, and approved refund/return/financial custody rules. No such approval is inferred from this candidate. The existing application-wide release gate remains mandatory; do not advertise a live support service until staffed and approved. Only synthetic data was used for acceptance.
