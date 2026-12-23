-- Rebrand to ارحبوا and drop the free-plan feature line from the platform's own offer.
DELETE FROM offer_features WHERE label = 'باقة مجانية حتى 50 ضيفاً';
UPDATE service_offers SET title = 'باقات ارحبوا للدعوات' WHERE title = 'باقات إنفايتلاين للدعوات';
