-- Additive Arrhibo-specific identity and catalogue constraints. Existing records remain referenced.
ALTER TABLE invitation_templates ADD COLUMN public_code TEXT;
UPDATE invitation_templates SET public_code=CASE slug
  WHEN 'wedding-classic' THEN 'IL01'
  WHEN 'wedding-modern' THEN 'IL02'
  WHEN 'graduation' THEN 'IL03'
  WHEN 'newborn' THEN 'IL04'
  WHEN 'national-day' THEN 'IL05'
  WHEN 'general' THEN 'IL06'
  WHEN 'wedding-royal' THEN 'IL07'
  WHEN 'wedding-arch' THEN 'IL08'
  WHEN 'wedding-minimal' THEN 'IL09'
  WHEN 'engagement-ornate' THEN 'IL10'
  WHEN 'graduation-modern' THEN 'IL11'
  WHEN 'birthday' THEN 'IL12'
  WHEN 'newborn-arch' THEN 'IL13'
  WHEN 'family-gathering' THEN 'IL14'
  WHEN 'event-corporate' THEN 'IL15'
  WHEN 'event-summit' THEN 'IL16'
  WHEN 'event-tech' THEN 'IL17'
  WHEN 'event-gala' THEN 'IL18'
  WHEN 'event-forum' THEN 'IL19'
  WHEN 'event-launch' THEN 'IL20'
  WHEN 'event-exhibition' THEN 'IL21'
  WHEN 'event-general' THEN 'IL22'
  ELSE 'IL-' || upper(slug) END;
ALTER TABLE invitation_templates ALTER COLUMN public_code SET NOT NULL;
CREATE UNIQUE INDEX invitation_templates_public_code ON invitation_templates(public_code);
CREATE FUNCTION persistent_design_code() RETURNS trigger AS $$
BEGIN
  IF TG_OP='UPDATE' AND NEW.public_code IS DISTINCT FROM OLD.public_code THEN
    RAISE EXCEPTION 'Public design codes are immutable';
  END IF;
  IF NEW.public_code IS NULL OR NEW.public_code='' THEN NEW.public_code := 'IL-' || upper(NEW.slug); END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER invitation_templates_code BEFORE INSERT OR UPDATE ON invitation_templates FOR EACH ROW EXECUTE FUNCTION persistent_design_code();
UPDATE events e SET template_code='#' || t.public_code FROM invitation_templates t WHERE e.template_id=t.id;

-- Retain duplicate model records for historical bookings, but publish one normalized name per scope.
UPDATE card_models SET title=trim(regexp_replace(regexp_replace(title, '\s+cm[0-9]+\s*$', '', 'i'), '\s+', ' ', 'g'));
UPDATE card_models SET title='نموذج بطاقة ' || id WHERE title='';
WITH duplicates AS (SELECT id,row_number() OVER (PARTITION BY service_id,provider_id,format,lower(title) ORDER BY (status='approved') DESC,id) AS n FROM card_models WHERE is_active=1)
UPDATE card_models SET is_active=0 FROM duplicates d WHERE card_models.id=d.id AND d.n>1;
CREATE UNIQUE INDEX card_models_active_name ON card_models(service_id,provider_id,format,lower(title)) WHERE is_active=1;

-- Free eligibility must also hold under concurrent requests. Older duplicates remain historical.
CREATE FUNCTION one_free_event() RETURNS trigger AS $$
BEGIN
  IF NEW.plan='free' THEN
    PERFORM pg_advisory_xact_lock(NEW.user_id::bigint);
    IF EXISTS(SELECT 1 FROM events WHERE user_id=NEW.user_id AND plan='free' AND id<>NEW.id) THEN
      RAISE EXCEPTION 'Only one free occasion per account' USING ERRCODE='23505';
    END IF;
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER events_free_eligibility BEFORE INSERT ON events FOR EACH ROW EXECUTE FUNCTION one_free_event();

CREATE TABLE reference_imports(source TEXT PRIMARY KEY,captured_at TIMESTAMPTZ NOT NULL,imported_at TIMESTAMPTZ NOT NULL DEFAULT now(),summary JSONB NOT NULL);
