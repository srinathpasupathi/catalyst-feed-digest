'use strict';
// The function that shows the digest, over HTTP.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const { createFakeCatalyst, CATALYST_HEADERS } = require('../dev/fake-catalyst');
const { TABLES } = require('../dev/fixtures');
const { renderDigest } = require('../functions/feed_digest/render');
const { createHandler } = require('../functions/feed_digest/handler');

const KEY = crypto.randomBytes(32).toString('base64url');
let fake;
let server;
let base;
let handler;

before(async () => {
  fake = createFakeCatalyst({ tables: TABLES });
  await fake.start();
  process.env.DIGEST_KEY_HASH = crypto.createHash('sha256').update(KEY).digest('hex');
  handler = require('../functions/feed_digest');
  server = http.createServer((req, res) => handler(Object.assign(req, { headers: { ...req.headers, ...CATALYST_HEADERS } }), res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await fake.stop();
  await new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });
});
beforeEach(() => { fake.log.length = 0; });

const get = async (path, headers = { 'x-digest-key': KEY }) => {
  const response = await fetch(base + path, { headers });
  return { status: response.status, body: await response.json() };
};

test('without the right key nothing is read', async () => {
  for (const headers of [{}, { 'x-digest-key': 'wrong' }, { 'x-digest-key': process.env.DIGEST_KEY_HASH }]) {
    for (const path of ['/api/digests', '/api/digests/latest', '/api/feeds', '/api/nothing']) {
      assert.equal((await get(path, headers)).status, 401);
    }
  }
  assert.equal((await get(`/api/digests?x-digest-key=${KEY}`, {})).status, 401);
  assert.equal(fake.log.length, 0);
});

test('without a key hash everything is closed', async () => {
  for (const keyHash of [undefined, '', 'put the hash here']) {
    let status;
    await createHandler({ keyHash, getStore: () => assert.fail() })({ method: 'GET', url: '/api/digests', headers: {} }, { writeHead: (s) => { status = s; }, end() {} });
    assert.equal(status, 503);
  }
});

test('digests and feeds can be read', async () => {
  assert.equal((await get('/api/digests/latest')).status, 404);
  const [feed] = fake.add('DigestFeeds', [{ feed_url: 'https://news.example/feed?token=hidden', feed_name: 'News', enabled: true, failures: 2, problem: 'timeout' }]);
  fake.add('Digests', [
    { digest_day: '2027-02-01', digest_state: 'ready', email_state: 'none', item_count: 1, created_ms: Date.UTC(2027, 1, 1, 7) },
    { digest_day: '2027-02-02', digest_state: 'ready', email_state: 'none', item_count: 0, created_ms: Date.UTC(2027, 1, 2, 7) },
    { digest_day: '2027-02-03', digest_state: 'building', email_state: 'none', item_count: 0, created_ms: 1 },
  ]);
  fake.add('DigestItems', [
    { item_key: '1', feed_id: feed.ROWID, item_title: '<script>x</script>', item_link: 'https://news.example/1', published_ms: 0, first_seen_ms: 1, digest_state: '2027-02-01' },
    { item_key: '2', feed_id: feed.ROWID, item_title: 'Waiting', published_ms: 0, first_seen_ms: 1, digest_state: 'waiting' },
  ]);

  const { body: { digests } } = await get('/api/digests');
  assert.deepEqual(digests.map((d) => [d.day, d.items]), [['2027-02-02', 0], ['2027-02-01', 1]]);
  assert.equal((await get('/api/digests/latest')).body.day, '2027-02-02');
  const { body } = await get('/api/digests/2027-02-01');
  assert.equal(body.subject, 'Feed digest, 1 February 2027: 1 new item');
  assert.doesNotMatch(body.html, /<script/);
  assert.deepEqual(body.items, [{ feed: 'News', title: '<script>x</script>', link: 'https://news.example/1', summary: '', publishedAt: null }]);

  for (const day of ['2027-02-03', '2026-01-01', "x'%20OR%20'1'='1", '..']) assert.equal((await get(`/api/digests/${day}`)).status, 404, day);

  const feeds = await get('/api/feeds');
  assert.deepEqual(feeds.body.feeds, [{ name: 'News', enabled: true, problem: 'timeout', failures: 2, lastReadAt: null }]);
  assert.doesNotMatch(JSON.stringify(feeds.body), /hidden/, 'a feed address can contain a token');
  assert.ok(fake.log.every((call) => call.path === '/query' && call.raw.includes('SELECT')), 'it only reads');
});

test('the page has no data in it and allows only its own script', async () => {
  for (const path of ['/', '']) {
    const response = await fetch(base + path);
    const html = await response.text();
    const script = /<script>([\s\S]*)<\/script>/.exec(html)[1];
    const hash = crypto.createHash('sha256').update(script).digest('base64');
    const policy = response.headers.get('content-security-policy');
    assert.ok(policy.includes(`script-src 'sha256-${hash}'`));
    assert.match(policy, /default-src 'none'/);
    assert.match(html, /sandbox="allow-popups allow-popups-to-escape-sandbox"/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
  assert.equal(fake.log.length, 0);
  assert.equal((await fetch(base, { method: 'POST' })).status, 405);
});

test('an error of Catalyst is a 503 without details', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  fake.intercept = async () => ({ status: 500, code: 'INTERNAL_SERVER_ERROR' });
  const { status, body } = await get('/api/digests');
  fake.intercept = async () => undefined;
  assert.deepEqual([status, body.error], [503, 'unavailable']);
  assert.doesNotMatch(JSON.stringify([body, log.mock.calls.map((c) => c.arguments)]), /oauthtoken|INTERNAL.*body/);
});

test('rendering: links from a changed row, missing titles, order', () => {
  const names = new Map([['1', 'Zebra'], ['2', 'Apple & pear']]);
  const { html } = renderDigest({ day: '2027-02-01', names, items: [
    { feedId: '1', title: 'Old', link: '', summary: '', publishedAt: 1 },
    { feedId: '1', title: 'New', link: 'javascript:alert(1)', summary: '"quoted"', publishedAt: 2 },
    { feedId: '2', title: '', link: 'https://a.example/x', summary: '', publishedAt: 0 },
    { feedId: '9', title: '', link: '', summary: 'text', publishedAt: 0 },
  ] });
  assert.doesNotMatch(html, /javascript:/);
  assert.ok(html.indexOf('Apple &#38; pear') < html.indexOf('Zebra'));
  assert.ok(html.indexOf('New') < html.indexOf('Old'));
  assert.match(html, />https:\/\/a\.example\/x</);
  assert.match(html, /Without a title/);
  assert.match(html, /&#34;quoted&#34;/);
});
