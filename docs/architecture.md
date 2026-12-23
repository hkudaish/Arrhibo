# Invitation platform — architecture, audit and gap analysis

Status: **Phases 0 (audit), 1 (core infrastructure), 2 (design + approval), 3 (guests + distribution authorization), 4 (dispatch), 5 (RSVP + attendance) and 6 (dashboards, automation, quality) are implemented.**
Binding architecture: Modular Monolith + event-driven workflows + four independent state machines + transactional outbox +
durable jobs + immutable approval snapshots. No microservices.

## 1. Phase 0 — audit of the current app

| Area | Today | Gap against the target |
|---|---|---|
| Stack | One Express app (`server.js`) served as a single Netlify Function; PostgreSQL via `db.js`; vanilla-JS pages | Fits a modular monolith. No transaction helper existed (added: `db.tx`). |
| Auth | Unified phone-OTP for host/vendor/admin (`auth.js`), one hashed session | Roles map to customer / vendor / admin. **Missing:** designer, staff (gate) and guest-token roles; tenant isolation is by `user_id` only. |
| Events | `events` row = event + card settings, `guests` row per guest | Guest rows carry `rsvp`, `sent`, `wa_status`, `entered` as plain columns: four lifecycles collapsed into one row. |
| Design / approval | One uploaded card image per event (`event_cards`), edited in place | No templates, versions, review, approval or snapshots. Every edit silently changes what guests see. |
| Guest list | Add one by one; no import, duplicate detection, groups or approval | No snapshots, groups, validation or CSV/Excel import. |
| Delivery | `POST /api/events/:id/send-whatsapp` loops guests and calls Meta synchronously; status from `/webhooks/whatsapp` | No authorization step, batches, queue/retry or attempt history; no SMS/email; provider logic lives in `server.js`. The webhook's rank check is a good idea, now generalised by the delivery machine. |
| RSVP | `POST /api/pass/:token/rsvp` overwrites `guests.rsvp` | No history, deadline, tentative answer or companion count. |
| Attendance | `/api/gate/:gate/scan`: atomic counter on `guests.entered`, `scan_log` | The atomic update is solid and reusable. No staff identity, check-out, no-show or offline sync. |
| Async work | None (everything runs inside the request) | No outbox, queue, scheduler, retry or dead-letter. |
| Audit | `audit_logs` (offers module only) | Generalised: now also carries tenant, correlation id and non-numeric aggregate ids. |
| Providers | `whatsapp/` (Meta Cloud API, encrypted settings in `gateway_config`), `payments/` | WhatsApp is reusable as the first adapter; SMS and email adapters do not exist. |

Reusable as-is: the `whatsapp/` client and template config, `secretbox.js`, the guest `token` + QR route, the atomic gate scan, `audit_logs`, the auth module, the admin panel shell.

## 2. Reference analysis (hayyacom.com/ar, read 2026-11-22)

Facts from the pages read: WhatsApp is the primary channel, with **SMS as automatic fallback** when WhatsApp cannot deliver; guests are added from
contacts, manually, by Excel upload (template provided) or through a shared web link; one-tap accept/decline; automatic reminders before the event;
QR check-in with live entry statistics and post-event attendance reports; packages priced **per guest** (one invitation can cover up to 10 people);
catalog designs or a custom-design request, design included in every package; sub-accounts with separate guest limits; some packages send from the
provider's WhatsApp number, others from the customer's own. **No explicit design-approval step is described there** — that workflow comes from this
specification, not from the reference. Conference pages add registration forms, ticketing, badges and per-zone gates (out of scope).
Not read: the app guide (404), contact and legal pages.

Adopted for later phases: SMS fallback after a WhatsApp failure (a channel reaching `UNDELIVERABLE` triggers a job on the next channel), Excel/CSV import,
a tokenised shared guest-entry link scoped to one event, reminders as scheduled jobs, post-event attendance report.

## 3. Module map and ownership

| Module | Owns (writes) | Talks to others via |
|---|---|---|
| Identity & Access (`auth.js`) | users, admins, sessions | `req.user / req.admin` |
| Approval (Phase 2) | approval machine, requests/actions/snapshots | events `CustomerApproved`… |
| Guest Management (Phase 3) | guests, groups, guest-list snapshots | event `GuestListApproved` |
| Distribution (Phase 3) | authorizations, batches, schedules | reads snapshots by id; enqueues jobs |
| Messaging Providers (Phase 4) | delivery attempts/events, adapters | job handlers; provider webhooks -> delivery machine |
| RSVP / Attendance (Phase 5) | their machines and records | events |
| **Shared Infrastructure `core/`** | machine_states, workflow_transitions, domain_events, outbox, jobs, audit | imported as `require('./core')` only |

