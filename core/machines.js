'use strict';
// The four independent state machines. They share the engine, never a status column or each other's states:
//   approval   aggregate = invitation version        delivery   aggregate = guest_invitation:channel
//   rsvp       aggregate = guest invitation          attendance aggregate = guest invitation
// Roles: customer (the authenticated event owner), designer, admin, system (workers), provider (verified webhook), guest (token holder), staff (gate).
const { defineMachine } = require('./state-machine');

const AP = 'approval', TEAM = ['designer', 'admin'];

const approval = defineMachine({
  name: 'approval', aggregateType: 'invitation_version', initial: 'DRAFT',
  states: ['DRAFT', 'SUBMITTED_FOR_REVIEW', 'INTERNAL_REVIEW', 'INTERNAL_CHANGES_REQUESTED', 'AWAITING_CUSTOMER_APPROVAL', 'CUSTOMER_CHANGES_REQUESTED', 'CUSTOMER_REJECTED', 'CUSTOMER_APPROVED', 'APPROVAL_REVOKED'],
  // A revision after customer feedback is a NEW version that starts at DRAFT, so CUSTOMER_* outcomes (other than approval) are final for their version.
  transitions: {
    DRAFT: { SUBMITTED_FOR_REVIEW: { roles: [...TEAM, 'customer'], emits: ['DesignSubmittedForReview'] } },
    SUBMITTED_FOR_REVIEW: { INTERNAL_REVIEW: { roles: [...TEAM, 'system'] } }, // 'system' only for the configurable automatic review
    INTERNAL_REVIEW: {
      INTERNAL_CHANGES_REQUESTED: { roles: TEAM, reason: true },
      AWAITING_CUSTOMER_APPROVAL: { roles: [...TEAM, 'system'], emits: ['InternalReviewCompleted', 'CustomerApprovalRequested'] },
    },
    INTERNAL_CHANGES_REQUESTED: { DRAFT: { roles: TEAM } },
    // Only the authenticated customer decides, and only on the exact content they were shown (hash of the version).
    AWAITING_CUSTOMER_APPROVAL: {
      CUSTOMER_APPROVED: { roles: ['customer'], guard: (c) => c.authenticated === true ? (c.versionHash && c.versionHash === c.shownHash ? true : 'The design changed after it was shown — review the current version') : 'Customer sign-in is required', emits: ['CustomerApproved'] },
      CUSTOMER_CHANGES_REQUESTED: { roles: ['customer'], reason: true, guard: c => c.authenticated === true || 'Customer sign-in is required', emits: ['CustomerChangesRequested'] },
      CUSTOMER_REJECTED: { roles: ['customer'], reason: true, guard: c => c.authenticated === true || 'Customer sign-in is required', emits: ['CustomerRejected'] },
    },
    CUSTOMER_APPROVED: { APPROVAL_REVOKED: { roles: ['customer', 'admin'], reason: true, emits: ['CustomerApprovalRevoked'] } },
  },
});

