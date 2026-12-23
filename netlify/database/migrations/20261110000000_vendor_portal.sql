-- Vendor categories (admin can add more later), vendor accounts, service details and media.
CREATE TABLE vendor_categories(
  id SERIAL PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  label TEXT NOT NULL,
  icon TEXT DEFAULT 'fa-solid fa-store',
  sort_order INTEGER DEFAULT 0,
  is_active INTEGER DEFAULT 1
);
INSERT INTO vendor_categories(slug,label,icon,sort_order) VALUES
 ('zaffat','زفات حفلات الزواج','fa-solid fa-music',1),
 ('wedding-prep','تجهيز حفلات الزواج','fa-solid fa-champagne-glasses',2),
 ('wedding-cards','كروت الأفراح','fa-solid fa-envelope-open-text',3),
 ('e-invitations','دعوات إلكترونية','fa-solid fa-paper-plane',4),
 ('flowers','محلات الورود','fa-solid fa-seedling',5),
 ('chocolate','محلات الشوكولاتة والتوزيعات','fa-solid fa-cookie-bite',6),
 ('dresses','فساتين الزواج والسهرات','fa-solid fa-shirt',7);

-- The placeholder partner from the first release does not fit any of the categories.
DELETE FROM vendors WHERE name LIKE '%(مثال)';

ALTER TABLE vendors ADD COLUMN pass TEXT;
ALTER TABLE vendors ADD COLUMN status TEXT DEFAULT 'approved';
ALTER TABLE vendors ADD COLUMN about TEXT;
ALTER TABLE vendors ADD COLUMN price_from DOUBLE PRECISION;
ALTER TABLE vendors ADD COLUMN price_to DOUBLE PRECISION;
ALTER TABLE vendors ADD COLUMN price_unit TEXT;
ALTER TABLE vendors ADD COLUMN price_note TEXT;
ALTER TABLE vendors ADD COLUMN lead_days INTEGER;
ALTER TABLE vendors ADD COLUMN deposit_pct INTEGER;
ALTER TABLE vendors ADD COLUMN service_area TEXT;
ALTER TABLE vendors ADD COLUMN instagram TEXT;
ALTER TABLE vendors ADD COLUMN terms TEXT;
ALTER TABLE vendors ADD COLUMN packages TEXT;
ALTER TABLE vendors ADD COLUMN created_at TIMESTAMPTZ DEFAULT now();

CREATE TABLE vendor_media(
  id SERIAL PRIMARY KEY,
  vendor_id INTEGER NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BYTEA NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX vendor_media_vendor ON vendor_media(vendor_id, kind, id);

ALTER TABLE sessions ADD COLUMN vendor_id INTEGER;
