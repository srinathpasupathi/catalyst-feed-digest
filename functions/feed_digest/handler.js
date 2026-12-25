'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { renderDigest } = require('./render');

const read = (name) => fs.readFileSync(path.join(__dirname, 'page', name), 'utf8');
const script = read('page.js');
const page = read('page.html').replace('/*style*/', () => read('style.css')).replace('/*script*/', () => script);
const HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  // 'unsafe-inline' is only for styles: the email in the frame has style attributes
  // and the frame gets these rules too. Scripts run by hash, so none in the email can.
  'Content-Security-Policy': `default-src 'none'; script-src 'sha256-${crypto.createHash('sha256').update(script).digest('base64')}'; `
    + "style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
};
const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

function createHandler({ getStore, keyHash, log = console }) {
  return async (req, res) => {
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, { ...HEADERS, 'Content-Type': `${type}; charset=utf-8` });
      res.end(type === 'application/json' ? JSON.stringify(body) : body);
    };
    const parts = req.url.split('?')[0].split('/').filter(Boolean);
    if (req.method !== 'GET') return send(405, { error: 'method_not_allowed' });
    if (!parts.length) return send(200, page, 'text/html');
    if (parts[0] !== 'api') return send(404, { error: 'not_found' });

    if (!/^[0-9a-f]{64}$/.test(keyHash || '')) return send(503, { error: 'not_configured', message: 'DIGEST_KEY_HASH is not set, so nothing is shown' });
    const given = crypto.createHash('sha256').update(String(req.headers['x-digest-key'] || '')).digest();
    if (!crypto.timingSafeEqual(given, Buffer.from(keyHash, 'hex'))) return send(401, { error: 'unauthorized', message: 'Wrong or missing key' });

    try {
      const store = await getStore(req);
      if (parts[1] === 'feeds' && parts.length === 2) {
        const feeds = await store.feeds();
        return send(200, { feeds: feeds.map(({ id, lastReadAt, ...feed }) => ({ ...feed, lastReadAt: iso(lastReadAt) })) });
      }
      if (parts[1] === 'digests' && parts.length <= 3) {
        const digests = await store.digests();
        if (parts.length === 2) return send(200, { digests: digests.map((d) => ({ ...d, createdAt: iso(d.createdAt) })) });
        const digest = parts[2] === 'latest' ? digests[0] : digests.find((d) => d.day === parts[2]);
        if (!digest) return send(404, { error: 'not_found', message: 'No such digest' });
        const [items, feeds] = await Promise.all([store.items(digest.day), store.feeds()]);
        const names = new Map(feeds.map((feed) => [feed.id, feed.name]));
        return send(200, {
          day: digest.day,
          ...renderDigest({ day: digest.day, items, names }),
          items: items.map(({ feedId, publishedAt, ...item }) => ({ feed: names.get(feedId) || 'Other', ...item, publishedAt: iso(publishedAt) })),
        });
      }
      return send(404, { error: 'not_found' });
    } catch (error) {
      // Not the whole error: some SDK errors contain the request headers.
      log.error('Reading failed:', error?.statusCode, error?.code, error?.message);
      return send(503, { error: 'unavailable', message: 'Please try again in a minute' });
    }
  };
}

module.exports = { createHandler };