// Delivery: one machine per guest and channel. Evidence rules: nothing is DELIVERED without a provider receipt, and
// nothing is QUEUED/SENDING without a currently valid distribution authorization (checked by the caller, enforced here).
const SYS = ['system'], PROV = ['system', 'provider'];
const authorized = c => c.authorizationValid === true || 'No valid distribution authorization';
const delivery = defineMachine({
  name: 'delivery', aggregateType: 'guest_delivery', initial: 'NOT_PREPARED',
  states: ['NOT_PREPARED', 'READY', 'SCHEDULED', 'QUEUED', 'SENDING', 'SENT', 'DELIVERED', 'FAILED', 'RETRYING', 'UNDELIVERABLE', 'CANCELLED', 'EXPIRED'],
  transitions: {
    NOT_PREPARED: { READY: { roles: SYS }, CANCELLED: { roles: [...SYS, 'customer', 'admin'] } },
    READY: { SCHEDULED: { roles: SYS, guard: authorized, emits: ['DeliveryScheduled'] }, QUEUED: { roles: SYS, guard: authorized, emits: ['DeliveryQueued'] }, CANCELLED: { roles: [...SYS, 'customer', 'admin'] } },
    SCHEDULED: { QUEUED: { roles: SYS, guard: authorized, emits: ['DeliveryQueued'] }, CANCELLED: { roles: [...SYS, 'customer', 'admin'] }, EXPIRED: { roles: SYS } },
    QUEUED: { SENDING: { roles: SYS, guard: authorized, emits: ['DeliveryStarted'] }, CANCELLED: { roles: [...SYS, 'customer', 'admin'] }, EXPIRED: { roles: SYS } },
    SENDING: { SENT: { roles: PROV, guard: c => !!c.providerMessageId || c.manual === true || 'The provider did not return a message id', emits: ['DeliverySent'] }, FAILED: { roles: PROV, emits: ['DeliveryFailed'] } },
    // Statuses only move forward: a late "sent" callback after "delivered" is rejected here, not silently applied.
    SENT: { DELIVERED: { roles: PROV, guard: c => (!c.manual && !!c.providerEvidenceId) || 'Delivery needs provider evidence (manual shares are never marked delivered)', emits: ['DeliveryConfirmed'] }, FAILED: { roles: PROV, emits: ['DeliveryFailed'] } },
    FAILED: { RETRYING: { roles: SYS, guard: authorized, emits: ['DeliveryRetryScheduled'] }, UNDELIVERABLE: { roles: [...SYS, 'provider'], emits: ['DeliveryUndeliverable'] } },
    RETRYING: { SENDING: { roles: SYS, guard: authorized, emits: ['DeliveryStarted'] }, UNDELIVERABLE: { roles: SYS, emits: ['DeliveryUndeliverable'] }, CANCELLED: { roles: [...SYS, 'customer', 'admin'] } },
  },
});

// RSVP: independent of delivery and attendance. Responses can change until the deadline; history is the transition log.
const open = c => c.beforeDeadline === true || 'The response deadline has passed';
const respond = to => ({ roles: ['guest', 'customer', 'admin'], guard: c => (to === 'TENTATIVE' && c.tentativeEnabled === false) ? 'A tentative answer is not enabled for this event' : open(c), emits: (from) => [from === 'PENDING_RESPONSE' ? 'GuestRSVPSubmitted' : 'GuestRSVPChanged'] });
const rsvp = defineMachine({
  name: 'rsvp', aggregateType: 'guest_invitation', initial: 'PENDING_RESPONSE',
  states: ['PENDING_RESPONSE', 'ACCEPTED', 'DECLINED', 'TENTATIVE', 'RSVP_EXPIRED'],
  transitions: {
    PENDING_RESPONSE: { ACCEPTED: respond('ACCEPTED'), DECLINED: respond('DECLINED'), TENTATIVE: respond('TENTATIVE'), RSVP_EXPIRED: { roles: SYS, guard: c => c.beforeDeadline === false || 'The deadline has not passed' } },
    ACCEPTED: { DECLINED: respond('DECLINED'), TENTATIVE: respond('TENTATIVE') },
    DECLINED: { ACCEPTED: respond('ACCEPTED'), TENTATIVE: respond('TENTATIVE') },
    TENTATIVE: { ACCEPTED: respond('ACCEPTED'), DECLINED: respond('DECLINED'), RSVP_EXPIRED: { roles: SYS, guard: c => c.beforeDeadline === false || 'The deadline has not passed' } },
  },
});

