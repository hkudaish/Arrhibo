-- Card sample models for printed / electronic invitation cards: image, name, description and a price per quantity.
-- Added by the platform admin or by partners; customers browse them on the service page and book one by quantity.
CREATE TABLE card_models(
  id SERIAL PRIMARY KEY,
  service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  provider_id INTEGER NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  format TEXT NOT NULL DEFAULT 'printed',          -- printed | digital
  tiers TEXT NOT NULL,                             -- JSON [{from, price}] : unit price from that quantity up; first "from" = minimum order
  status TEXT NOT NULL DEFAULT 'pending',          -- pending | approved | rejected
  is_active INTEGER NOT NULL DEFAULT 1,
  image BYTEA,
  mime TEXT,
  image_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX card_models_service ON card_models(service_id, status);

-- a booked line can now be a card model instead of a service offer
ALTER TABLE booking_items ALTER COLUMN offer_id DROP NOT NULL;
ALTER TABLE booking_items ADD COLUMN model_id INTEGER REFERENCES card_models(id) ON DELETE SET NULL;
