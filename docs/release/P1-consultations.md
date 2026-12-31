# P1 Consultation workflow and confidentiality

## Evidence and scope
- `apps/server/docs/03-state-transition-matrix.md`, section 10 requires explicit REQUESTED → ASSIGNED → IN_PROGRESS, waiting/customer-response, completion, cancellation before start, single active consultation, atomic transitions, and private content.
- `02-permission-matrix.md`, `04-erd.md` sections 17–18, `01-decision-log.md` D-007 and D-021, and customer/pharmacy UI SRS CUST-06/PHAR-04 prohibit clinical access to ordinary staff, owner/admin, driver, and unrelated customers. The current model gives distinct OWNER and PHARMACIST roles: only currently assigned active PHARMACIST has clinical access.
- Previous customer list/form/chat were static/local only. The pharmacy screen could not claim requests or call its message POST correctly. Backend assignment skipped the ASSIGNED state.

## Implementation
- Metadata-only lists/assignment responses; owner can enumerate eligible pharmacist names and assign an eligible pharmacist, not read patient details. Participant-only GET detail/chat rechecks approved pharmacy and active pharmacist membership. Phone/email are not included in consult responses.
- Explicit state actions according to the matrix, with serializable transactions, conditional state updates, row locks, assignment history, single active consultation database index, and atomic waiting-customer message response. No new state or migration required.
- Client uses the real API for list, request, chat, queue, assignment, start/wait/complete/cancel. No locally invented messages or online claim. Clinical content is cleared on navigation or failed reauthorization.
- Contract in `05-openapi.yaml` updated for these implemented consultation paths. Validation bounds follow documented age/text limits; medication/allergy fields may be omitted consistent with the existing DTO, without implying negative medical history.

## Remaining release decisions
- SRS specifies EXPIRED when the permitted REQUESTED/ASSIGNED duration elapses, but does not define the duration or the scheduler/ownership policy. No automated expiry or reassignment threshold was invented. Owner must approve these policy values and blocked IN_PROGRESS consultation recovery after pharmacist removal/suspension; ordinary users cannot bypass the matrix to resolve these exceptions. The existing retention policy must be applied once approved lifecycle rules are defined.
- No medical advice generation or clinical-service guarantee is provided; this is a private human pharmacist communication workflow. Notifications/push, real patient data and external delivery were not used.
