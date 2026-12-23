-- Service -> Offer -> Package -> Booking model. Additive only: nothing existing is dropped or rewritten.
-- vendor_categories keep acting as service categories; vendors keep their accounts (login, media, profile).

-- A service is defined once, independent of providers and prices.
CREATE TABLE services(
  id SERIAL PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  category TEXT,                          -- vendor_categories.slug
  name_ar TEXT NOT NULL,
  name_en TEXT,
  description TEXT,
  calc_template TEXT,                     -- calc-templates key (defaults to the category slug)
  cities TEXT,                            -- JSON array of supported cities; empty = everywhere
  is_active INTEGER DEFAULT 1,
  sort_order INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX services_category ON services(category);

-- Platform and external vendors share one provider model.
CREATE TABLE providers(
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('platform','vendor')),
  vendor_id INTEGER UNIQUE REFERENCES vendors(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT,
  status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('pending','approved','suspended')),
  sort_order INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now(),
  CHECK ((kind='vendor' AND vendor_id IS NOT NULL) OR (kind='platform' AND vendor_id IS NULL))
);
CREATE UNIQUE INDEX one_platform_provider ON providers(kind) WHERE kind='platform';
INSERT INTO providers(kind,name,sort_order) VALUES ('platform','إنفايتلاين (المنصة)',-1);

CREATE TABLE provider_service_areas(
  provider_id INTEGER NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
  city TEXT NOT NULL,
  PRIMARY KEY (provider_id, city)
);

