'use strict';
// npm run key: makes a key and its hash for functions/feed_digest/ catalyst-config.json.
const crypto = require('node:crypto');

const key = crypto.randomBytes(32).toString('base64url');
console.log(`Key, keep it in a password manager: ${key}`);
console.log(`DIGEST_KEY_HASH:                     ${crypto.createHash('sha256').update(key).digest('hex')}`);
