'use strict';

// The only file in this function that uses the Catalyst SDK. It only reads.
const { Datastore } = require('@zcatalyst/datastore');

const READ_TIMEOUT_MS = 15_000; // SDK calls have no timeout of their own

function createStore(app) {
  // Always pass the app to the service class, so calls run with the scope you chose.
  const datastore = new Datastore(app);

  async function query(zcql) {
    let timer;
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('no answer in time')), READ_TIMEOUT_MS);
    });
    try {
      const rows = await Promise.race([datastore.executeZCQLQuery(zcql), timeout]);
      return (rows || []).map((row) => Object.values(row)[0]);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    digests: async () => (await query(
      "SELECT digest_day, item_count, created_ms, email_state FROM Digests WHERE digest_state = 'ready' ORDER BY digest_day DESC LIMIT 30",
    )).map((row) => ({ day: row.digest_day, items: Number(row.item_count), createdAt: Number(row.created_ms), email: row.email_state })),

    async items(day) {
      if (!/^\d{4}-\d\d-\d\d$/.test(day)) throw new Error('expected a day');
      return (await query(
        'SELECT feed_id, item_title, item_link, item_summary, published_ms FROM DigestItems ' +
        `WHERE digest_state = '${day}' ORDER BY published_ms DESC LIMIT 300`,
      )).map((row) => ({
        feedId: String(row.feed_id), title: row.item_title || '', link: row.item_link || '', summary: row.item_summary || '', publishedAt: Number(row.published_ms) || 0,
      }));
    },

    feeds: async () => (await query('SELECT * FROM DigestFeeds ORDER BY ROWID ASC LIMIT 300')).map((row) => ({
      id: String(row.ROWID),
      name: row.feed_name || '',
      enabled: row.enabled === true || row.enabled === 'true',
      lastReadAt: Number(row.last_read_ms) || 0,
      problem: row.problem || '',
      failures: Number(row.failures) || 0,
    })),
  };
}

module.exports = { createStore };
