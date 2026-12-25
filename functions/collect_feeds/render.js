'use strict';

// The digest as an email. functions/feed_digest has the same file, because two
// functions cannot share code. A test checks that both are equal.
//
// Nothing from a feed is used as HTML. Titles and summaries are plain text and
// every value is escaped. There are no pictures, so opening the digest tells no
// one that it was read.
const escape = (text) => String(text).replace(/[&<>"'`]/g, (c) => `&#${c.charCodeAt(0)};`);
const time = (ms) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const nice = (day) => new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));

/** items: { feedId, title, link, summary, publishedAt }, names: Map of feedId to name */
function renderDigest({ day, items, names }) {
  const groups = Map.groupBy(items, (item) => names.get(item.feedId) || 'Other');
  const sections = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([name, list]) => {
    const rows = [...list].sort((a, b) => b.publishedAt - a.publishedAt).map(renderItem);
    return `<h2 style="font-size:18px;margin:28px 0 8px">${escape(name)}</h2>\n${rows.join('\n')}`;
  });
  const count = `${items.length} new ${items.length === 1 ? 'item' : 'items'}`;
  return {
    // No text from a feed in here: it becomes a mail header.
    subject: `Feed digest, ${nice(day)}: ${count}`,
    html: `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Feed digest</title></head>
<body style="margin:0 auto;max-width:640px;padding:16px;font:16px/1.5 system-ui,sans-serif;color:#1c1f23;background:#ffffff;overflow-wrap:anywhere">
<h1 style="font-size:22px;margin:0">Feed digest, ${escape(nice(day))}</h1>
<p style="margin:4px 0 0;color:#5b626b">${count}</p>
${sections.join('\n')}
</body>
</html>
`,
  };
}

function renderItem({ title, link: stored, summary, publishedAt }) {
  // The parser keeps web links only. This also covers a row that was edited by hand.
  const link = /^https?:\/\//i.test(stored) && URL.canParse(stored) ? stored : '';
  const name = escape(title || link || 'Without a title');
  const head = link
    ? `<a href="${escape(link)}" target="_blank" rel="noopener noreferrer" style="color:#1a5fb4;font-weight:600">${name}</a>`
    : `<strong>${name}</strong>`;
  const details = [link && new URL(link).hostname, publishedAt ? time(publishedAt) : 'no date'].filter(Boolean).join(', ');
  return `<div style="margin:0 0 16px">${head}<br><span style="font-size:14px;color:#5b626b">${escape(details)}</span>${
    summary ? `<br>${escape(summary)}` : ''}</div>`;
}

module.exports = { renderDigest };
