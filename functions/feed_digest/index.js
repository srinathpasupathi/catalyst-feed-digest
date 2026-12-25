'use strict';

const { zcAuth } = require('@zcatalyst/auth');
const { createHandler } = require('./handler');
const { createStore } = require('./store');

module.exports = createHandler({
  keyHash: process.env.DIGEST_KEY_HASH,
  // Admin scope: readers have a key and no Catalyst account. The handler calls
  // this only after it has checked the key.
  getStore: async (req) => createStore(await zcAuth.init(req, { scope: 'admin' })),
});
