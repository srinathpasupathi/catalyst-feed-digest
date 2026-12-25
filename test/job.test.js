'use strict';
// The job with the real SDK packages against the fake Catalyst.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { zcAuth } = require('../functions/collect_feeds/node_modules/@zcatalyst/auth');
const { runJob, localTime, LEASE_MS, MAX_ITEMS_PER_DIGEST, FIRST_ITEMS } = require('../functions/collect_feeds/collector');
const { readConfig } = require('../functions/collect_feeds/config');
const { createStore, describe } = require('../functions/collect_feeds/store');
const { createFakeCatalyst, CATALYST_HEADERS } = require('../dev/fake-catalyst');
const { TABLES, rss } = require('../dev/fixtures');

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const EMAIL = { SEND_EMAIL: 'true', DIGEST_FROM: 'digest@example.com', DIGEST_TO: 'a@example.com, b@example.com' };
const item = (id, more = '') => `<item><title>Item ${id}</title><guid>${id}</guid><link>https://news.example/${id}</link>${more}</item>`;

async function setUp(t, env = {}, tables = TABLES) {
  const fake = createFakeCatalyst({ tables });
  await fake.start();
  t.after(fake.stop);
  const app = await zcAuth.init({ catalystHeaders: CATALYST_HEADERS }, { scope: 'admin' });
  const world = { fake, time: Date.UTC(2027, 1, 1, 6), feeds: new Map(), asked: [], store: createStore(app) };
  world.config = readConfig({ TIME_ZONE: 'UTC', DIGEST_HOUR: '7', ...env });
  world.feed = (name, answer, more = {}) => {
    const url = `https://${name}.example/feed`;
    world.feeds.set(url, answer);
    return fake.add('DigestFeeds', [{ feed_name: name, feed_url: url, enabled: true, ...more }])[0];
  };
  world.fetchFeed = async (url, validators) => {
    world.asked.push({ url, ...validators });
    const answer = world.feeds.get(url);
    if (answer instanceof Function) return answer(validators);
    return Array.isArray(answer) ? { text: rss(answer), url, etag: '', lastModified: '' } : answer;
  };
  world.run = (more = {}) => runJob({ store: world.store, fetchFeed: world.fetchFeed, config: world.config, now: () => world.time, ...more });
  world.good = async () => {
    const summary = await world.run();
    assert.deepEqual(summary.errors, []);
    return summary;
  };
  world.titles = (state) => fake.rows.DigestItems.filter((r) => r.digest_state === state).map((r) => r.item_title).sort();
  return world;
}

test('items are stored once and go into one digest a day', async (t) => {
  const world = await setUp(t);
  world.feed('news', [item(1), item(2)]);
  assert.equal((await world.good()).newItems, 2);
  assert.equal(world.fake.rows.Digests.length, 0, 'it is before 7');

  world.time += HOUR;
  assert.deepEqual((await world.good()).digests, [{ day: '2027-02-01', items: 2 }]);
  world.feeds.set('https://news.example/feed', [item(3), item(1), item(2)]);
  world.time += HOUR;
  assert.deepEqual((await world.good()).digests, []);
  assert.deepEqual(world.titles('waiting'), ['Item 3']);

  world.time += DAY;
  await world.good();
  assert.deepEqual(world.titles('2027-02-01'), ['Item 1', 'Item 2']);
  assert.deepEqual(world.titles('2027-02-02'), ['Item 3']);
  assert.equal(world.fake.rows.DigestItems.length, 3);
  assert.equal(world.fake.emails.length, 0, 'email is off unless it is switched on');
});

test('a new feed does not fill the digest', async (t) => {
  const world = await setUp(t);
  const date = (d) => `<pubDate>${new Date(world.time - d * DAY).toUTCString()}</pubDate>`;
  world.feed('news', [item(1, date(5)), item(2, date(4)), item(3, date(3)), item(4, date(2)), item(5, date(1))]);
  assert.equal((await world.good()).newItems, FIRST_ITEMS);
  assert.deepEqual(world.titles('waiting'), ['Item 3', 'Item 4', 'Item 5']);
  assert.deepEqual(world.titles('skipped'), ['Item 1', 'Item 2']);
});

test('old items with a new ID are not news, items without a date are', async (t) => {
  const world = await setUp(t);
  world.feed('news', [item(1)]);
  await world.good();
  world.feeds.set('https://news.example/feed', [item(1), item('old', `<pubDate>${new Date(world.time - 30 * DAY).toUTCString()}</pubDate>`), item('undated', '<pubDate>soon</pubDate>')]);
  await world.good();
  assert.deepEqual(world.titles('waiting'), ['Item 1', 'Item undated']);
  assert.deepEqual(world.titles('skipped'), ['Item old']);
});

