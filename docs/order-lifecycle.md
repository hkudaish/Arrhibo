# Order lifecycle (OMS layer)

Status: implemented on top of the shared infrastructure in `core/` (state-machine engine, outbox, durable jobs, audit). Code: `modules/orders/`, UI: `public/admin-ops.js`, `public/order-view.js`, `public/track.js`, tests: `scripts/test-orders.js`.

## 1. Audit (before the change)

| Area | Found | Gap |
|---|---|---|
| Invitation orders | `events` + `orders` (`pending/review/paid/cancelled`); payment gateways, bank-transfer review, affiliate commission; design approval, guests, distribution, RSVP and attendance already run as four state machines | `orders.status` only describes payment. Nothing tracks the order **before** payment, and "paid" was the end of the story |
| Service bookings | `bookings` + `booking_items` (frozen snapshot, per-supplier), status `requested/confirmed/cancelled/completed` set by an admin button | No payments, no supplier acknowledgement, no stages, no deadlines, no owner; "completed" was a button, not a fact |
| Cart | `localStorage` only | Lost with the browser; no abandoned-cart recovery; invisible to the team |
| WhatsApp | outbound templates (invites, OTP, welcome) and delivery-status webhook; `wa.me` links for customer-to-supplier hand-off | Inbound messages were discarded; no link between a conversation and an order |
| Monitoring | `audit_logs`, ops health for the outbox/jobs | No SLA, owner, next action, tasks, escalation or role dashboards for orders |
| Notifications | `notifications` (in-platform, customers only) | No rules, no channels per audience, no escalation record |

Reused as is: the workflow engine (optimistic lock, idempotency, immutable transitions, audit, events), outbox + jobs + the worker tick, the provider adapters (SMS / email / WhatsApp), `auth` roles, `gateway_config` for settings. Nothing was removed; `orders` and `bookings` stay and are **linked** to a case.

## 2. Architecture

One **case** per customer request, created the moment the request exists (website form, persisted cart, WhatsApp message, admin dashboard) and **before** payment. A case has **items**: one sub-workflow per service and supplier (the platform itself is a supplier). Every channel goes through the same functions in `modules/orders/service.js` and the same tables.

* `order` machine (aggregate `case:<id>`), baseline 01-14: `INITIATED → REQUIREMENTS → FEASIBILITY → QUOTED → CUSTOMER_CONFIRMED → PAYMENT_PENDING → ORDER_CONFIRMED → IN_FULFILMENT → SATISFACTION → CLOSED`; alternative paths: `PAYMENT_FAILED`, `CANCELLED`, `DISPUTED`, `REFUNDED`. Stages may be skipped when the channel already collected the information (the website form lands at `PAYMENT_PENDING`).
* `order_item` machine (aggregate `ci:<id>`), steps 08-12 per item: `PENDING → ASSIGNED → ACKNOWLEDGED → IN_PRODUCTION → IN_REVIEW → DELIVERED → QA_PASSED → ACCEPTED`; alternatives `REVISION`, `PARTIALLY_DELIVERED`, `SUPPLIER_UNAVAILABLE` (re-assignable), `CANCELLED`.
* The **parent stage is derived**: `ORDER_CONFIRMED → IN_FULFILMENT` when the first item starts, `→ SATISFACTION` when every non-cancelled item is accepted. Nobody sets it by hand.
* **A payment never completes an order.** `CLOSED` needs every item accepted **and** the books reconciled: `paid − refunded == value of the items that were not cancelled` (no balance owed, no refund due), plus the customer's rating (or a 3-day auto-close).
* Invitation orders have two items, **design** and **distribution**, driven by the existing approval and delivery workflows (`syncInvitation`): drafting → `IN_PRODUCTION`, awaiting the customer → `IN_REVIEW`, changes requested/rejected → `REVISION`, approved → `ACCEPTED`; sending → `IN_PRODUCTION`, results in → `DELIVERED`/`QA_PASSED`, accepted automatically 24 h after the event date.
* Read models: `cases`, `case_items` (stage, owner, SLA due, schedule), `case_tasks`, `case_log` (immutable timeline), `case_payments` (idempotent), `case_notifications`, `wa_inbound`, `carts`.

Integrity: one case per business request (`idem_key`: `order:<id>`, `booking:<id>`, `cart:<token>`, `wa:<message id>`), payments deduplicated by `idem_key`, over-refund refused, every move runs in one transaction with the engine's row lock and writes `workflow_transitions` + `case_log`, supplier access limited to their own items, customers only see their own case (public log only), a worker `backfill` creates a case for any order or booking that has none (this also migrates existing rows).

