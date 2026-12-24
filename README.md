# Arrhibo — ارحبوا

Independent Arrhibo working copy, based on hkudaish/inviteline at 07ee632957fed68c8d810deec385328390df5ffd. The existing Inviteline application remains separate at D:/Inviteline. This project has its own Git repository, dependencies, environment and database. Source: https://github.com/hkudaish/Arrhibo. It has no inherited Netlify site link.

## Local use

Node 22+, then:

    npm ci --cache .npm-cache
    # On a new checkout only: copy .env.example to .env and choose a fresh APP_SECRET.
    npm run dev

Open http://localhost:3003. The existing Inviteline server uses port 3001. The provided local environment uses sandbox dispatch and demo payment. No external provider credentials were copied. Local OTP codes are shown by the development UI; these do not prove WhatsApp or email delivery.

With ARRHIBO_REFERENCE=1, the first startup transaction imports the approved public catalogue into the isolated .dev-db-arrhibo directory. Repeated startup leaves subsequent administration changes intact. The importer refuses an already-populated database without its import marker and never deletes customer data. DEV_DB_DIR must resolve inside this project, and the local launcher rejects external database URLs.

## Validation

    npm test
    npm run validate:browser
    npm run build:fn
    npm audit --audit-level=high --cache .npm-cache

The API suites create disposable databases and cover authentication, catalogue/quotes, permissions, designs/approval, guests, distribution, delivery, RSVP, attendance, orders, finance, refunds, media and governance. Chrome validation drives the actual customer UI. On Windows it uses the installed Chrome executable; set CHROME_PATH to override it. API tests run in GitHub Actions through .github/workflows/arrhibo.yml.

Results: validation/test-results.json, validation/browser-results.json and docs/VALIDATION-REPORT.md. Original-file fingerprints are deliberately local and ignored by Git; standalone CI reports that comparison as not applicable.

## Approved reference and catalogue maintenance

Arrhibo.com is the approved public reference. data/approved-reference.json records public data, sampled prices and provenance; its media files have stored checksums. npm run reference:capture refreshes public snapshots without logging in or making bookings. Review and validate any refresh before using it: this is a versioned reference snapshot, not a live synchronization job.

Invitation public codes are persisted and immutable; approved templates keep IL01–IL22 independently of database IDs. New templates receive slug-derived codes. Historic duplicate card models are deactivated rather than deleted, preserving bookings. Names are normalized in both the API and the database.

## Deployment boundary

The Netlify configuration remains relative to this project's directory. No production site was changed or published. For a NEW independently configured database, apply migrations first, review its target connection, and explicitly set ARRHIBO_ALLOW_REFERENCE_BOOTSTRAP=1 before npm run reference:import. The bootstrap refuses populated customer/catalogue data and is not automatically run by a production deploy.

Live-provider acceptance still requires an authorized staging environment with payment, Google, email/WhatsApp and webhook configuration, plus a native Postgres migration/concurrency check. The connected Netlify account could not access Arrhibo's published deployment metadata. Local validation does not establish production readiness or full private-backend parity.


## Compare with the live reference

    npm run reference:compare

The local target defaults to http://localhost:3003; override ARRHIBO_COMPARE_URL for a different local port. The comparison checks public catalogue content, 66 offer-quote results and the approved branding assets. It documents the intentionally retained mobile navigation, persistent design codes and free-package eligibility checks in docs/LIVE-COMPARISON.md. It never pushes or changes the production site.

## GitHub publication

This repository publishes a clean Arrhibo source snapshot. Local environment files, databases, caches, generated function bundles and validation receipts/screenshots are excluded. GitHub Actions recreates the API test results and uploads them as workflow artifacts. The local validation reports document sandbox testing; publishing source does not establish production readiness.

## Administrator Demo Mode

`npm run dev` also starts the isolated admin sandbox on loopback port 3004. Sign in as a system administrator to switch between customer, vendor and sandbox admin, optionally bypass payment, or return to real administration. See [Demo Mode usage and deployment](docs/DEMO-MODE.md). Run `npm run test:demo` and `npm run validate:demo:browser` for isolation and end-to-end acceptance. Production requires a separate, empty demo database and a private sandbox service; it never clones customer data.
