# Arrhibo live comparison

Compared: 2026-12-23T18:18:30.201Z

Application: http://localhost:3003 (D:\Arrhibo). Reference: https://arrhibo.com.

**Result: public catalogue, sampled prices and approved base assets match. The applications are not byte-for-byte identical.**

| Item | Local and production result |
|---|---|
| Vendors | 14 matching public profiles |
| Services / offers | 7 categories / 22 offers |
| Invitation templates | 22 matching designs and previews |
| Published card models | 1 matching model and price tiers |
| Bundle | 1 matching bundle and price |
| Offer pricing | 66 comparisons: default quantities, city fees, options/add-ons, seasonal and blocked dates |
| Base visual assets | Matching tokens.css, app.css, both logos and hero artwork |

Automated comparison checks: 166/166 passed.

## Differences retained from the requested improvements

- Accessible mobile navigation and compact responsive header.
- Stored, unique public design codes instead of database-ID-derived labels.
- Correct disabled-free-package handling: production returned HTTP 200; local returned HTTP 400.

Page markup differs because these additions are present locally. Internal record IDs, media URLs and update timestamps are excluded from semantic catalogue equality; approved content, price rules and base branding are compared directly.

## Scope and publication

This comparison uses unauthenticated public endpoints and price calculations. It does not create production accounts, bookings or payments, and does not send messages. Full authenticated production parity, live-provider integration and production readiness remain unverified.

The earlier condition to push only if identical is not met. No GitHub push is performed by this command.

Machine-readable evidence: validation/live-comparison.json.
