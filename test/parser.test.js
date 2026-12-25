'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseFeed, parseDate } = require('../functions/collect_feeds/parser');
const { toText, cut } = require('../functions/collect_feeds/text');
const { rss, atom } = require('../dev/fixtures');

const NOW = Date.UTC(2027, 1, 2);
const parse = (text) => parseFeed(text, { baseUrl: 'https://news.example.com/feeds/all.xml', now: NOW });
const one = (xml) => parse(rss([`<item>${xml}</item>`]))[0];

test('RSS 2.0', () => {
  assert.deepEqual(one(`<title>Fish &amp; chips</title><link>https://news.example.com/1?a=1&amp;b=2</link>
    <guid isPermaLink="false">id-1</guid><pubDate>Mon, 01 Feb 2027 10:00:00 +0100</pubDate>
    <description><![CDATA[<p>One</p><p>Two &amp; <b>three</b></p>]]></description>`), {
    id: 'id-1', title: 'Fish & chips', link: 'https://news.example.com/1?a=1&b=2', summary: 'One Two & three', publishedAt: Date.UTC(2027, 1, 1, 9),
  });
});

test('Atom', () => {
  assert.deepEqual(parse(atom([`<entry><id>urn:1</id><title>Using &lt;b&gt; tags</title>
    <link rel="enclosure" href="https://a.example/file.mp3"/><link rel="alternate" href="../1"/>
    <published>2027-02-01T10:00:00Z</published><updated>2027-02-01T12:00:00Z</updated>
    <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>One</p><p>Two</p></div></content></entry>`])), [{
    id: 'urn:1', title: 'Using <b> tags', link: 'https://news.example.com/1', summary: 'One Two', publishedAt: Date.UTC(2027, 1, 1, 10),
  }]);
  const html = parse(atom(['<entry><id>x</id><title type="html">A &lt;b&gt;bold&lt;/b&gt; move</title></entry>']))[0];
  assert.equal(html.title, 'A bold move');
  const prefixed = parse('<a:feed xmlns:a="http://www.w3.org/2005/Atom"><a:entry><a:id>1</a:id><a:title>Yes</a:title></a:entry></a:feed>');
  assert.equal(prefixed[0].title, 'Yes');
});

test('RSS 1.0 has its items outside the channel', () => {
  const items = parse(`<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
    <channel><title>x</title></channel><item><title>Old school</title><link>https://a.example/1</link><dc:date>2027-02-01T10:00:00+01:00</dc:date></item></rdf:RDF>`);
  assert.deepEqual([items.length, items[0].title, items[0].publishedAt], [1, 'Old school', Date.UTC(2027, 1, 1, 9)]);
});

test('elements with a prefix do not replace the real ones', () => {
  const item = one(`<title>Real</title><media:title xmlns:media="http://search.yahoo.com/mrss/">Photo</media:title>
    <media:group><media:title>Nested</media:title></media:group><atom:link href="https://other.example/"/><link>https://a.example/1</link>`);
  assert.deepEqual([item.title, item.link], ['Real', 'https://a.example/1']);
});

test('missing links and IDs', () => {
  assert.equal(one('<guid>https://a.example/1</guid>').link, 'https://a.example/1');
  assert.equal(one('<guid isPermaLink="false">https://a.example/1</guid>').link, '');
  assert.equal(one('<title>x</title>').id, '');
});

test('only web links are kept', () => {
  for (const link of ['javascript:alert(1)', 'data:text/html,x', 'https://user:pw@a.example/', 'http://', `https://a.example/${'x'.repeat(2000)}`]) {
    assert.equal(one(`<link>${link}</link>`).link, '', link.slice(0, 40));
  }
  assert.equal(one('<link>/relative</link>').link, 'https://news.example.com/relative');
});

test('dates that are broken, missing or not believable become 0', () => {
  for (const date of ['', undefined, 'yesterday', '32 Foo 2027 99:00', '0000-00-00T00:00:00Z', 'Thu, 01 Jan 1970 00:00:00 GMT', '2099-01-01T00:00:00Z', 'x'.repeat(100)]) {
    assert.equal(parseDate(date, NOW), 0, String(date).slice(0, 30));
  }
});

test('dates without a time zone are UTC on every machine', () => {
  const zone = process.env.TZ;
  try {
    process.env.TZ = 'Asia/Kolkata';
    assert.equal(parseDate('2027-02-01T10:00:00', NOW), Date.UTC(2027, 1, 1, 10));
    assert.equal(parseDate('Mon, 01 Feb 2027 10:00:00', NOW), Date.UTC(2027, 1, 1, 10));
    assert.equal(parseDate('Mon, 01 Feb 2027 10:00:00 EST', NOW), Date.UTC(2027, 1, 1, 15));
  } finally {
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
  }
});

test('mistakes in the XML do not lose the rest', () => {
  const items = parse(rss(['<item><title>Salt & pepper &nbsp; <br> more</title><guid>1</guid></item>', '<item><title>Second</title><guid>2</guid></item>', '<item><title>Third</title>'])
    .replace('</channel></rss>', '')); // the end is missing, so the third item is not complete
  assert.deepEqual(items.map((i) => i.id), ['1', '2']);
  assert.equal(items[0].title, 'Salt & pepper more');
});

test('something that is not a feed is a problem', () => {
  for (const text of ['<!doctype html><html><body><item><title>x</title></item></body></html>', '', 'hello', '{"a":1}']) {
    assert.throws(() => parse(text), { problem: 'not_a_feed' });
  }
});

test('entities from a DTD are not expanded', () => {
  const lol = `<!DOCTYPE rss [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;"><!ENTITY x SYSTEM "file:///etc/passwd">]>`;
  const [item] = parse(`${lol}<rss><channel><item><guid>1</guid><title>&b;&x;</title></item></channel></rss>`);
  assert.doesNotMatch(item.title, /aaaa|root/);
});

test('HTML becomes plain text', () => {
  assert.equal(toText('<script>alert(1)</script>a<style>b{}</style><!-- c -->d'), 'a d');
  assert.equal(toText('<p>All lines are <b>open</b>.</p><p>H<sub>2</sub>O</p>'), 'All lines are open. H2O');
  assert.equal(toText('1 < 2 &lt;b&gt; &#x41;&#66; &hellip; &nope; &constructor;'), '1 < 2 <b> AB … &nope; &constructor;');
  assert.equal(toText('safe\u202egnp.exe\u0000 \n x'), 'safe gnp.exe x');
  assert.equal(toText('&#55357; &#99999999; &#0;').isWellFormed(), true);
});

test('hostile HTML does not take long', () => {
  const started = performance.now();
  for (const part of ['<a', '<script', '<!--', '&#', '<script></scrip']) toText(part.repeat(100_000));
  assert.ok(performance.now() - started < 1500);
});

test('cutting keeps emoji whole', () => {
  assert.equal(cut('short', 10), 'short');
  assert.equal(cut('abcdefgh', 5), 'abcd…');
  assert.ok(cut('ab😀😀😀', 4).isWellFormed());
  assert.ok(cut('x'.repeat(500), 200).length <= 200);
});