-- One independent offer per provider per service (a provider may hold several if they truly differ).
CREATE TABLE service_offers(
  id SERIAL PRIMARY KEY,
  service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE RESTRICT,
  provider_id INTEGER NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  quality TEXT NOT NULL DEFAULT 'standard' CHECK (quality IN ('economy','standard','premium','luxury')),
  pricing_model TEXT NOT NULL DEFAULT 'calculator' CHECK (pricing_model IN ('calculator','invite_plan','quote')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('draft','pending','approved','rejected','disabled')),
  review_note TEXT,
  is_primary INTEGER DEFAULT 0,            -- the offer mirrored from the vendor's own profile page
  price_from DOUBLE PRECISION,
  price_to DOUBLE PRECISION,
  price_unit TEXT,
  price_note TEXT,
  cities TEXT,                             -- JSON array; empty = provider areas / everywhere
  min_qty INTEGER,
  max_qty INTEGER,
  lead_days INTEGER,
  deposit_pct INTEGER,
  terms TEXT,
  cancellation TEXT,
  priority INTEGER DEFAULT 0,              -- lower shows first among vendors
  pricing_version INTEGER NOT NULL DEFAULT 1,
  is_active INTEGER DEFAULT 1,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX offers_service ON service_offers(service_id, status);
CREATE INDEX offers_provider ON service_offers(provider_id);
-- no unjustified duplicates: same provider, same service, same title
CREATE UNIQUE INDEX offers_unique_title ON service_offers(service_id, provider_id, lower(title));

-- Versioned pricing rules (prices per template key + extras: city fees, discount, min order, quantity tiers).
CREATE TABLE offer_pricing_rules(
  id SERIAL PRIMARY KEY,
  offer_id INTEGER NOT NULL REFERENCES service_offers(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  rules TEXT NOT NULL DEFAULT '{}',
  extras TEXT NOT NULL DEFAULT '{}',
  created_by TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE (offer_id, version)
);

CREATE TABLE offer_features(
  id SERIAL PRIMARY KEY,
  offer_id INTEGER NOT NULL REFERENCES service_offers(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  included INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER DEFAULT 0
);
CREATE INDEX offer_features_offer ON offer_features(offer_id);

-- Blocked dates and peak-season surcharges per offer.
CREATE TABLE offer_availability(
  id SERIAL PRIMARY KEY,
  offer_id INTEGER NOT NULL REFERENCES service_offers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('blocked','peak')),
  date_from DATE NOT NULL,
  date_to DATE NOT NULL,
  surcharge_pct DOUBLE PRECISION DEFAULT 0,
  note TEXT,
  CHECK (date_to >= date_from)
);
CREATE INDEX offer_availability_offer ON offer_availability(offer_id, date_from);

-- Packages combine offers from any providers; the discount belongs to the package only.
CREATE TABLE packages(
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT,
  discount_pct DOUBLE PRECISION DEFAULT 0,
  is_active INTEGER DEFAULT 1,
  sort_order INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE package_items(
  id SERIAL PRIMARY KEY,
  package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  offer_id INTEGER NOT NULL REFERENCES service_offers(id) ON DELETE RESTRICT,
  inputs TEXT NOT NULL DEFAULT '{}',
  sort_order INTEGER DEFAULT 0
);
CREATE INDEX package_items_pkg ON package_items(package_id);

-- Bookings keep a frozen snapshot of what the customer agreed to.
CREATE TABLE bookings(
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  city TEXT,
  event_date DATE,
  notes TEXT,
  package_id INTEGER REFERENCES packages(id) ON DELETE SET NULL,
  package_discount_pct DOUBLE PRECISION DEFAULT 0,
  total DOUBLE PRECISION NOT NULL,
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','confirmed','cancelled','completed')),
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX bookings_phone ON bookings(customer_phone);
CREATE TABLE booking_items(
  id SERIAL PRIMARY KEY,
  booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE RESTRICT,
  offer_id INTEGER NOT NULL REFERENCES service_offers(id) ON DELETE RESTRICT,
  provider_id INTEGER NOT NULL REFERENCES providers(id) ON DELETE RESTRICT,
  rules_version INTEGER NOT NULL,
  inputs TEXT NOT NULL,
  amount DOUBLE PRECISION NOT NULL,
  snapshot TEXT NOT NULL                  -- frozen titles, price lines, terms, features at confirmation
);
CREATE INDEX booking_items_booking ON booking_items(booking_id);
CREATE INDEX booking_items_offer ON booking_items(offer_id);

CREATE TABLE pricing_history(
  id SERIAL PRIMARY KEY,
  offer_id INTEGER NOT NULL REFERENCES service_offers(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  actor TEXT,
  old_rules TEXT,
  new_rules TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX pricing_history_offer ON pricing_history(offer_id, id DESC);
CREATE TABLE audit_logs(
  id SERIAL PRIMARY KEY,
  actor TEXT NOT NULL,                    -- admin | vendor:<id> | system
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id INTEGER,
  detail TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX audit_entity ON audit_logs(entity, entity_id, id DESC);

-- ---------- backfill from the existing data (idempotent per row, nothing removed)
INSERT INTO services(slug,category,name_ar,sort_order,is_active)
  SELECT slug,slug,label,sort_order,is_active FROM vendor_categories;

INSERT INTO providers(kind,vendor_id,name,phone,status,sort_order)
  SELECT 'vendor',id,name,phone,CASE WHEN COALESCE(status,'approved')='approved' THEN 'approved' ELSE 'pending' END,COALESCE(sort_order,0) FROM vendors;

INSERT INTO service_offers(service_id,provider_id,title,description,quality,status,is_primary,price_from,price_to,price_unit,price_note,lead_days,deposit_pct,terms,is_active)
  SELECT s.id,p.id,'العرض الأساسي',v.about,'standard','approved',1,
         v.price_from,v.price_to,v.price_unit,v.price_note,v.lead_days,v.deposit_pct,v.terms,COALESCE(v.is_active,1)
  FROM vendors v JOIN providers p ON p.vendor_id=v.id JOIN services s ON s.slug=v.category;

INSERT INTO offer_pricing_rules(offer_id,version,rules,extras,created_by)
  SELECT o.id,1,COALESCE(NULLIF(v.calc,''),'{}'),'{}','migration'
  FROM service_offers o JOIN providers p ON p.id=o.provider_id JOIN vendors v ON v.id=p.vendor_id WHERE o.is_primary=1;
