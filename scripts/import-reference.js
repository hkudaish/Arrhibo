'use strict';
// Explicit bootstrap entry for a NEW, independently configured deployment after its migrations are applied.
// The importer refuses a populated catalogue/events and rolls back on any mismatch.
if (process.env.ARRHIBO_ALLOW_REFERENCE_BOOTSTRAP !== '1') throw new Error('Set ARRHIBO_ALLOW_REFERENCE_BOOTSTRAP=1 only for a new Arrhibo database after reviewing the target connection.');
if (!process.env.DATABASE_URL && !process.env.NETLIFY_DB_URL) throw new Error('Configure the new Arrhibo database explicitly.');
const db = require('../db');
require('./reconcile-reference')({ db }).catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => db.close());