test('items without an ID, repeats and empty items', async (t) => {
  const world = await setUp(t);
  const items = ['<item><title>No ID</title></item>', '<item><title>No ID</title></item>', '<item><link>https://news.example/only-link</link></item>', '<item></item>', item('A'), item('a')];
  world.feed('news', items);
  world.feed('blog', [item('A')]);
  await world.good();
  await world.good();
  assert.equal(world.fake.rows.DigestItems.length, 5, 'one without an ID, one link, A, a, and A of the other feed');
});

test('conditional requests use the last good answer, and only for the same address', async (t) => {
  const world = await setUp(t);
  const row = world.feed('news', ({ etag }) => (etag === '"v1"' ? { unchanged: true } : { text: rss([item(1)]), url: 'https://news.example/feed', etag: '"v1"', lastModified: 'Mon' }));
  await world.good();
  assert.equal((await world.good()).unchanged, 1);
  assert.deepEqual(world.asked.map((a) => a.etag), [undefined, '"v1"']);

  row.feed_url = 'https://moved.example/feed';
  world.feeds.set(row.feed_url, [item(9)]);
  await world.good();
  assert.equal(world.asked.at(-1).etag, undefined);
  assert.equal(row.etag, null, 'the old value is cleared');
});

test('ETag is saved only after the items are', async (t) => {
  const world = await setUp(t);
  const row = world.feed('news', { text: rss([item(1)]), url: 'https://news.example/feed', etag: '"v1"', lastModified: '' });
  world.fake.intercept = async ({ method, path }) => (method === 'POST' && path === '/table/DigestItems/row' ? { status: 500, code: 'INTERNAL_SERVER_ERROR' } : undefined);
  const summary = await world.run();
  assert.equal(summary.errors.length, 1);
  assert.equal(row.etag, null);
  world.fake.intercept = async () => undefined;
  assert.equal((await world.good()).newItems, 1);
});

test('a broken feed does not stop the others', async (t) => {
  const world = await setUp(t);
  const broken = world.feed('broken', { problem: 'timeout' });
  world.feed('page', { text: '<html></html>', url: 'https://page.example/', etag: '', lastModified: '' });
  world.feed('crash', () => { throw new Error('unexpected'); });
  world.feed('off', [item('off')], { enabled: false });
  world.feed('news', [item(1)]);
  await world.run();
  const summary = await world.run();
  assert.equal(summary.unreadable, 2);
  assert.match(summary.errors[0], /^feed \d+: unexpected$/);
  assert.deepEqual([broken.problem, broken.failures], ['timeout', '2']);
  assert.deepEqual(world.titles('waiting'), ['Item 1']);
  world.feeds.set('https://broken.example/feed', [item(2)]);
  await world.run();
  assert.deepEqual([broken.problem, broken.failures], [null, '0']);
});

test('two runs at the same time: one works, the other stops', async (t) => {
  const world = await setUp(t, EMAIL);
  world.time += 2 * HOUR;
  world.feed('news', [item(1), item(2)]);
  const results = await Promise.all(Array.from({ length: 10 }, () => world.run()));
  assert.equal(results.filter((r) => !r.skipped).length, 1);
  assert.equal(world.fake.emails.length, 1);
  assert.equal(world.fake.rows.DigestItems.length, 2);
  assert.deepEqual(world.fake.rows.DigestClaims.map((r) => r.claim_key), ['email-2027-02-01'], 'the run claim is given back');
});

test('even without the lease nothing is there twice', async (t) => {
  const world = await setUp(t, EMAIL);
  world.time += 2 * HOUR;
  world.feed('news', [item(1), item(2)]);
  const store = { ...world.store, claimRun: async () => '1' };
  await Promise.all(Array.from({ length: 10 }, () => world.run({ store })));
  assert.equal(world.fake.rows.DigestItems.length, 2);
  assert.equal(world.fake.rows.Digests.length, 1);
  assert.ok(world.fake.emails.length <= 1);
});

test('the claim of a crashed run ends', async (t) => {
  const world = await setUp(t);
  world.fake.add('DigestClaims', [{ claim_key: 'run', claim_owner: 'crashed', claimed_ms: world.time, expires_ms: world.time + LEASE_MS }]);
  assert.equal((await world.run()).skipped, true);
  world.time += LEASE_MS + 1;
  const results = await Promise.all([world.run(), world.run(), world.run()]);
  assert.equal(results.filter((r) => !r.skipped).length, 1);
});

test('a run claim whose answer is lost is still our own', async (t) => {
  const world = await setUp(t);
  world.feed('news', [item(1)]);
  let dropped = false;
  world.fake.intercept = async ({ method, path }) => {
    if (dropped || method !== 'POST' || path !== '/table/DigestClaims/row') return undefined;
    dropped = true;
    return 'drop';
  };
  const summary = await world.good();
  assert.equal(dropped, true);
  assert.equal(summary.newItems, 1);
});

