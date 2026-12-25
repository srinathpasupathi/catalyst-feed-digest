'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { FeedError } = require('./fetcher');
const { parseFeed } = require('./parser');
const { renderDigest } = require('./render');
const { cut } = require('./text');

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const MAX_FEEDS = 50;
const PARALLEL_FEEDS = 5;
const COLLECTING_MS = 8 * MINUTE; // no new feed starts after this
// Longer than the 15 minutes a job function can run, so a run that is still
// going never loses its lease. A crashed run blocks others for this long.
const LEASE_MS = 16 * MINUTE;
const MAX_ITEMS_PER_FEED = 200;
const FIRST_ITEMS = 3; // of a feed that is new here, so it does not fill the digest
const MAX_AGE = 14 * DAY; // older items are not news, even if their ID is new
const MAX_ITEMS_PER_DIGEST = 100;

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/** One scheduled run. `store` and `fetchFeed` are passed in so tests can replace them. */
async function runJob({ store, fetchFeed, config, now = Date.now }) {
  const summary = { feeds: 0, unchanged: 0, unreadable: 0, newItems: 0, digests: [], emails: 0, errors: [] };
  const claim = { key: 'run', owner: randomUUID(), at: now(), expiresAt: now() + LEASE_MS };
  const claimId = await store.claimRun(claim);
  if (!claimId) return { skipped: true, errors: [] };
  const attempt = async (step, action) => {
    try {
      await action();
    } catch (error) {
      summary.errors.push(`${step}: ${error.message}`);
    }
  };
  try {
    // One step that fails must not stop the others: a digest of what is there is
    // better than none.
    await attempt('feeds', () => collectAll({ store, fetchFeed, config, now, summary, attempt }));
    await attempt('digest', () => makeDigests({ store, config, now, summary }));
    await attempt('email', () => sendDigests({ store, config, now, summary }));
  } finally {
    await attempt('release', () => store.releaseRun(claimId));
  }
  return summary;
}

async function collectAll({ store, fetchFeed, config, now, summary, attempt }) {
  const startedAt = now();
  const enabled = await store.enabledFeeds(MAX_FEEDS + 1);
  const queue = enabled.slice(0, MAX_FEEDS);
  if (enabled.length > MAX_FEEDS) summary.errors.push(`more than ${MAX_FEEDS} feeds are enabled, the rest is not read`);
  const worker = async () => {
    while (queue.length && now() - startedAt < COLLECTING_MS) {
      const feed = queue.shift();
      await attempt(`feed ${feed.id}`, () => collectOne({ store, fetchFeed, config, now, summary, feed }));
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_FEEDS }, worker));
  if (queue.length) summary.errors.push(`no time left for ${queue.length} feeds`);
}

async function collectOne({ store, fetchFeed, config, now, summary, feed }) {
  summary.feeds++;
  // The hash shows that ETag and Last-Modified belong to this address. If someone
  // changes the address in the table, the feed counts as new.
  const urlHash = sha256(feed.url);
  const isNew = feed.urlHash !== urlHash;
  const answer = await fetchFeed(feed.url, isNew ? {} : { etag: feed.etag, lastModified: feed.lastModified });
  if (answer.unchanged) {
    summary.unchanged++;
    return store.saveFeed(feed.id, { lastReadAt: now(), problem: '', failures: 0 });
  }
  let items;
  try {
    if (answer.problem) throw new FeedError(answer.problem);
    items = prepare(parseFeed(answer.text, { baseUrl: answer.url, now: now() }), feed.id);
  } catch (error) {
    if (!(error instanceof FeedError)) throw error;
    summary.unreadable++;
    return store.saveFeed(feed.id, { problem: error.problem, failures: feed.failures + 1 });
  }

  const kept = items.slice(0, MAX_ITEMS_PER_FEED);
  const known = await store.knownKeys(kept.map((item) => item.key));
  const fresh = kept
    .map((item, i) => ({ ...item, state: (isNew && i >= FIRST_ITEMS) || (item.publishedAt && item.publishedAt < now() - MAX_AGE) ? 'skipped' : 'waiting' }))
    .filter((item) => !known.has(item.key));
  await store.saveItems(fresh, feed.id, now());
  summary.newItems += fresh.filter((item) => item.state === 'waiting').length;

  // Only what has left the feed can be deleted, or it would come back as new.
  const inFeed = new Set(items.map((item) => item.key));
  const old = await store.itemsBefore(feed.id, now() - config.keepDays * DAY);
  await store.deleteItems(old.filter((item) => item.state !== 'waiting' && !inFeed.has(item.key)).map((item) => item.id));

  // Last, so that a crash before this point makes the next run read it all again.
  return store.saveFeed(feed.id, {
    lastReadAt: now(), problem: '', failures: 0, urlHash, etag: answer.etag, lastModified: answer.lastModified,
  });
}

/** Gives every item its key, drops empty ones and repeats, newest first. */
function prepare(items, feedId) {
  const byKey = new Map();
  for (const item of items) {
    const identity = item.id || item.link || [item.title, item.summary].filter(Boolean).join('\n');
    if (!identity || !(item.title || item.link || item.summary)) continue;
    const key = sha256(`${feedId}\n${identity}`);
    if (byKey.has(key)) continue;
    byKey.set(key, { key, title: cut(item.title, 200), link: item.link, summary: cut(item.summary, 300), publishedAt: item.publishedAt });
  }
  return [...byKey.values()].sort((a, b) => b.publishedAt - a.publishedAt);
}

function localTime(ms, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(ms).map(({ type, value }) => [type, value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

async function makeDigests({ store, config, now, summary }) {
  const { day, hour } = localTime(now(), config.timeZone);
  // digest_day is unique, so a day can have only one digest.
  if (hour >= config.digestHour && !await store.hasDigest(day)) await store.startDigest(day, now());
  // Also finishes a digest that an earlier run started before it crashed.
  for (const digest of await store.unfinishedDigests()) {
    const inside = (await store.digestItems(digest.day)).length;
    const waiting = await store.waitingItems(MAX_ITEMS_PER_DIGEST - inside);
    await store.putIntoDigest(waiting, digest.day);
    const count = (await store.digestItems(digest.day)).length;
    await store.finishDigest(digest.id, count, now());
    summary.digests.push({ day: digest.day, items: count });
  }
}

async function sendDigests({ store, config, now, summary }) {
  if (!config.sendEmail) return;
  const problems = [];
  // A digest without items is not worth an email, and one from the day before
  // yesterday is not news.
  for (const digest of await store.digestsToSend(now() - DAY)) {
    // The claim comes before the email. After a crash in between, the email is
    // missing, but it can never be sent by two runs. The digest is still on the page.
    if (!await store.claimOnce({ key: `email-${digest.day}`, owner: randomUUID(), at: now(), expiresAt: 0 })) {
      await store.setEmailState(digest.id, 'unknown');
      problems.push(`an earlier run stopped while it sent ${digest.day}, so check if it arrived`);
      continue;
    }
    let state = 'sent';
    try {
      const names = new Map((await store.allFeeds()).map((feed) => [feed.id, feed.name]));
      const { subject, html } = renderDigest({ day: digest.day, items: await store.digestItems(digest.day), names });
      await store.sendEmail({ from: config.from, to: config.to, subject, html });
      summary.emails++;
    } catch (error) {
      state = 'failed';
      problems.push(error.message);
    }
    await store.setEmailState(digest.id, state);
  }
  if (problems.length) throw new Error(problems.join('; '));
}

module.exports = { runJob, localTime, LEASE_MS, MAX_FEEDS, MAX_ITEMS_PER_DIGEST, FIRST_ITEMS };
