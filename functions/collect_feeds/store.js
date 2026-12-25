'use strict';

// The only file in this function that uses the Catalyst SDK.
const { Datastore } = require('@zcatalyst/datastore');
const { Mail } = require('@zcatalyst/mail');

const CALL_TIMEOUT_MS = 30_000;
const IN_SIZE = 25;
const WRITE_SIZE = 100;
// Without "Is Unique" on these, items, digests and emails could be there twice.
const UNIQUE_COLUMNS = [['DigestItems', 'item_key'], ['Digests', 'digest_day'], ['DigestClaims', 'claim_key']];

// The SDK rejects with a plain object when Catalyst answers with an error. Some
// SDK errors carry the request headers with the access token in `value`, so only
// the status, code and message are ever logged.
function describe(error) {
  return [error?.statusCode, error?.code, error?.message].filter(Boolean).join(' ') || 'unknown error';
}

// SDK calls have no timeout of their own.
async function call(name, promise) {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('no answer in time')), CALL_TIMEOUT_MS);
  });
  try {
    return await Promise.race([promise, timeout]);
  } catch (error) {
    throw Object.assign(new Error(`${name}: ${describe(error)}`), { code: error?.code, statusCode: error?.statusCode });
  } finally {
    clearTimeout(timer);
  }
}

// ZCQL has no bind parameters. Only numbers, days, hashes and fixed words go into
// a query. Titles and addresses are sent as JSON rows.
function int(value) {
  if (!/^\d{1,19}$/.test(String(value))) throw new Error('expected a whole number');
  return String(value);
}
function word(value) {
  if (!/^[a-z0-9-]{1,64}$/.test(value)) throw new Error('expected a simple word');
  return `'${value}'`;
}
const chunks = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

