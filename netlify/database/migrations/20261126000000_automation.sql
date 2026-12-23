-- Phase 6: reminders (automation), dashboards/analytics indexes.

-- A reminder is a delivery under the SAME authorization (same snapshots, channels, frozen terms), in its own batch.
ALTER TABLE distribution_batches ADD COLUMN kind TEXT NOT NULL DEFAULT 'invitation';
ALTER TABLE guest_deliveries ADD COLUMN kind TEXT NOT NULL DEFAULT 'invitation';

-- Owner rules for reminders to guests who have not answered: send once automatically N hours before the RSVP deadline.
ALTER TABLE events ADD COLUMN rsvp_reminder_hours INTEGER CHECK (rsvp_reminder_hours IS NULL OR rsvp_reminder_hours BETWEEN 1 AND 720);
ALTER TABLE events ADD COLUMN rsvp_auto_reminded_at TIMESTAMPTZ;
CREATE INDEX events_auto_reminder ON events(rsvp_deadline) WHERE rsvp_reminder_hours IS NOT NULL AND rsvp_auto_reminded_at IS NULL;

CREATE INDEX IF NOT EXISTS guest_invitations_rsvp ON guest_invitations(invitation_id, rsvp_status);
CREATE INDEX IF NOT EXISTS guest_deliveries_kind ON guest_deliveries(guest_invitation_id, kind, created_at);
CREATE INDEX IF NOT EXISTS guest_deliveries_status_time ON guest_deliveries(delivery_status, created_at);
CREATE INDEX IF NOT EXISTS notifications_unread ON notifications(user_id) WHERE read_at IS NULL;
