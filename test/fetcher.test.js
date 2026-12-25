'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');
const { fetchFeed } = require('../functions/collect_feeds/fetcher');
const { isPublicAddress } = require('../functions/collect_feeds/addresses');

let server;
let base;
let answer;
const seen = [];

before(async () => {
  server = http.createServer((req, res) => { seen.push(req); answer(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));

// The test server is on this computer, which the real settings block.
const open = (more) => ({ ports: ['', String(server.address().port)], isAllowedAddress: () => true, ...more });
const get = (reply, validators, more) => {
  answer = reply;
  seen.length = 0;
  return fetchFeed(`${base}/feed`, validators, open(more));
};

test('a feed is read, with the headers for the next time', async () => {
  const result = await get((req, res) => res.writeHead(200, { ETag: '"a1"', 'Last-Modified': 'Mon, 01 Feb 2027 10:00:00 GMT' }).end('<rss/>'));
  assert.deepEqual(result, { text: '<rss/>', url: `${base}/feed`, etag: '"a1"', lastModified: 'Mon, 01 Feb 2027 10:00:00 GMT' });
  assert.equal(seen[0].headers['if-none-match'], undefined);
});

test('conditional requests: 304 means unchanged', async () => {
  const result = await get((req, res) => res.writeHead(304).end(), { etag: '"a1"', lastModified: 'Mon, 01 Feb 2027 10:00:00 GMT' });
  assert.deepEqual(result, { unchanged: true });
  assert.equal(seen[0].headers['if-none-match'], '"a1"');
  assert.equal(seen[0].headers['if-modified-since'], 'Mon, 01 Feb 2027 10:00:00 GMT');
  assert.deepEqual(await get((req, res) => res.writeHead(304).end()), { problem: 'http_304' }, 'nobody asked for a 304');
});

test('headers that do not fit into the table are not kept', async () => {
  const result = await get((req, res) => res.writeHead(200, { ETag: `"${'x'.repeat(300)}"`, 'Last-Modified': 'caf\u00e9' }).end('x'));
  assert.deepEqual([result.etag, result.lastModified], ['', '']);
});

test('a body that is too large is stopped, also when it is packed', async () => {
  const plain = await get((req, res) => { res.writeHead(200); const more = () => { while (res.write('x'.repeat(65536))); }; res.on('drain', more); more(); }, {}, { maxBytes: 200_000 });
  assert.deepEqual(plain, { problem: 'too_large' });
  const bomb = zlib.gzipSync(Buffer.alloc(5_000_000));
  assert.ok(bomb.length < 200_000);
  assert.deepEqual(await get((req, res) => res.writeHead(200, { 'Content-Encoding': 'gzip' }).end(bomb), {}, { maxBytes: 200_000 }), { problem: 'too_large' });
});

test('packed answers are unpacked, broken ones are a problem', async () => {
  const reply = (encoding, body) => (req, res) => res.writeHead(200, { 'Content-Encoding': encoding }).end(body);
  assert.equal((await get(reply('gzip', zlib.gzipSync('<rss/>')))).text, '<rss/>');
  assert.equal((await get(reply('br', zlib.brotliCompressSync('<rss/>')))).text, '<rss/>');
  assert.deepEqual(await get(reply('gzip', 'not gzip')), { problem: 'encoding' });
  assert.deepEqual(await get(reply('constructor', 'x')), { problem: 'encoding' });
});

test('slow answers and slow bodies run into one time limit', async () => {
  const started = performance.now();
  assert.deepEqual(await get(() => {}, {}, { timeoutMs: 100 }), { problem: 'timeout' });
  assert.deepEqual(await get((req, res) => { res.writeHead(200); res.write('<rss>'); }, {}, { timeoutMs: 100 }), { problem: 'timeout' });
  assert.ok(performance.now() - started < 2000);
});

test('a connection that breaks in the body is a problem, not half a feed', async () => {
  const result = await get((req, res) => { res.writeHead(200, { 'Content-Length': 1000 }); res.write('<rss>'); setTimeout(() => req.socket.destroy(), 20); });
  assert.deepEqual(result, { problem: 'connection' });
});

test('error pages are not read', async () => {
  assert.deepEqual(await get((req, res) => res.writeHead(500).end('x')), { problem: 'http_500' });
  assert.deepEqual(await get((req, res) => res.writeHead(429).end('x')), { problem: 'http_429' });
});

test('old character sets are read right', async () => {
  const latin = Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><t>caf\u00e9</t>', 'latin1');
  assert.match((await get((req, res) => res.writeHead(200).end(latin))).text, /café/);
  assert.match((await get((req, res) => res.writeHead(200, { 'Content-Type': 'text/xml; charset=windows-1252' }).end(Buffer.from([0x93, 0x41, 0x94])))).text, /“A”/);
  assert.match((await get((req, res) => res.writeHead(200, { 'Content-Type': 'text/xml; charset=nonsense' }).end('é'))).text, /é/);
  assert.equal((await get((req, res) => res.writeHead(200).end(Buffer.from('\ufeff<rss/>', 'utf16le')))).text, '<rss/>');
});

test('redirects are followed a few times, and the last address counts', async () => {
  const result = await get((req, res) => (req.url === '/feed' ? res.writeHead(301, { Location: '/new' }).end() : res.writeHead(200).end('ok')));
  assert.equal(result.url, `${base}/new`);
  assert.deepEqual(await get((req, res) => res.writeHead(302, { Location: '/feed' }).end()), { problem: 'redirects' });
  assert.equal(seen.length, 4);
});

test('addresses inside are blocked: directly, through DNS and through a redirect', async () => {
  for (const address of ['http://127.0.0.1/', 'http://169.254.169.254/latest', 'http://[::1]/', 'http://10.0.0.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://[::ffff:127.0.0.1]/', 'http://example.com:22/']) {
    assert.deepEqual(await fetchFeed(address), { problem: 'blocked' }, address);
  }
  for (const address of ['file:///etc/passwd', 'ftp://example.com/', 'http://user:pw@example.com/', 'nonsense', '']) {
    assert.deepEqual(await fetchFeed(address), { problem: 'bad_url' }, address);
  }
  const resolve = (hostname, options, callback) => callback(null, [{ address: '93.184.216.34', family: 4 }, { address: '192.168.1.1', family: 4 }]);
  assert.deepEqual(await fetchFeed('http://feed.example/', {}, { resolve }), { problem: 'blocked' });

  let reached = false;
  const redirect = await get((req, res) => { reached ||= req.url === '/inside'; res.writeHead(302, { Location: `http://localhost:${server.address().port}/inside` }).end(); }, {}, {
    isAllowedAddress: (address) => address === '127.0.0.1' && !seen.length, // the first address only
  });
  assert.deepEqual(redirect, { problem: 'blocked' });
  assert.equal(reached, false);
});

test('public addresses are let through', () => {
  for (const address of ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946']) assert.equal(isPublicAddress(address), true, address);
  for (const address of ['100.64.0.1', '172.16.0.1', 'fd00::1', 'fe80::1', '64:ff9b::7f00:1', '2002:7f00:1::', 'x']) assert.equal(isPublicAddress(address), false, address);
});