test('items whose answer is lost are stored once', async (t) => {
  const world = await setUp(t);
  world.feed('news', [item(1), item(2)]);
  let dropped = false;
  world.fake.intercept = async ({ method, path }) => {
    if (dropped || method !== 'POST' || path !== '/table/DigestItems/row') return undefined;
    dropped = true;
    return 'drop';
  };
  await world.good();
  assert.equal(dropped, true);
  assert.equal(world.fake.rows.DigestItems.length, 2);
});

test('a batch with one item that is there already still saves the others', async (t) => {
  const world = await setUp(t);
  world.feed('news', [item(1), item(2), item(3)]);
  await world.good();
  world.fake.rows.DigestItems = world.fake.rows.DigestItems.filter((r) => r.item_title === 'Item 2');
  // As if another run had saved item 2 after this run looked.
  world.store.knownKeys = async () => new Set();
  await world.good();
  assert.deepEqual(world.titles('waiting'), ['Item 1', 'Item 2', 'Item 3']);
});

test('the email goes out once, with safe HTML', async (t) => {
  const world = await setUp(t, EMAIL);
  world.time += 2 * HOUR;
  world.feed('<b>news</b>', ['<item><title>&lt;img src=x onerror=alert(1)&gt;A &amp;lt;script&amp;gt; title</title><guid>1</guid><link>https://news.example/?a="&gt;&lt;script&gt;</link></item>', '<item><title>Bad link</title><link>javascript:alert(1)</link></item>'], { feed_url: 'https://html.example/feed' });
  world.feeds.set('https://html.example/feed', world.feeds.get('https://<b>news</b>.example/feed'));
  assert.equal((await world.good()).emails, 1);
  assert.equal((await world.good()).emails, 0);
  const [mail] = world.fake.emails;
  assert.equal(world.fake.emails.length, 1);
  assert.deepEqual([mail.from_email, mail.to_email, mail.html_mode], ['digest@example.com', 'a@example.com,b@example.com', 'true']);
  assert.equal(mail.subject, 'Feed digest, 1 February 2027: 2 new items');
  assert.doesNotMatch(mail.content, /<script|<img|<b>|javascript:/i);
  assert.match(mail.content, /A &#60;script&#62; title/);
  assert.equal(world.fake.rows.Digests[0].email_state, 'sent');
});

test('an email that fails is not sent again by itself', async (t) => {
  const world = await setUp(t, EMAIL);
  world.time += 2 * HOUR;
  world.feed('news', [item(1)]);
  world.fake.intercept = async ({ path }) => (path === '/email/send' ? { status: 400, code: 'INVALID_INPUT' } : undefined);
  const summary = await world.run();
  assert.match(summary.errors[0], /^email: send email: 400 INVALID_INPUT/);
  assert.equal(world.fake.rows.Digests[0].email_state, 'failed');
  world.fake.intercept = async () => undefined;
  await world.good();
  assert.equal(world.fake.emails.length, 0);

  // What the README says to do to send it after all.
  world.fake.rows.DigestClaims = [];
  world.fake.rows.Digests[0].email_state = 'none';
  await world.good();
  assert.equal(world.fake.emails.length, 1);
});

test('a crash between the claim and the email sends nothing twice', async (t) => {
  const world = await setUp(t, EMAIL);
  world.time += 2 * HOUR;
  world.feed('news', [item(1)]);
  world.fake.add('DigestClaims', [{ claim_key: 'email-2027-02-01', claim_owner: 'crashed', claimed_ms: 1, expires_ms: 0 }]);
  const summary = await world.run();
  assert.match(summary.errors[0], /check if it arrived/);
  assert.equal(world.fake.rows.Digests[0].email_state, 'unknown');
  await world.good();
  assert.equal(world.fake.emails.length, 0);
});

test('no email for an empty digest, and no old digests when email is switched on', async (t) => {
  const world = await setUp(t);
  world.time += 2 * HOUR;
  world.feed('news', [item(1)]);
  await world.good();
  world.time += 2 * DAY;
  await world.good();
  world.config = readConfig({ TIME_ZONE: 'UTC', DIGEST_HOUR: '7', ...EMAIL });
  await world.good();
  assert.deepEqual(world.fake.rows.Digests.map((d) => d.item_count), ['1', '0']);
  assert.equal(world.fake.emails.length, 0);
});

test('a digest that a crashed run left open is finished', async (t) => {
  const world = await setUp(t);
  world.time += 2 * HOUR;
  world.feed('news', [item(1), item(2)]);
  let updates = 0;
  world.fake.intercept = async ({ method, path }) => (method === 'PATCH' && path === '/table/Digests/row' && ++updates ? { status: 500, code: 'INTERNAL_SERVER_ERROR' } : undefined);
  assert.match((await world.run()).errors[0], /^digest: finish digest/);
  assert.equal(world.fake.rows.Digests[0].digest_state, 'building');
  world.fake.intercept = async () => undefined;
  assert.deepEqual((await world.good()).digests, [{ day: '2027-02-01', items: 2 }]);
});

test('a digest has a maximum, the rest waits for the next day', async (t) => {
  const world = await setUp(t);
  world.feed('news', []);
  await world.good();
  world.feeds.set('https://news.example/feed', Array.from({ length: 130 }, (_, i) => item(i)));
  world.time += 2 * HOUR;
  assert.equal((await world.good()).digests[0].items, MAX_ITEMS_PER_DIGEST);
  world.time += DAY;
  assert.equal((await world.good()).digests[0].items, 30);
});

test('old items are deleted only when they have left the feed', async (t) => {
  const world = await setUp(t);
  world.time += 2 * HOUR;
  world.feed('news', [item(1), item(2)]);
  await world.good();
  world.time += 91 * DAY;
  world.feeds.set('https://news.example/feed', [item(2), item(3)]);
  await world.good();
  assert.deepEqual(world.fake.rows.DigestItems.map((r) => r.item_title), ['Item 2', 'Item 3']);
});

test('long texts are cut before they are stored', async (t) => {
  const world = await setUp(t);
  world.feed('news', [`<item><guid>1</guid><title>${'t'.repeat(5000)}</title><description>${'d'.repeat(5000)}</description></item>`]);
  await world.good();
  const [row] = world.fake.rows.DigestItems;
  assert.deepEqual([row.item_title.length, row.item_summary.length], [200, 300]);
});

test('a column that is not unique stops the job before it writes', async (t) => {
  for (const [table, column] of [['DigestItems', 'item_key'], ['Digests', 'digest_day'], ['DigestClaims', 'claim_key']]) {
    const world = await setUp(t, {}, { ...TABLES, [table]: { ...TABLES[table], [column]: { max: 64 } } });
    await assert.rejects(world.run(), new RegExp(`${table}.${column} must exist`));
    assert.equal(world.fake.log.some((call) => call.method !== 'GET'), false);
  }
});

test('the day and hour follow the time zone', () => {
  assert.deepEqual(localTime(Date.UTC(2027, 1, 1, 23, 30), 'Asia/Kolkata'), { day: '2027-02-02', hour: 5 });
  assert.deepEqual(localTime(Date.UTC(2027, 1, 1, 0, 30), 'UTC'), { day: '2027-02-01', hour: 0 });
});

test('settings are checked, and email needs the exact word', () => {
  assert.equal(readConfig({}).sendEmail, false);
  const example = require('../functions/collect_feeds/catalyst-config.example.json').deployment.env_variables;
  assert.equal(readConfig(example).sendEmail, false);
  for (const env of [{ SEND_EMAIL: 'yes' }, { SEND_EMAIL: 'true' }, { TIME_ZONE: 'Mars/Base' }, { DIGEST_HOUR: '24' }, { KEEP_DAYS: '1' }]) {
    assert.throws(() => readConfig(env));
  }
});

test('the function itself: it closes the job, and logs no tokens', async (t) => {
  const world = await setUp(t);
  const handler = require('../functions/collect_feeds');
  const lines = [];
  t.mock.method(console, 'log', (...args) => lines.push(args.join(' ')));
  t.mock.method(console, 'error', (...args) => lines.push(args.join(' ')));
  const run = async (context) => {
    let result;
    await handler({}, { ...context, closeWithSuccess: () => { result = 'success'; }, closeWithFailure: () => { result = 'failure'; } });
    return result;
  };
  assert.equal(await run({ catalystHeaders: CATALYST_HEADERS }), 'success');
  assert.equal(world.fake.rows.Digests.length <= 1, true);
  assert.equal(await run({ catalystHeaders: { 'x-zc-admin-cred-token': 'secret-token' } }), 'failure');
  assert.doesNotMatch(lines.join('\n'), /secret-token/);
  assert.equal(describe({ statusCode: 400, code: 'X', message: 'm', value: 'secret-token' }), '400 X m');
});

test('every service gets the app, and both functions have the same render.js', () => {
  const read = (name) => fs.readFileSync(path.join(__dirname, '../functions', name), 'utf8');
  for (const name of ['collect_feeds/store.js', 'feed_digest/store.js']) {
    assert.doesNotMatch(read(name), /new (Datastore|Mail)\((?!app\))/);
  }
  assert.equal(read('collect_feeds/render.js'), read('feed_digest/render.js'));
});
