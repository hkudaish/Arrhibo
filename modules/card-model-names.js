'use strict';
// Remove import/test suffixes, normalize Unicode and spaces, retain meaningful design wording.
const normalize = value => String(value ?? '').normalize('NFKC').replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '').replace(/\s+cm\d+\s*$/i, '').replace(/\s+/g, ' ').trim().slice(0, 120);
module.exports = { normalize, key: value => normalize(value).toLocaleLowerCase('ar') };