// Attendance: staff at the gate (or a traceable manual admission). NO_SHOW is derived by the system only after the cutoff.
const attendance = defineMachine({
  name: 'attendance', aggregateType: 'guest_invitation', initial: 'NOT_CHECKED_IN',
  states: ['NOT_CHECKED_IN', 'CHECKED_IN', 'CHECKED_OUT', 'NO_SHOW'],
  transitions: {
    NOT_CHECKED_IN: {
      CHECKED_IN: { roles: ['staff', 'admin', 'customer'], guard: (c, i) => (i.actor.role === 'staff' ? (c.tokenValid === true || 'Invalid or revoked invitation token') : (c.manualReason ? true : 'Manual admission needs a reason')), emits: ['GuestCheckedIn'] },
      NO_SHOW: { roles: SYS, guard: c => c.cutoffPassed === true || 'The attendance cutoff has not passed' },
    },
    CHECKED_IN: { CHECKED_OUT: { roles: ['staff', 'admin'], guard: c => c.checkoutEnabled === true || 'Check-out is not enabled for this event', emits: ['GuestCheckedOut'] } },
    CHECKED_OUT: { CHECKED_IN: { roles: ['staff', 'admin'], reason: true, guard: c => c.reentryAllowed === true || 'Re-entry is not allowed for this event', emits: ['GuestCheckedIn'] } },
    NO_SHOW: { CHECKED_IN: { roles: ['staff', 'admin'], reason: true, emits: ['GuestCheckedIn'] } }, // late arrival: always with a recorded reason
  },
});