Rules: a module changes another module's data only through that module's exported function or an event it consumes.
`core/` imports nothing outside itself (checked by `scripts/test-core.js`).

## 4. Phase 1 infrastructure (implemented)

| File | Purpose |
|---|---|
| `core/state-machine.js` | Generic engine. One call atomically: allowed-transition table, role check, guard, optimistic lock (`expectedVersion` plus unique `(machine, aggregate, version)`), idempotency key, state write, append-only transition record, audit entry, outbox event(s). |
| `core/machines.js` | The four definitions (section 5). |
| `core/events.js` | `emit` (event + outbox row in the caller's transaction), `subscribe`, `drain` relay: leased, SKIP LOCKED, backoff, dead-letter after 8 attempts, per-consumer `event_consumptions` so a retry never repeats an effect. |
| `core/jobs.js` | Durable PostgreSQL queue: idempotency keys, leases and crash recovery, exponential backoff with jitter, max attempts, dead-letter, per-queue concurrency and per-minute rate, cancel by id or key prefix, stats. |
| `core/catalog.js` | The only list of domain events (the 25 required plus `CustomerRejected`). |
| `core/index.js` | Facade, `tick()` (relay events, then run due jobs), `/internal/worker/tick`, admin ops routes. |
| `netlify/functions/tick.mjs` | Scheduled function (every minute) that calls the tick endpoint. In dev, `scripts/dev.js` pumps every 2 s. |
| migration `20261121000000_core_platform.sql` | Additive tables. `domain_events` and `workflow_transitions` are protected by a trigger against UPDATE and DELETE. |

Operations API (admin only): `GET /api/admin/ops/health`, `/dead`, `/machines`, `/machines/:name/:id`; `POST /api/admin/ops/jobs/:id/retry|cancel`, `/api/admin/ops/events/:id/retry`.

**Deploy requirement:** set `WORKER_SECRET` on the site (the scheduled function and the endpoint share it). Without it the endpoint answers 401 and no asynchronous work runs.

**Delivery guarantee:** at-least-once. Duplicates are prevented by idempotency keys and consumer records; provider-side exactly-once is *not* claimed.

## 5. The four state machines

Each machine has its own aggregate and its own transition log, so one invitation can be *Design: Approved | Delivery: Delivered | RSVP: Accepted | Attendance: Checked in* at once.
Roles: customer, designer, admin, system (workers), provider (verified webhook), guest (token holder), staff (gate).
In Phase 1 the state lives in `machine_states`; from Phase 2 each domain entity gets its own status column, updated by the engine in the same transaction.
The authoritative matrix is `core/machines.js`; `GET /api/admin/ops/machines` prints it.

**Approval** (aggregate: invitation version). A revision creates a new version that starts at `DRAFT`; the other customer outcomes are final for their version.

| From | To | Roles | Notes |
|---|---|---|---|
| DRAFT | SUBMITTED_FOR_REVIEW | designer, admin, customer | DesignSubmittedForReview |
| SUBMITTED_FOR_REVIEW | INTERNAL_REVIEW | designer, admin | |
| INTERNAL_REVIEW | INTERNAL_CHANGES_REQUESTED | designer, admin | reason required |
| INTERNAL_REVIEW | AWAITING_CUSTOMER_APPROVAL | designer, admin | InternalReviewCompleted, CustomerApprovalRequested |
| INTERNAL_CHANGES_REQUESTED | DRAFT | designer, admin | |
| AWAITING_CUSTOMER_APPROVAL | CUSTOMER_APPROVED | **customer only** | must be signed in and approve the exact content hash shown; CustomerApproved |
| AWAITING_CUSTOMER_APPROVAL | CUSTOMER_CHANGES_REQUESTED | customer | reason required; signed in |
| AWAITING_CUSTOMER_APPROVAL | CUSTOMER_REJECTED | customer | reason required; signed in; CustomerRejected |
| CUSTOMER_APPROVED | APPROVAL_REVOKED | customer, admin | reason required; CustomerApprovalRevoked |

**Delivery** (aggregate: guest invitation + channel). Queued/sending need a currently valid authorization; sent needs a provider message id; delivered needs provider evidence and is impossible for manual shares. `OPENED` is an engagement event, not a status.

| From | To | Roles | Notes |
|---|---|---|---|
| NOT_PREPARED | READY, CANCELLED | system (cancel: also customer, admin) | |
| READY | SCHEDULED, QUEUED | system | authorization required |
| READY | CANCELLED | system, customer, admin | |
| SCHEDULED | QUEUED | system | authorization required |
| SCHEDULED | CANCELLED, EXPIRED | system (cancel: also customer, admin) | |
| QUEUED | SENDING | system | authorization re-checked at dispatch |
| QUEUED | CANCELLED, EXPIRED | system (cancel: also customer, admin) | |
| SENDING | SENT | system, provider | provider message id (or manual share) |
| SENDING, SENT | FAILED | system, provider | |
| SENT | DELIVERED | system, provider | provider evidence; never for manual shares |
| FAILED | RETRYING | system | authorization required |
| FAILED | UNDELIVERABLE | system, provider | final |
| RETRYING | SENDING | system | authorization required |
| RETRYING | UNDELIVERABLE, CANCELLED | system (cancel: also customer, admin) | |

DELIVERED, UNDELIVERABLE, CANCELLED and EXPIRED are final, so late or out-of-order callbacks cannot move a status backwards.

**RSVP** (aggregate: guest invitation). Answers may change until the deadline; the transition log is the response history. Tentative is configurable. First answer emits `GuestRSVPSubmitted`, later ones `GuestRSVPChanged`.

| From | To | Roles | Notes |
|---|---|---|---|
| PENDING_RESPONSE | ACCEPTED, DECLINED, TENTATIVE | guest, customer, admin | before the deadline |
| ACCEPTED, DECLINED, TENTATIVE | any other answer | guest, customer, admin | before the deadline |
| PENDING_RESPONSE, TENTATIVE | RSVP_EXPIRED | system | only after the deadline |

**Attendance** (aggregate: guest invitation).

| From | To | Roles | Notes |
|---|---|---|---|
| NOT_CHECKED_IN | CHECKED_IN | staff (valid token), admin/customer (manual, reason recorded) | GuestCheckedIn; a repeat is refused |
| NOT_CHECKED_IN | NO_SHOW | system | only after the attendance cutoff |
| CHECKED_IN | CHECKED_OUT | staff, admin | only when check-out is enabled; GuestCheckedOut |
| CHECKED_OUT | CHECKED_IN | staff, admin | re-entry enabled; reason required |
| NO_SHOW | CHECKED_IN | staff, admin | late arrival; reason required |

## 6. Domain event catalog

Envelope: `id` (uuid), `type`, `aggregate_type`, `aggregate_id`, `aggregate_version`, `tenant_id`, `correlation_id`, `causation_id`, `actor`, `payload`, `occurred_at`. Immutable.

`InvitationCreated`, `InvitationVersionCreated`, `DesignSubmittedForReview`, `InternalReviewCompleted`, `CustomerApprovalRequested`, `CustomerApproved`,
`CustomerChangesRequested`, `CustomerRejected`, `CustomerApprovalRevoked`, `GuestListValidated`, `GuestListApproved`, `DistributionAuthorized`,
`DistributionAuthorizationRevoked`, `DeliveryScheduled`, `DeliveryQueued`, `DeliveryStarted`, `DeliverySent`, `DeliveryConfirmed`, `DeliveryFailed`,
`DeliveryRetryScheduled`, `InvitationOpened`, `GuestRSVPSubmitted`, `GuestRSVPChanged`, `GuestCheckedIn`, `GuestCheckedOut`, `EventClosed`.

The four machines emit their events today. The rest (`InvitationCreated`, `InvitationVersionCreated`, `GuestList*`, `Distribution*`, `InvitationOpened`, `EventClosed`) are emitted by modules that arrive in Phases 2–5.

## 7. Migration plan and honest status

| Phase | Deliverable | State |
|---|---|---|
| 0 | Audit, gap analysis, architecture | done (this file) |
| 1 | State machines, outbox, jobs, audit, scheduler, ops API, tests | done |
| 2 | Templates, versions, internal review, customer approval UI, immutable snapshots (content hash), revisions | done (section 8) |
| 3 | Guest groups, import, validation, list snapshots, distribution authorization and scheduling | done (section 9) |
| 4 | Provider adapters (WhatsApp existing, SMS, email), batch dispatch jobs, webhook -> delivery machine, retries, SMS fallback | done (section 10) |
| 5 | Guest page, RSVP history, secure QR tokens, scanner staff identity, offline sync, reports | done (section 11) |
| 6 | Customer/admin dashboards, notifications, analytics, load and security testing | done (section 12) |

Existing behavior is untouched in Phase 1: the legacy `guests.rsvp / sent / wa_status / entered` columns keep working. In Phases 3–5 each one is migrated by dual-write, then reads move to the machines, then the column is retired.

Known limits of this phase:
- Concurrency (row locks, unique-index races) was exercised on a local PGlite database, which serves all connections from one session, so those two tests run back-to-back there. Re-run against a real Postgres before relying on it: `TEST_DATABASE_URL=<empty disposable db> node scripts/test-core.js`.
- The Phase 2 screens (customer design page, staff design queue) were checked only through the API tests and syntax checks, not in a browser; look at them once before release.
- The interface is Arabic only; the card renderer supports English (LTR) content, but English screens are not built.
- The reference site was read from four public pages only.

## 8. Phase 2 — invitation design and approval (implemented)

Module: `modules/invitations/` (`content.js` fields, cleaning, readiness checks, content hash; `render.js` safe HTML card; `service.js` rules; `index.js` HTTP). Migration `20261122000000_invitation_design.sql`.

**Data:** `invitation_templates` (six seeded: classic/modern wedding, graduation, newborn, national day, general), `invitations` (one per design effort, owned by the customer = tenant), `invitation_versions` (content JSON, hash, lock, `approval_status` read-model), `approval_requests`, `approval_actions` (comments, assignments), `approval_snapshots` (immutable evidence), `notifications`. `admins.role` adds the **designer** role.

**Flow:** customer picks a template -> draft (prefilled from the event) -> edit (optimistic `rev`) -> submit -> internal review (manual by a designer/admin, or automatic when configured and all blocking checks pass; setting `designReview`) -> *send to customer* freezes the content (SHA-256 hash, `locked_at`) and opens an approval request + notification -> customer **approve / request changes / reject**.
Changes requested create revision N+1 (a copy, state DRAFT, same designer); any change after approval is also a new version that needs approval again; the previously approved version stays the current one until the new one is approved.

**Evidence and guarantees (all covered by `scripts/test-invitations.js`, 25 checks):**
- approval is by the signed-in customer only, on the hash they were shown; admins, designers, other customers, anonymous users and an admin "viewing as the customer" are refused;
- a frozen version cannot be changed or deleted, even by direct SQL (trigger); `approval_snapshots` is append-only; each snapshot records customer, content, hash, method (`authenticated_session`), time, IP, user agent and a session reference;
- a repeated Approve click replays instead of acting twice; a stale editor is refused; one open revision per design;
- tenant isolation on every route; guests only ever see the approved snapshot (`GET /api/pass/:token` returns `design` only from an approved snapshot, never a draft);
- every step is in `workflow_transitions`, `audit_logs` and the outbox as the catalog events (`DesignSubmittedForReview`, `InternalReviewCompleted`, `CustomerApprovalRequested`, `CustomerApproved`, `CustomerChangesRequested`, `CustomerRejected`, `CustomerApprovalRevoked`, `InvitationCreated`, `InvitationVersionCreated`).

**Screens:** `/design/:eventId` (customer: template picker, editor with preview, status, approval panel, revision history, timeline); admin tab «التصاميم» (queue, preview, review actions, designer assignment, review mode, templates); designers see only that tab. Dashboard cards link to the design page.

**Not in Phase 2 (by design):** authorizing distribution (Phase 3) — design approval alone never sends anything and nothing sends yet; approval does not require a fresh code at the moment of approving (an authenticated session is the recorded method; a step-up code is a possible hardening); the old per-event uploaded card image still works when no approved design exists.

## 9. Phase 3 — guests and distribution authorization (implemented)

Modules: `modules/guests/` (`parse.js` CSV + minimal xlsx reader, `rules.js` validation / duplicates / list hash, `service.js`, `index.js`) and `modules/distribution/` (`service.js`, `index.js`).
Migration `20261123000000_guests_distribution.sql`. Distribution reads the other modules only through their contracts (`invitations.approvedDesign`, `guests.latestSnapshot / currentHash`).

**Guest management.** `guests` gains `group_id` and `email`; new `guest_groups`. Customers add, edit, bulk-edit (group, companions, delete), group and search guests; the legacy dashboard and gate scanner keep reading the same table.
Import takes CSV (comma / semicolon / tab) or .xlsx (Arabic or English headers; numeric phone cells repaired; a hostile or corrupt zip is refused with a 422, decompressed size capped at 8 MB, 900 KB upload, 2000 rows). *Preview* writes nothing; *commit* re-validates every row on the server and ignores any status the client claims. Rules: a guest needs a valid phone or e-mail; companions are clamped to the event allowance; duplicates (same phone or e-mail) are flagged, skipped by default and addable on request; the plan's guest quota is enforced.
**List approval.** The customer approves the exact list they reviewed (hash). That writes an immutable, versioned `guest_list_snapshots` row (who, when, method, IP, user agent, session reference) and emits `GuestListValidated` + `GuestListApproved`. Approving the same list again returns the same snapshot; editing the list afterwards marks the approval stale and requires a new version. Invalid contacts, an empty list and a stale hash block approval; an admin "viewing as the customer" cannot approve.

**Distribution authorization (separate from design approval).** `POST /api/events/:id/distribution/authorize` needs: a paid event, a still-valid approved design, the latest approved list equal to the current list, and the customer's own sign-in. The customer submits the design hash and list hash they saw; a mismatch is refused. The record binds design snapshot + list snapshot + channels (WhatsApp, SMS, e-mail) + timing (now / scheduled) + cost estimate (unit prices set by an admin) and is protected by triggers: the terms can never change and it cannot be deleted; only its status can move to *revoked*, never back.
A repeated click returns the same authorization (idempotency key over the terms, checked before anything else). The same guest and channel is never queued twice for one design, but cancelled / failed / undeliverable ones can be sent again. Guests without a contact for a channel are counted and skipped.
**Delivery preparation.** Authorizing creates one batch, one `guest_invitation` per guest and one `guest_delivery` per guest and channel with set-based SQL (no per-guest round trips). Background jobs (`distribution.prepare`, 50 deliveries at a time) then move each delivery `NOT_PREPARED -> READY -> QUEUED`, or `SCHEDULED` for a scheduled send; `distribution.release` moves them to `QUEUED` at the chosen time. Every step runs under a shared lock on the authorization and re-checks it, so a concurrent revoke waits and nothing is advanced after it; the delivery machine independently refuses `QUEUED` without a valid authorization.
**Revocation.** The customer (with a reason) or an admin revokes an authorization; the same happens automatically, by the consumer of `CustomerApprovalRevoked`, when the design approval it rests on is revoked. Pending jobs are cancelled, a `distribution.cancel` job moves every unsent delivery to `CANCELLED`, history is kept, and the customer is notified when someone else revokes. Guests with a delivery in progress cannot be deleted until then.
**Integrity.** An admin can no longer delete an event that has locked designs, approved lists or authorizations (409) — that evidence is kept. `jobs.cancel*` now accepts a transaction handle.

**Screens.** `/distribute/:eventId`: list with search / groups / bulk bar, Excel/CSV import with preview, list approval, the authorization panel (approved design preview, channels with eligible counts, now / schedule, estimated cost, explicit confirmation, *Authorize & send now*, *Authorize & schedule*, *Return for changes*), and the authorization history with progress and revoke. Admin tab «الإرسال»: unit prices and all authorizations with revoke. Dashboard cards link to the page.

**Tests:** `scripts/test-distribution.js` (33 checks) covers import edge cases, tenant isolation, approval and immutability, authorization refusals, the double-click, scheduling, revocation (customer, admin, automatic on design revoke, race before the job runs) and the delete guards.

**Not in Phase 3 (by design).** Nothing is sent: a delivery stops at `QUEUED` (the screen says so). Provider adapters, dispatch jobs, webhooks, retries, delivery attempts and SMS fallback are Phase 4 — that phase starts as a consumer of `DeliveryQueued`. Manual link sharing as a channel is also Phase 4. Cost figures are estimates from admin-set unit prices, not provider billing. Uploads share the 1 MB JSON body limit, which is why the import cap is 900 KB.

## 10. Phase 4 — dispatch (implemented)

Module `modules/dispatch/` (`service.js`, `index.js`, `providers/`). Migration `20261124000000_dispatch.sql`. It consumes the Delivery machine; it never decides who may be sent to (that is the authorization) and never writes a status except through the engine.

**Flow.** `DeliveryQueued` (outbox) -> consumer enqueues `dispatch.send` (key `send:<delivery>:v<machine version>`) -> the job
1. *claims* in one transaction: shared lock on the authorization, state must be QUEUED/RETRYING, authorization must still be valid, then `SENDING` + an open `delivery_attempts` row; a replay or a second worker finds another state and does nothing;
2. calls the provider **outside any transaction**;
3. records the result in a second transaction: `SENT` (provider message id required by the machine), or `FAILED` -> `RETRYING` (backoff, max 3 attempts, only while the authorization is valid) / `UNDELIVERABLE`.

**Failure classes** (`providers/errors.js`): *transient* (429, 5xx, connection refused) is retried; *permanent* (invalid number, rejected) is not; *unknown* (timeout, or a worker that died between claim and result) stops at `FAILED` with `UNKNOWN_OUTCOME`, is **never resent automatically** and triggers no fallback — the message may already have been delivered. `maintain()` (a core tick hook) recovers stale `SENDING` rows after 10 minutes.

**Providers** (one file each, interface `{ name, channel, configured(), send(msg), webhook? }`): WhatsApp through the existing Meta connector; SMS through Twilio (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_MESSAGING_SERVICE_SID` or `TWILIO_FROM`); e-mail through Resend (`RESEND_API_KEY`, `EMAIL_FROM`, `RESEND_WEBHOOK_SECRET`); a sandbox (`DISPATCH_SANDBOX=1`, refused when `NODE_ENV` or `CONTEXT` is production) for development and tests. A channel with no configured provider keeps its deliveries `QUEUED`; the job retries and then dead-letters visibly in operations instead of consuming the guest.

**Callbacks.** `POST /webhooks/dispatch/twilio|resend` and the existing `/webhooks/whatsapp` verify the provider's signature (Twilio HMAC-SHA1 over URL + params; Svix HMAC-SHA256 with a 5-minute replay window; Meta HMAC-SHA256), then store every event in `provider_events` (unique per provider + the provider's own event key, so repeats are no-ops) and apply it: *delivered/read* -> `DELIVERED` with the event key as the evidence id; *failed* -> `FAILED` -> `UNDELIVERABLE`. Statuses only move forward: a late "sent", or a failure after delivery, is kept as evidence with outcome `noop`/`ignored_late` and changes nothing. A callback that arrives before our own send is committed waits (unprocessed) and is applied right after the commit or on the next tick; unmatched ones expire after a day.

**SMS fallback** is a term of the authorization (`fallback`, frozen by the trigger, part of the idempotency key) and needs WhatsApp + SMS. The SMS delivery of a guest who also gets WhatsApp is created `held` and stays `READY`; it is released (`READY` -> `QUEUED`, `DeliveryFallbackTriggered`) only when that guest's WhatsApp delivery ends `UNDELIVERABLE` (directly or from a provider callback), and cancelled when WhatsApp is confirmed `DELIVERED`. Revoking cancels held deliveries like any other unsent one. The cost estimate is an upper bound.

**Manual sharing** is a channel (`manual`). Deliveries stay `QUEUED`; the customer gets each guest's link while the authorization is valid and presses "shared", which records `SENT` with `manual: true`. The machine refuses `DELIVERED` for manual shares, and an admin viewing as the customer cannot press it.

**Screens.** The distribution page gains the SMS-fallback switch, a manual-share channel and dialog, a live delivery table (filter by status, polling while anything is in flight, per-delivery history and provider attempts). Admin «الإرسال» shows provider readiness (sandbox is labelled), status totals, unmatched callbacks and recent failures.

**Tests:** `scripts/test-dispatch.js` (22 checks): happy path, replayed job, retry then success, bounded retries, permanent failure, timeout as unknown outcome, fallback (held / released / cancelled / frozen / revoked), callbacks (evidence, duplicates, out-of-order, late failure, waiting callbacks, expiry), Twilio / Resend / WhatsApp signatures, revoke between queued and claimed, crash recovery, manual sharing (including impersonation and tenant isolation), views.

**Not in Phase 4.** The Twilio and Resend adapters follow the providers' documented APIs but have **not** been exercised against live accounts (the sandbox and signature checks are tested; the real HTTP calls are not). Jobs run one at a time per tick, so throughput is bounded by provider latency and the one-minute schedule. No opt-out / suppression list, no quiet hours, no per-provider rate limits beyond the queue-wide `DISPATCH_RATE_PER_MIN`, and the `EXPIRED` delivery state is not yet produced. WhatsApp uses the single approved invite template; per-event template content is unchanged.

## 11. Phase 5 — RSVP and attendance (implemented)

Modules `modules/rsvp/` and `modules/attendance/`; migration `20261125000000_rsvp_attendance.sql`. Both machines use the aggregate `gi:<guest_invitation id>` and are independent of each other and of delivery.

**RSVP.** A guest answers through their own pass link (`POST /api/pass/:token/rsvp`: yes / no / maybe + companions + wish). The guest is identified by the token alone and acts as role `guest`; the machine guard enforces the deadline and whether "maybe" is enabled. Answers can change until the deadline (history is the transition log; same answer with a new wish is not a transition). Companions are clamped to the guest's allowance. After the deadline the tick moves unanswered (and "maybe") invitations to `RSVP_EXPIRED`, which is final; accepted/declined answers stay. The event owner can record an answer for a guest — always with a reason, even after the deadline unless it already expired, never while an admin is viewing as the customer.
**Opened.** The first load of the pass page of an invitation sent through the new flow records `opened_at` and emits `InvitationOpened` once.

**Attendance.** The gate scan (`POST /api/gate/:gate/scan`) now goes through the Attendance machine: first scan `NOT_CHECKED_IN -> CHECKED_IN` (role `staff`, token proven by the gate link); companions can arrive separately (the head count `guests.entered` is updated atomically and caps at 1 + companions, so two scanners cannot both admit the last person); a full card is a duplicate. Check-out (`POST /api/gate/:gate/checkout`) and re-entry exist only when the event enables them; re-entry never inflates the head count. After the event's attendance cutoff the tick marks guests who never arrived (and did not decline) `NO_SHOW`; a late arrival is admitted with a recorded reason. The owner can admit a guest manually (reason required, written to the scan log and the transition log); no-shows and checked-out guests need the gate or an admin. RSVP and attendance are deliberately unrelated: a guest who declined can still be admitted, an accepted one can be a no-show. Guests that were never distributed through the new flow (no guest invitation) keep the original RSVP and gate behaviour.

**Event rules** (`events.rsvp_deadline, rsvp_tentative, attendance_cutoff, checkout_enabled, reentry_allowed`) are set by the owner and audited; they are read by the machine guards at transition time, so changing them affects future answers only.

**Screens.** Pass page: companions selector, "maybe" when enabled, deadline notice, expired state, error messages. Distribution page, new panel «الردود والحضور»: funnel (invited, sent, delivered with evidence, opened, accepted, tentative, declined, no reply, confirmed people, entered, no-show), rules form, per-guest table with "answer on behalf" and "manual admission".

**Tests:** `scripts/test-engagement.js` (14 checks): answering, clamping, changing, history and events, "maybe" gate, deadline and expiry, answering on behalf (reason, tenant, impersonation), legacy guests, opened-once, scan and partial entries, concurrent scans, declined-but-admitted, no-show and late arrival, checkout and re-entry, manual admission, funnel and privacy.

**Not in Phase 5.** The scanner page has no check-out button (the API exists). The head count does not decrease on check-out, so "inside now" on the legacy gate counter means "entered so far". Reminder messages to non-responders are Phase 6 (automation). Guest RSVP has no rate limit beyond the unguessable token. A guest who is invited twice for the same event (two designs) answers on the newest invitation only.

## 12. Phase 6 — dashboards, automation and quality (implemented)

Modules `modules/reminders/` and `modules/insights/`; migration `20261126000000_automation.sql`. Insights is a pure read model: it owns no business state, only notifications.

**Reminders.** A reminder is not a new permission: it is a delivery with `kind='reminder'` under the SAME active, still-valid authorization, in its own batch (`distribution_batches.kind='reminder'`), driven by the same `distribution.prepare` job and the same dispatch path as the invitation. Revoking the authorization or the design approval stops it. Who gets one: guests whose RSVP is still pending, not checked in, who were really reached (SENT/DELIVERED, never "manual"), over the channel that reached them (delivered beats sent); at most `REMINDER_MAX` (3) per guest, at least `REMINDER_MIN_HOURS` (24) apart; never after the RSVP deadline. A double click is harmless (the second finds nobody eligible). The owner sends one from the distribution page (blocked while an admin views as the customer) or sets "automatic reminder N hours before the deadline"; a tick hook sends that one automatic reminder once (and only retries while no live authorization exists). Changing the deadline or the hours re-arms it.

**Notifications.** Event consumers write in-app notifications: a delivery that ends UNDELIVERABLE (new event `DeliveryUndeliverable`) notifies the owner once per authorization and the count is updated in place (no flood); an automatic reminder is announced. Existing ones (approval requested, authorization revoked) are unchanged. They show on the customer dashboard with "mark all read".

**Customer dashboard** (`GET /api/me/dashboard`): all of the owner's events in a fixed number of queries (no per-event loop): guests, invited, sent, delivered (with provider evidence), opened, accepted/declined/maybe/no reply, confirmed people, attended, no-show, unreached, plus "needs your attention" (design awaiting approval, guests not reached, deadline close with unanswered guests). **Event analytics** (`GET /api/events/:id/analytics`): daily series (Asia/Riyadh days) of sent / delivered / opened / responded / checked-in, per-channel reached vs delivered vs failed, median response time, and how many answered after a reminder. Manual shares are never counted as delivered.

**Admin dashboard** (`GET /api/admin/insights`, tab «المؤشرات والتنبيهات»): events, approvals by state, authorizations, deliveries by state, 7-day success per channel, top errors, RSVP/attendance totals, outbox and job health, and alerts (dead jobs/events, outbox or job lag, deliveries queued for 15+ minutes, failure rate above 20% over 20+ messages).

**Monitoring.** `GET /healthz` (public, up/down only, checks the database). `GET /internal/metrics` (Prometheus text, `Authorization: Bearer $WORKER_SECRET`): outbox age, dead/overdue jobs, oldest queued delivery, deliveries by state, active alerts; no personal data.

**Performance.** Indexes for the reminder, funnel and status queries (`guest_invitations(invitation_id, rsvp_status)`, `guest_deliveries(delivery_status, created_at)`, reminder lookups, unread notifications). A 3000-guest event answers the dashboard, funnel, analytics and reminder preview each in well under 2.5 s in the test.

**Quality.** `scripts/test-automation.js` (13 checks): reminder eligibility, interval and maximum, concurrency, authorization/deadline/tenant/impersonation guards, automatic reminder once, notifications, dashboards and analytics against the underlying data, admin alerts appearing and clearing, health/metrics access, an anonymous + cross-tenant sweep over every endpoint added in Phases 3–6, webhook and worker-tick signature checks, pass-page privacy, and the 3000-guest timing. All earlier suites still pass.

**Not in Phase 6 / honest limits.** The interface is Arabic only (acceptance item 16 asks for Arabic and English — not built). No browser-driven end-to-end test (screens were checked by API tests and syntax checks). The performance test uses a local PGlite, not production Postgres sizing. Metrics are scraped on demand, not pushed; there is no log shipping or paging integration — alerts are shown on the admin tab and in `/internal/metrics`. Reminders are per-guest, not per-channel fallbacks, and there is no opt-out/suppression list or quiet hours.

## 13. Deployment and maintenance

1. **Migrations.** Netlify DB applies `netlify/database/migrations` on deploy: `20261121` (core) through `20261126` (automation). All are additive; none rewrites existing data.
2. **Environment.** `WORKER_SECRET` (required: worker tick and metrics). Providers: WhatsApp via the existing connector; `TWILIO_*` and `RESEND_*` for SMS/email, with callbacks at `/webhooks/dispatch/twilio` and `/webhooks/dispatch/resend`. Never set `DISPATCH_SANDBOX` in production (it is refused there). Optional tuning: `DISPATCH_MAX_ATTEMPTS`, `DISPATCH_STALE_SEC`, `DISPATCH_BACKOFF_SEC`, `DISPATCH_RATE_PER_MIN`, `REMINDER_MAX`, `REMINDER_MIN_HOURS`, `OUTBOX_MAX_ATTEMPTS`.
3. **Scheduler.** The Netlify scheduled function `tick.mjs` drives events, jobs and maintenance hooks (stale-send recovery, RSVP expiry, no-show, automatic reminders). If it stops, the admin alert "OUTBOX_LAG" appears within two minutes.
4. **Daily checks.** Admin → المؤشرات: no red alerts; dead jobs/events are retried or cancelled under Operations (`/api/admin/ops/*`); provider health under the distribution tab.
5. **Incident: sending must stop.** Revoke the authorization (customer or admin); queued deliveries are cancelled and nothing in flight is re-sent. Unknown outcomes are never auto-resent: review them in the delivery panel.
6. **Backups/rollback.** Rely on the database's point-in-time restore. Schema changes are forward-only; to roll back the app code, redeploy the previous build (new columns are ignored by it).


## Order lifecycle (OMS layer)

One trackable case per request from the first click, sub-workflows per service and supplier, SLA/escalation and reconciliation: see [order-lifecycle.md](order-lifecycle.md).
