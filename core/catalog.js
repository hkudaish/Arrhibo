'use strict';
// The domain-event catalog. Events are immutable facts named in the past tense; `emit` refuses unknown types so the
// catalog stays the single list of what the platform can say happened.
const EVENTS = {
  // Invitation design + approval (owner: Invitation Design / Approval Management)
  InvitationCreated: 'invitation', InvitationVersionCreated: 'invitation',
  DesignSubmittedForReview: 'approval', InternalReviewCompleted: 'approval', CustomerApprovalRequested: 'approval',
  CustomerApproved: 'approval', CustomerChangesRequested: 'approval', CustomerRejected: 'approval', CustomerApprovalRevoked: 'approval',
  // Guest list (Guest Management)
  GuestListValidated: 'guest_list', GuestListApproved: 'guest_list',
  // Distribution + delivery (Distribution Management / Messaging Providers)
  DistributionAuthorized: 'distribution', DistributionAuthorizationRevoked: 'distribution',
  DeliveryScheduled: 'delivery', DeliveryQueued: 'delivery', DeliveryStarted: 'delivery', DeliverySent: 'delivery',
  DeliveryConfirmed: 'delivery', DeliveryFailed: 'delivery', DeliveryRetryScheduled: 'delivery', DeliveryFallbackTriggered: 'delivery', DeliveryUndeliverable: 'delivery', ReminderBatchCreated: 'distribution', InvitationOpened: 'delivery',
  // RSVP + attendance
  GuestRSVPSubmitted: 'rsvp', GuestRSVPChanged: 'rsvp', GuestCheckedIn: 'attendance', GuestCheckedOut: 'attendance',
  // Event lifecycle
  EventClosed: 'event',
  // Order lifecycle
  OrderStageChanged: 'order', OrderItemStageChanged: 'order_item',
};
module.exports = { EVENTS, isKnownEvent: t => Object.prototype.hasOwnProperty.call(EVENTS, t) };