// Order lifecycle (modules/orders). `order` = the whole customer request (aggregate case:<id>), `order_item` = one service or deliverable
// of one supplier (aggregate ci:<id>). The parent's stage moves automatically from its items; a payment alone never completes an order:
// CLOSED needs every item accepted AND the books reconciled (paid - refunded = value of what was delivered).
const T = ['admin', 'system'], CUS = ['customer', 'admin', 'system'], SUP = ['supplier', 'admin', 'system'];
const EM = ['OrderStageChanged'];
const mv = (roles, extra = {}) => ({ roles, emits: EM, ...extra });
const order = defineMachine({
  name: 'order', aggregateType: 'order', initial: 'INITIATED',
  states: ['INITIATED', 'REQUIREMENTS', 'FEASIBILITY', 'QUOTED', 'CUSTOMER_CONFIRMED', 'PAYMENT_PENDING', 'PAYMENT_FAILED', 'ORDER_CONFIRMED', 'IN_FULFILMENT', 'SATISFACTION', 'CLOSED', 'CANCELLED', 'REFUNDED', 'DISPUTED'],
  transitions: {
    INITIATED: { REQUIREMENTS: mv(CUS), CANCELLED: mv(CUS, { reason: true }) },
    REQUIREMENTS: { FEASIBILITY: mv(T), QUOTED: mv(T), CANCELLED: mv(CUS, { reason: true }) },
    FEASIBILITY: { QUOTED: mv(T), REQUIREMENTS: mv(T, { reason: true }), CANCELLED: mv(CUS, { reason: true }) },
    QUOTED: { CUSTOMER_CONFIRMED: mv(CUS), REQUIREMENTS: mv(CUS, { reason: true }), CANCELLED: mv(CUS, { reason: true }) },
    CUSTOMER_CONFIRMED: { PAYMENT_PENDING: mv(T), ORDER_CONFIRMED: mv(T, { guard: c => c.override === true || !(c.required > 0.009) || 'الطلب يتطلب دفعة قبل التأكيد' }), CANCELLED: mv(CUS, { reason: true }) },
    PAYMENT_PENDING: { ORDER_CONFIRMED: mv(T, { guard: c => c.override === true || c.paid + 0.009 >= c.required || 'لم تكتمل الدفعة المطلوبة بعد' }), PAYMENT_FAILED: mv(CUS, { reason: true }), CANCELLED: mv(CUS, { reason: true }) },
    PAYMENT_FAILED: { PAYMENT_PENDING: mv(CUS), CANCELLED: mv(CUS, { reason: true }) },
    ORDER_CONFIRMED: { IN_FULFILMENT: mv(T), CANCELLED: mv(CUS, { reason: true }) },
    IN_FULFILMENT: { SATISFACTION: mv(T, { guard: c => c.itemsDone === true || 'لم تكتمل جميع بنود الطلب بعد' }), DISPUTED: mv(['customer', 'admin'], { reason: true }), CANCELLED: mv(T, { reason: true }) },
    SATISFACTION: { CLOSED: mv(CUS, { guard: c => c.reconciled === true || 'التسوية المالية لم تكتمل (مدفوع / مسترجع / قيمة المنفّذ)' }), DISPUTED: mv(['customer', 'admin'], { reason: true }) },
    DISPUTED: { IN_FULFILMENT: mv(['admin']), SATISFACTION: mv(['admin'], { guard: c => c.itemsDone === true || 'لم تكتمل جميع البنود' }), REFUNDED: mv(['admin'], { guard: c => c.refunded > 0 || 'سجّل عملية الاسترجاع أولاً' }), CANCELLED: mv(['admin'], { reason: true }) },
    CANCELLED: { REFUNDED: mv(T, { guard: c => (c.refunded > 0 && c.refundDue <= 0.009) || 'ما زال هناك مبلغ مستحق للاسترجاع' }) },
  },
});
const mvi = (roles, extra = {}) => ({ roles, emits: ['OrderItemStageChanged'], ...extra });
const orderItem = defineMachine({
  name: 'order_item', aggregateType: 'order_item', initial: 'PENDING',
  states: ['PENDING', 'ASSIGNED', 'ACKNOWLEDGED', 'IN_PRODUCTION', 'IN_REVIEW', 'REVISION', 'PARTIALLY_DELIVERED', 'DELIVERED', 'QA_PASSED', 'ACCEPTED', 'SUPPLIER_UNAVAILABLE', 'CANCELLED'],
  transitions: {
    PENDING: { ASSIGNED: mvi(T), CANCELLED: mvi(CUS, { reason: true }) },
    ASSIGNED: { ACKNOWLEDGED: mvi(SUP), SUPPLIER_UNAVAILABLE: mvi(SUP, { reason: true }), CANCELLED: mvi(CUS, { reason: true }) },
    ACKNOWLEDGED: { IN_PRODUCTION: mvi(SUP), SUPPLIER_UNAVAILABLE: mvi(SUP, { reason: true }), CANCELLED: mvi(CUS, { reason: true }) },
    IN_PRODUCTION: { IN_REVIEW: mvi(SUP), DELIVERED: mvi(SUP), PARTIALLY_DELIVERED: mvi(SUP), SUPPLIER_UNAVAILABLE: mvi(SUP, { reason: true }), CANCELLED: mvi(CUS, { reason: true }) },
    IN_REVIEW: { DELIVERED: mvi(CUS), REVISION: mvi(CUS, { reason: true }), CANCELLED: mvi(CUS, { reason: true }) },
    REVISION: { IN_PRODUCTION: mvi(SUP), IN_REVIEW: mvi(SUP), SUPPLIER_UNAVAILABLE: mvi(SUP, { reason: true }), CANCELLED: mvi(CUS, { reason: true }) },
    PARTIALLY_DELIVERED: { DELIVERED: mvi(SUP), IN_PRODUCTION: mvi(SUP), CANCELLED: mvi(T, { reason: true }) },
    DELIVERED: { QA_PASSED: mvi(T), REVISION: mvi(CUS, { reason: true }) },
    QA_PASSED: { ACCEPTED: mvi(CUS), REVISION: mvi(CUS, { reason: true }) },
    SUPPLIER_UNAVAILABLE: { ASSIGNED: mvi(T), CANCELLED: mvi(T, { reason: true }) },
  },
});

module.exports = { approval, delivery, rsvp, attendance, order, orderItem, all: [approval, delivery, rsvp, attendance, order, orderItem], AP };
