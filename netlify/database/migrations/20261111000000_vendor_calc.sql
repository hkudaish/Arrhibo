-- Partner's own prices for the smart calculator on their page (JSON: {"item": price, "option.choice": price}).
ALTER TABLE vendors ADD COLUMN calc TEXT;
