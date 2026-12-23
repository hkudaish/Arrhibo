-- All writers, including imports, must obey the same model-name normalization as the HTTP API.
CREATE FUNCTION normalize_card_model_name() RETURNS trigger AS $$
BEGIN
  NEW.title := trim(regexp_replace(regexp_replace(normalize(NEW.title, NFKC), '\s+cm[0-9]+\s*$', '', 'i'), '\s+', ' ', 'g'));
  IF NEW.title IS NULL OR NEW.title='' THEN RAISE EXCEPTION 'A card model name is required' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER card_models_normalize BEFORE INSERT OR UPDATE OF title ON card_models FOR EACH ROW EXECUTE FUNCTION normalize_card_model_name();
