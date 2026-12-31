# P0 identity and OTP hardening

## Required deployment configuration (no production deployment performed)

- Set `SHAFAQ_OTP_HASH_SECRET` to a new cryptographically random secret containing at least 32 characters through the deployment secret manager. No default. All server instances must use the same value. Rotation invalidates outstanding OTPs; wait for codes to expire or communicate that users need a new challenge. Test suites use synthetic random values and the mock delivery port.
- Configure the approved SMTP (`SMTP_USER`, `SMTP_PASS`, aliases `GMAIL_USER`, `GMAIL_PASS`) or approved EmailJS (`EMAILJS_SERVICE_ID`, `EMAILJS_TEMPLATE_ID`, `EMAILJS_PUBLIC_KEY`, `EMAILJS_PRIVATE_KEY`) provider through the secret manager. Legacy hardcoded EmailJS credentials existed in source; the owner must rotate/revoke exposed credentials, including any associated provider configuration. Do not copy credentials into source or logs. Review repository history and deployment access according to the owner's approved incident response process.
- The current delivery adapter supports email only. Existing accounts without a registered email cannot log in through it; an approved SMS provider or separately verified account recovery/enrollment workflow is needed. A newly supplied email proves mailbox ownership, not phone ownership; phone-only verification remains blocked until a real SMS provider exists. Internal accounts must be provisioned with a previously verified contact destination.
- Legacy active challenge rows are expired by a forward-only migration; existing records are retained. Legacy internal admin sessions without `mfaVerifiedAt` are rejected, requiring a fresh MFA login. No data reset is required.
- MFA encryption continues to require the current configured storage-signing secret; changing it requires a coordinated MFA recovery workflow for previously enrolled administrators.

## Residual concerns to review before release

- OTP issuance rate limit is process-local; multi-instance deployments need durable or shared rate-limiting and a documented abuse policy. OTP verification attempt count and MFA counters are durable in PostgreSQL.
- Pharmacy/driver eligibility is checked at internal login and resource-specific service authorization applies; audit every privileged resource operation for approval changes during active sessions. Approval/revocation across a user's multiple pharmacies still needs explicit acceptance tests.
- This patch does not establish phone ownership for email-only accounts and does not send real OTPs or notifications. Do not enable production before verifying the approved provider configuration and enrollment/recovery policy.
