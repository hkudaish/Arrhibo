-- Central media library: the partner-page attachments (vendor_media) become media_assets, which can also belong to an
-- offer, a card model or a platform service. Existing rows keep their ids and stay published.
ALTER TABLE vendor_media RENAME TO media_assets;
ALTER SEQUENCE vendor_media_id_seq RENAME TO media_assets_id_seq;
DROP INDEX vendor_media_vendor;

ALTER TABLE media_assets ALTER COLUMN vendor_id DROP NOT NULL;   -- owning partner; NULL = the platform
ALTER TABLE media_assets ALTER COLUMN data DROP NOT NULL;        -- NULL when the file lives in object storage
ALTER TABLE media_assets
  ADD COLUMN entity TEXT NOT NULL DEFAULT 'vendor' CHECK (entity IN ('vendor','offer','card_model','service')),
  ADD COLUMN entity_id INTEGER,
  ADD COLUMN title TEXT,
  ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN is_primary BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('pending','approved','hidden','rejected')),
  ADD COLUMN review_note TEXT,
  ADD COLUMN storage TEXT NOT NULL DEFAULT 'db',
  ADD COLUMN storage_key TEXT,
  ADD COLUMN thumb BYTEA,
  ADD COLUMN thumb_mime TEXT,
  ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
UPDATE media_assets SET entity_id = vendor_id, sort_order = id;
ALTER TABLE media_assets ALTER COLUMN entity_id SET NOT NULL;

CREATE INDEX media_assets_entity ON media_assets(entity, entity_id, sort_order, id);
CREATE INDEX media_assets_vendor ON media_assets(vendor_id);
CREATE INDEX media_assets_pending ON media_assets(status) WHERE status = 'pending';
CREATE UNIQUE INDEX media_assets_primary ON media_assets(entity, entity_id) WHERE is_primary;

-- Object-storage files whose row is gone (also through cascades) wait here until the application removes them.
CREATE TABLE media_trash(id SERIAL PRIMARY KEY, storage_key TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE FUNCTION media_to_trash() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.storage = 's3' AND OLD.storage_key IS NOT NULL THEN INSERT INTO media_trash(storage_key) VALUES (OLD.storage_key); END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER media_assets_trash AFTER DELETE ON media_assets FOR EACH ROW EXECUTE FUNCTION media_to_trash();

-- Media goes with the thing it describes (partners are covered by the vendor_id foreign key).
CREATE FUNCTION media_drop_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM media_assets WHERE entity = TG_ARGV[0] AND entity_id = OLD.id;
  RETURN OLD;
END $$;
CREATE TRIGGER service_offers_media AFTER DELETE ON service_offers FOR EACH ROW EXECUTE FUNCTION media_drop_owner('offer');
CREATE TRIGGER card_models_media AFTER DELETE ON card_models FOR EACH ROW EXECUTE FUNCTION media_drop_owner('card_model');
CREATE TRIGGER services_media AFTER DELETE ON services FOR EACH ROW EXECUTE FUNCTION media_drop_owner('service');
