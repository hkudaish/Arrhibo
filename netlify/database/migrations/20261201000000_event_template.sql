-- The invitation design the customer picked in the gallery travels with the order (id for the design page, code + name for staff).
ALTER TABLE events ADD COLUMN template_id INTEGER REFERENCES invitation_templates(id);
ALTER TABLE events ADD COLUMN template_code TEXT NOT NULL DEFAULT '';
ALTER TABLE events ADD COLUMN template_name TEXT NOT NULL DEFAULT '';