function createStore(app) {
  // Always pass the app to the service class, so calls run with the scope you chose.
  const datastore = new Datastore(app);
  const mail = new Mail(app);
  const table = (name) => datastore.table(name);

  async function query(name, zcql) {
    const rows = await call(name, datastore.executeZCQLQuery(zcql));
    return (rows || []).map((row) => Object.values(row)[0]);
  }
  const update = (name, tableName, row) => call(name, table(tableName).updateRow(row));

  async function insertOnce(name, tableName, row) {
    try {
      await call(name, table(tableName).insertRow(row));
    } catch (error) {
      if (error.code !== 'DUPLICATE_VALUE') throw error;
    }
  }

  const readClaim = async (key) => (await query('read claim',
    `SELECT ROWID, claim_owner, expires_ms FROM DigestClaims WHERE claim_key = ${word(key)} LIMIT 1`))[0];

  // Only the insert decides. claim_key is unique, so there can be one row. The SDK
  // can send an insert twice after a connection error, and then our own row is
  // the duplicate. So look at who owns the row.
  async function insertClaim({ key, owner, at, expiresAt }) {
    await insertOnce('claim', 'DigestClaims', { claim_key: key, claim_owner: owner, claimed_ms: at, expires_ms: expiresAt });
    const row = await readClaim(key);
    return row?.claim_owner === owner ? String(row.ROWID) : null;
  }

  const toDigest = (row) => ({ id: String(row.ROWID), day: row.digest_day });
  const toFeed = (row) => ({
    id: String(row.ROWID),
    name: row.feed_name || '',
    url: row.feed_url || '',
    etag: row.etag || '',
    lastModified: row.last_modified || '',
    urlHash: row.url_hash || '',
    failures: Number(row.failures) || 0,
  });

  return {
    /** Returns the ROWID of our claim, or null when another run is at work. */
    async claimRun(claim) {
      for (const [name, column] of UNIQUE_COLUMNS) {
        const found = (await call('read columns', table(name).getAllColumns())).find((c) => c.column_name === column);
        if (!found || String(found.is_unique) !== 'true') throw new Error(`${name}.${column} must exist and have "Is Unique" ticked`);
      }
      const old = await readClaim(claim.key);
      if (old && Number(old.expires_ms) >= claim.at) return null;
      // This deletes the expired row that we read, never a newer one: a new row has
      // another ROWID. It is no problem if another run deleted it first.
      if (old) await query('remove old claim', `DELETE FROM DigestClaims WHERE ROWID = ${int(old.ROWID)}`);
      return insertClaim(claim);
    },
    releaseRun: (id) => query('release run', `DELETE FROM DigestClaims WHERE ROWID = ${int(id)}`),
    claimOnce: async (claim) => Boolean(await insertClaim(claim)),

    enabledFeeds: async (limit) => (await query('read feeds',
      `SELECT * FROM DigestFeeds WHERE enabled = true ORDER BY ROWID ASC LIMIT ${int(limit)}`)).map(toFeed),
    allFeeds: async () => (await query('read names', 'SELECT * FROM DigestFeeds ORDER BY ROWID ASC LIMIT 300')).map(toFeed),

    // null and not '', so that an old value is really cleared.
    saveFeed: (id, { lastReadAt, problem, failures, urlHash, etag, lastModified }) => update('save feed', 'DigestFeeds', {
      ROWID: id,
      problem: problem || null,
      failures,
      ...(lastReadAt && { last_read_ms: lastReadAt }),
      ...(urlHash && { url_hash: urlHash, etag: etag || null, last_modified: lastModified || null }),
    }),

    async knownKeys(keys) {
      const known = new Set();
      for (const part of chunks(keys, IN_SIZE)) {
        const rows = await query('find items', `SELECT item_key FROM DigestItems WHERE item_key IN (${part.map(word).join(',')}) LIMIT ${IN_SIZE}`);
        for (const row of rows) known.add(row.item_key);
      }
      return known;
    },

    async saveItems(items, feedId, now) {
      const rows = items.map((item) => ({
        item_key: item.key,
        feed_id: feedId,
        published_ms: item.publishedAt,
        first_seen_ms: now,
        digest_state: item.state,
        ...(item.title && { item_title: item.title }),
        ...(item.link && { item_link: item.link }),
        ...(item.summary && { item_summary: item.summary }),
      }));
      for (const part of chunks(rows, WRITE_SIZE)) {
        try {
          await call('save items', table('DigestItems').insertRows(part));
        } catch (error) {
          if (error.code !== 'DUPLICATE_VALUE') throw error;
          // Some are there already, for example because the SDK sent the rows twice.
          // item_key is unique, so adding them one by one keeps each item once.
          for (const row of part) await insertOnce('save item', 'DigestItems', row);
        }
      }
    },

    itemsBefore: async (feedId, before) => (await query('find old items',
      `SELECT ROWID, item_key, digest_state FROM DigestItems WHERE feed_id = ${word(feedId)} AND first_seen_ms < ${int(before)} ` +
      'ORDER BY first_seen_ms ASC LIMIT 300')).map((row) => ({ id: String(row.ROWID), key: row.item_key, state: row.digest_state })),
    async deleteItems(ids) {
      for (const part of chunks(ids, WRITE_SIZE)) await call('delete items', table('DigestItems').deleteRows(part));
    },

    hasDigest: async (day) => (await query('find digest', `SELECT ROWID FROM Digests WHERE digest_day = ${word(day)} LIMIT 1`)).length > 0,
    startDigest: (day, now) => insertOnce('start digest', 'Digests', {
      digest_day: day, digest_state: 'building', email_state: 'none', item_count: 0, created_ms: now,
    }),
    unfinishedDigests: async () => (await query('find open digests',
      "SELECT ROWID, digest_day FROM Digests WHERE digest_state = 'building' ORDER BY digest_day ASC LIMIT 10")).map(toDigest),
    async waitingItems(limit) {
      if (limit <= 0) return [];
      return (await query('find waiting items',
        `SELECT ROWID FROM DigestItems WHERE digest_state = 'waiting' ORDER BY first_seen_ms ASC LIMIT ${int(limit)}`)).map((row) => String(row.ROWID));
    },
    async putIntoDigest(ids, day) {
      for (const part of chunks(ids, WRITE_SIZE)) {
        await call('fill digest', table('DigestItems').updateRows(part.map((id) => ({ ROWID: id, digest_state: day }))));
      }
    },
    finishDigest: (id, count, now) => update('finish digest', 'Digests', { ROWID: id, digest_state: 'ready', item_count: count, created_ms: now }),
    digestItems: async (day) => (await query('read digest items',
      'SELECT feed_id, item_title, item_link, item_summary, published_ms FROM DigestItems ' +
      `WHERE digest_state = ${word(day)} ORDER BY published_ms DESC LIMIT 300`)).map((row) => ({
      feedId: String(row.feed_id), title: row.item_title || '', link: row.item_link || '', summary: row.item_summary || '', publishedAt: Number(row.published_ms) || 0,
    })),

    digestsToSend: async (since) => (await query('find digests to send',
      "SELECT ROWID, digest_day FROM Digests WHERE digest_state = 'ready' AND email_state = 'none' " +
      `AND item_count > 0 AND created_ms > ${int(since)} ORDER BY digest_day ASC LIMIT 10`)).map(toDigest),
    setEmailState: (id, state) => update('save email state', 'Digests', { ROWID: id, email_state: state }),
    sendEmail: ({ from, to, subject, html }) => call('send email', mail.sendMail({
      from_email: from, to_email: to, subject, content: html, html_mode: true,
    })),
  };
}

module.exports = { createStore, describe };
