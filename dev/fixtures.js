'use strict';
// The tables from the README, and three made-up feeds.
const TABLES = {
  DigestFeeds: {
    feed_url: { max: 255, unique: true }, feed_name: { max: 100 }, enabled: { bool: true }, url_hash: { max: 64 }, etag: { max: 255 }, last_modified: { max: 255 },
    last_read_ms: { int: true }, problem: { max: 20 }, failures: { int: true },
  },
  DigestItems: {
    item_key: { max: 64, unique: true }, feed_id: { max: 20 }, item_title: { max: 255 }, item_link: { max: 10000 }, item_summary: { max: 10000 },
    published_ms: { int: true }, first_seen_ms: { int: true }, digest_state: { max: 10 },
  },
  Digests: {
    digest_day: { max: 10, unique: true }, digest_state: { max: 10 }, email_state: { max: 10 }, item_count: { int: true }, created_ms: { int: true },
  },
  DigestClaims: { claim_key: { max: 30, unique: true }, claim_owner: { max: 36 }, claimed_ms: { int: true }, expires_ms: { int: true } },
};

const rss = (items) => `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel><title>A feed</title><link>https://news.example.com/</link><atom:link rel="self" href="https://news.example.com/feed"/>${items.join('\n')}</channel></rss>`;
const atom = (entries) => `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>A blog</title><id>urn:blog</id><updated>2027-02-01T00:00:00Z</updated>${entries.join('\n')}</feed>`;

module.exports = { TABLES, rss, atom };
