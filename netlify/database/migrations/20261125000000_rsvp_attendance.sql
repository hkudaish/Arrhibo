-- Phase 5: RSVP and attendance. The two machines (aggregate 'gi:<guest_invitation id>') are the source of truth;
-- these columns are their read model plus the facts the machines do not carry (companions, wish, timestamps).

-- Per-event rules the machines' guards read.
ALTER TABLE events
  ADD COLUMN rsvp_deadline TIMESTAMPTZ,
  ADD COLUMN rsvp_tentative BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN attendance_cutoff TIMESTAMPTZ,
  ADD COLUMN checkout_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN reentry_allowed BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE guest_invitations
  ADD COLUMN rsvp_status TEXT NOT NULL DEFAULT 'PENDING_RESPONSE',
  ADD COLUMN attendance_status TEXT NOT NULL DEFAULT 'NOT_CHECKED_IN',
  ADD COLUMN rsvp_companions INTEGER NOT NULL DEFAULT 0,      -- how many companions the guest says will come
  ADD COLUMN rsvp_wish TEXT,
  ADD COLUMN responded_at TIMESTAMPTZ,
  ADD COLUMN opened_at TIMESTAMPTZ,                            -- first time the guest opened the invitation page
  ADD COLUMN checked_in_at TIMESTAMPTZ;
CREATE INDEX guest_invitations_guest ON guest_invitations(guest_id, id DESC);
CREATE INDEX guest_invitations_rsvp ON guest_invitations(rsvp_status) WHERE rsvp_status IN ('PENDING_RESPONSE', 'TENTATIVE');