## 3. Monitoring: what every case and item carries

Reference (`ARB-YYYY-NNNNNN`), stage, owner (`team:ops`, `team:supervisor`, `admin:<id>`, `provider:<id>`, `customer`), SLA due time per stage, progress % (stages 0-30, items 30-92, rating 95, closed 100), next action + who must act + due, delay reason, hold flag, escalation level, money (total / required before confirmation / paid / refunded / balance / refund due / reconciled), tasks with owner and due time, approvals (design approval snapshots, customer confirmations on the timeline), correspondence (notes, WhatsApp messages, attachments), notifications sent, immutable audit trail.

SLA and wording per stage are plain data in `modules/orders/stages.js`.

## 4. Notifications and escalation

`stages.js` holds the default rules (event → audience → channels). The admin screen «العمليات والمتابعة ← قواعد الإشعارات» overrides them (stored in `gateway_config` key `orders.rules`).

* Channels: in-platform (immediate), SMS through the provider adapter, WhatsApp through an approved template with **one** body variable (set its name in the WhatsApp settings: «اسم قالب تحديثات الطلبات»), e-mail only where an address exists. A channel that is not configured is recorded as **skipped with its reason**, never silently dropped.
* Triggers: order created, quote ready, pending payment (reminders), payment failed / received, order confirmed, supplier assigned / unavailable, approval pending, deadline within 2 h, overdue, escalated, delivered, satisfaction request, completed, cancelled, refunded, new WhatsApp message, rescheduled, abandoned cart.
* Escalation (worker tick): past SLA → level 1 (notify the team) → after one more SLA period level 2 (supervisor task + SMS) → after three periods level 3 (operations manager). Manual tasks escalate on their own due time. Held cases are exempt. Every step is on the timeline.
* Abandoned carts: a persisted cart with a known phone becomes a case at once; reminders after 2 h, then +24 h, then +72 h of silence; released after 7 days. Unpaid service bookings are released after `ORDER_PAY_TIMEOUT_DAYS` (7). Unpaid invitation orders keep their reminders but are not auto-cancelled.

## 5. Screens and APIs

* Admin «العمليات والمتابعة»: KPI tiles, filters (stage, kind, overdue, escalated), board with SLA countdown, detail with next action, allowed stage moves (reason required where it matters), items per supplier with moves / rescheduling / reassignment / adding items, finance with pending-transfer matching and refunds, tasks, timeline, notification log. API: `/api/admin/cases*`, `/api/admin/case-items/*`, `/api/admin/case-tasks*`, `/api/admin/case-payments/:id/resolve`.
* Customer «طلباتي» on the dashboard and the public `/track` page (reference + phone): stage, progress, what is asked of the customer, items per supplier, amounts, timeline, confirm / pay / cancel / dispute / rate / accept / request revision / message. API: `/api/my/cases*`, `/api/track`.
* Supplier portal «الطلبات المسندة»: their items of confirmed orders, next step, moves (acknowledge, start, send for review, delivered, partial, unavailable). API: `/api/vendor/cases`, `/api/vendor/case-items/:id/move`.
* Cart: `PUT/GET /api/cart-sync`. Inbound WhatsApp: the existing `/webhooks/whatsapp` now files messages and attachment references on the customer's open case (or opens an `inquiry` case); the team completes the quote and confirms on the customer's behalf **with a recorded reason**.

## 6. Known limits (honest)

* WhatsApp business-initiated notifications need a Meta-approved template; without one that channel is skipped (in-platform and SMS still work). The platform does **not** read a customer's "yes" on WhatsApp as design approval: design approval stays an authenticated, hash-bound action; WhatsApp replies are filed for the team.
* WhatsApp attachments are stored as media references (id + type); fetching the binary from Meta is not implemented.
* Service bookings are still made by the customer contacting suppliers on WhatsApp for the deposit; the deposit is recorded by the team (or by a gateway when one is attached to bookings). Online card payment for bookings is not wired yet.
* Satisfaction rating is 1-5 with an optional note; no survey engine.
* Roles: admin, designer (design queue only), customer, supplier, system. A dedicated "operations manager / supervisor" login role does not exist yet: escalation targets are owners (`team:supervisor`, `team:operations-manager`) visible to admins.
