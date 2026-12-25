'use strict';
// npm run dev: reads three made-up feeds with the real job code, makes a digest
// and serves the page on this computer. Data is in memory and no email is sent.
const http = require('node:http');
const crypto = require('node:crypto');
const { zcAuth } = require('../functions/collect_feeds/node_modules/@zcatalyst/auth');
const { createFakeCatalyst, CATALYST_HEADERS } = require('./fake-catalyst');
const { TABLES, rss, atom } = require('./fixtures');
const { runJob } = require('../functions/collect_feeds/collector');
const { readConfig } = require('../functions/collect_feeds/config');
const { createStore } = require('../functions/collect_feeds/store');

const PORT = Number(process.env.PORT || 3000);
const BASE = '/server/feed_digest';
const ago = (hours) => new Date(Date.now() - hours * 3_600_000);
const FEEDS = {
  'https://news.example.com/feed': rss([
    `<item><title>Trains run again after the storm</title><link>https://news.example.com/1</link><guid>n1</guid><pubDate>${ago(3).toUTCString()}</pubDate><description>&lt;p&gt;All lines are &lt;b&gt;open&lt;/b&gt;.&lt;/p&gt;</description></item>`,
    '<item><title>An item with a broken date</title><link>https://news.example.com/2</link><pubDate>last Tuesday-ish</pubDate></item>',
  ]),
  'https://blog.example.org/atom.xml': atom([
    `<entry><id>urn:b1</id><title>Using &lt;template&gt; tags</title><link href="/posts/template"/><updated>${ago(30).toISOString()}</updated><summary type="html">&lt;script&gt;alert(1)&lt;/script&gt;Why they are useful &amp;amp; small.</summary></entry>`,
  ]),
  'https://gone.example.net/rss': undefined,
};

async function main() {
  const fake = createFakeCatalyst({ tables: TABLES });
  await fake.start();
  fake.add('DigestFeeds', [['News', 'https://news.example.com/feed'], ['A blog', 'https://blog.example.org/atom.xml'], ['Gone', 'https://gone.example.net/rss']]
    .map(([feed_name, feed_url]) => ({ feed_name, feed_url, enabled: true })));
  const app = await zcAuth.init({ catalystHeaders: CATALYST_HEADERS }, { scope: 'admin' });
  const fetchFeed = async (url) => (FEEDS[url] ? { text: FEEDS[url], url, etag: '', lastModified: '' } : { problem: 'http_404' });
  console.log(await runJob({ store: createStore(app), fetchFeed, config: readConfig({ DIGEST_HOUR: '0' }) }));

  const key = crypto.randomBytes(32).toString('base64url');
  process.env.DIGEST_KEY_HASH = crypto.createHash('sha256').update(key).digest('hex');
  const handler = require('../functions/feed_digest');
  const server = http.createServer((req, res) => {
    if (!req.url.startsWith(BASE)) return res.writeHead(302, { Location: `${BASE}/` }).end();
    req.url = req.url.slice(BASE.length).replace(/^(?!\/)/, '/');
    Object.assign(req.headers, CATALYST_HEADERS);
    return handler(req, res);
  });
  server.listen(PORT, '127.0.0.1', () => console.log(`http://127.0.0.1:${PORT}${BASE}/\nKey: ${key}`));
}

main();
