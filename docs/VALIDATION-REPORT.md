# Arrhibo implementation and validation report

Date: 23 December 2026. Approved public reference: [Arrhibo.com](https://arrhibo.com/).

**Acceptance status: local implementation validated; production release and full functional parity are not approved.** The remaining acceptance gates are listed below. No production deployment, customer account, booking, payment or outbound message was created during this work.

## Project separation and provenance

- New project: `D:\Inviteline\Arrhibo`.
- Existing project remains at `D:\Inviteline` and continues on port 3001.
- Arrhibo runs independently at <http://localhost:3002>, with its own dependencies, generated local secret, `.env`, database directory and Git repository.
- The local development launcher rejects external database URLs and database-directory paths outside Arrhibo. Its first catalogue import completes before its worker starts.
- Original `.env`, `.netlify` site link, databases, Git metadata and installed dependencies were not copied. Provider credentials were not inherited.
- **257 original tracked/source and configuration files were fingerprinted and found unchanged.** Both servers returned HTTP 200 in the final preservation check. This is a source/configuration and runtime availability check, not a claim that a running application's database files remain byte-for-byte unchanged.
- Source baseline: private GitHub repository `hkudaish/inviteline`, commit `07ee632957fed68c8d810deec385328390df5ffd`. GitHub `main` matched that commit when checked.
- The new Git working copy retains that baseline on branch `arrhibo-isolated`, with no configured remote or automatic connection to the existing deployment.
- The connected Netlify account returned 404 for the original site ID. Therefore the exact commit of the published Arrhibo deployment was **not independently verified**. Public branding/assets and catalogue responses were inspected directly over HTTPS instead.

## Completed improvements

| Requirement | Implemented result |
|---|---|
| Approved identity | Arrhibo name, logos, artwork, base styles, colours, fonts and occasion themes retained. Mobile changes are in a separate stylesheet using the existing design tokens. |
| Vendor/offer reconciliation | New catalogue contains 14 public vendors and 22 public offers across seven categories, including the flower and dress entries absent from the original local catalogue. |
| Pricing | Source pricing rules retained and checked against 22 default offer quotes and 44 further quote results covering quantity/options/add-ons, city fees, peak dates and blocked dates. Invitation plan prices and minimum quantities match. |
| Inventory | 22 invitation templates, one approved published card model, one reference bundle and 48 public media assets imported. Model price tiers, image and bundle total match the captured reference. |
| Card names/duplicates | Unicode and whitespace normalization and import-suffix cleanup added in the API and database. Duplicate active names within provider/service/format are refused. Migration deactivates historical duplicates while retaining records referenced by bookings. The original Inviteline models were not modified. |
| Stable public design codes | Approved templates retain `IL01`–`IL22`, keyed by template identity rather than row number. New templates receive slug-based codes. Codes have a unique index and cannot be changed after creation. Gallery, WhatsApp design wording and event/order records use the persisted code. |
| Mobile navigation | Accessible menu with expanded state, keyboard Escape handling, focus return, outside-click closing, tracking link and occasion controls. Navigation remains usable where desktop links were previously hidden. |
| Responsive usability | Touch controls, mobile input sizes, wrapping and header layout improved. Signed-in account names truncate visually rather than forcing the language control onto another line at the tested 390 px width. |
| Free-package accuracy | Disabled packages have no zero-price quote or activation path. Legacy promotional cards are hidden and direct legacy pages redirect to available packages. Eligibility, configured invitation cap and one-occasion-per-account condition are exposed consistently. Customer-specific use is checked at checkout and server-side. |
| Concurrent eligibility | A database rule protects the one-free-occasion limit; local embedded-database event creation is serialized. Event and order creation share a transaction. |
| Database correctness | SQL placeholder conversion now preserves question marks inside quoted strings, identifiers and comments. The previous converter could corrupt a stored URL containing `?`. |
| Language | New menu, validation and free-package wording added to the English dictionary; English mobile navigation/package messages checked in Chrome. |
| Repeatability | Versioned reference snapshot and checksum-verified media, transactional bootstrap, isolated API/browser runners, GitHub Actions acceptance workflow and local evidence files supplied. |

The catalogue bootstrap is idempotent after a successful import. It refuses an unrelated populated database, rolls back its writes on an import failure, and does not seed synthetic customers, events, orders or bookings. It is a reviewed snapshot bootstrap, **not** a live synchronization service. The production reference itself includes demo-labelled offers and a bundle; those labels were retained rather than silently treating them as independently verified commercial inventory.

## API and business-logic validation

**20 isolated suites; 457 checks passed.** Each suite uses a disposable local database; tests did not use either application's persisted customer database. A subsequent targeted Arrhibo run also passed after the final package-wording adjustment and with an explicit different-internal-ID design-code test.

| Suite | Passed checks |
|---|---:|
| Arrhibo acceptance, catalogue, isolation and database integrity | 19 |
| Access, roles and vendor lifecycle | 23 |
| Core workflow infrastructure | 37 |
| Automation, reminders and analytics | 13 |
| Customers and consent | 14 |
| Dispatch and delivery adapters | 22 |
| Guest lists and distribution authorization | 33 |
| RSVP and attendance | 14 |
| Fee rules | 16 |
| Finance, invoices and ledger | 26 |
| Governance | 23 |
| Invitation versions and approval | 25 |
| Media and storage adapters | 15 |
| Offers, pricing and booking, in an isolated fixture | 51 |
| Partner functions | 29 |
| Order lifecycle | 32 |
| Price governance | 18 |
| Refunds and disputes | 22 |
| Settlements | 8 |
| Security regression | 17 |
| **Total** | **457** |

The acceptance scenarios include real local registration/login endpoints, customer sessions, service selection, saved customization, selected design codes, unpaid order creation, sandbox settlement, repeated-payment handling, authenticated ownership checks, public tracking with the matching phone, cart repricing, booking consent, frozen booking lines, card-model duplicate rejection, free-package capacity and concurrent eligibility, foreign keys, logout and anonymous access restrictions.

Design-code consistency was tested by changing a template's internal ID to 700 in a disposable database: the approved public code remained `IL07`, and the subsequently created event retained `#IL07`.

The reference comparisons cover sampled inputs and public data. They do not prove equality for every possible pricing input or for private production configuration.

## Browser validation

**15 grouped Chrome checks passed**, using the actual frontend and HTTP endpoints against a separate temporary database. Payment and message providers remained sandboxed.

- Home, designs, checkout, electronic-invitation service and cart pages checked at **320, 390, 768, 1024 and 1440 px**: no horizontal page overflow at those widths.
- Mobile menu expansion, visible links, Escape handling and focus return verified.
- New-customer registration, logout and returning-customer login completed through the UI.
- Gallery occasion/category filters, enlarged preview and selected design reaching checkout verified.
- Checkout and sandbox payment completed through the UI.
- Customization saved, submitted for review, and approved through the customer UI after authenticated staff API review.
- Marketplace selection, cart, booking consent and confirmation completed through the UI.
- Order reference and phone tracking completed through the UI.
- Disabled free-package explanation and available-package link verified.
- English menu labels and package messages verified.
- No uncaught JavaScript exceptions or local HTTP 5xx responses recorded during the run.

Screenshots are in `validation/browser/`, including the 390 px homepage/menu, checkout, cart and tracking, and the 1440 px homepage. This is a sampled responsive/browser audit, not a complete device, assistive-technology or linguistic audit.

## Resolved validation failures

1. A quoted URL in a database test was corrupted by the old placeholder converter. The converter now recognizes quoted SQL and comments; the legacy free-package regression scenario passes.
2. Concurrent free requests exposed the embedded engine's transaction limitations. Local event writes are serialized, while native Postgres retains the database eligibility rule. Reducing the entire connection pool was rejected because existing workflows need more than one connection.
3. The validation runner initially enabled a sending sandbox globally, causing distribution tests that intentionally expect an unconfigured provider to advance to `SENT`. The runner now clears inherited providers and lets each suite select its intended transport mode. The full distribution suite passes.
4. A media fixture created an unpriced vendor but expected its offer to be public. It now first verifies the offer is hidden, then configures a real fixture price before testing approved media. The production rule hiding unpriced offers remains intact.
5. Browser expectations were corrected to the actual reference distribution: 14 private templates and eight event templates. Both gallery families and wedding filtering pass.

## Build and dependency checks

- Netlify function bundle built successfully with `npm run build:fn`.
- `npm audit` reported **zero known vulnerabilities**, including zero high/critical findings, at validation time.
- `git diff --check` completed without whitespace errors after using the repository's Windows line-ending convention.
- GitHub Actions configuration was added, but no new remote push or hosted CI run was performed.

## Remaining acceptance gates

| Gate | Status and required evidence |
|---|---|
| Real payment provider | **Unverified.** Local demo settlement and adapter/business-logic tests pass; a dedicated authorized staging merchant configuration must still demonstrate redirect/widget completion, provider callbacks, reconciliation and applicable refund behaviour. No charge was made. |
| Real WhatsApp/email/SMS delivery | **Unverified.** Local transport and adapter tests pass. Dedicated staging credentials, approved templates and controlled recipients are required for actual delivery and webhook confirmation. Original provider secrets were not copied. |
| Google sign-in | **Unverified against Google.** Requires the new environment's authorized origin and an interactive test account. A rendered entry point or existing client identifier is not proof of successful OAuth. |
| Native Postgres | **Unverified.** Migrations, constraints and functional tests ran on Netlify's embedded local database. No native server was available; Docker's engine was not running. Native migration compatibility, concurrency and deployment-scale behaviour remain a release gate. |
| Private reference backend | **Not compared end to end.** No authenticated production customer/admin session was used. Hidden settings, private inventory and provider configuration are outside the public snapshot. |
| Deployment provenance and staging | **Pending.** Published commit metadata was inaccessible through the connected Netlify account. No new site was linked or published. An independently configured staging deployment must pass smoke checks and callback/origin configuration review. |
| Legal/content revision history | Existing source wording retained; production approval/revision history was not copied or backdated. The new project needs its own content/revision acceptance before release. |

**Full functional parity and production readiness are intentionally not declared.** Clearing the remaining critical gates requires an authorized staging environment and its provider/test-account configuration.

## Evidence and reproduction

- `validation/acceptance.json`: final local acceptance status, original-file comparison and both server smoke checks.
- `validation/test-results.json`: per-suite exit status, durations and check counts.
- `validation/browser-results.json`: browser checks and JavaScript/server-error findings.
- `validation/dependency-audit.json`: dependency audit response.
- `validation/source-manifest.json`: source/reference file fingerprints.
- `data/approved-reference.json`: source provenance, catalogue data and sampled price responses.
- `validation/logs/`: local suite logs; ignored by Git.

Run `npm test`, `npm run validate:browser`, `npm run build:fn` and `npm audit --audit-level=high --cache .npm-cache` from the Arrhibo directory. See `README.md` for isolated startup and the explicitly gated new-database bootstrap procedure.
