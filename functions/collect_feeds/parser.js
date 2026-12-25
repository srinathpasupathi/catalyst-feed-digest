'use strict';

// Reads RSS 0.9x, 1.0, 2.0 and Atom. Many real feeds are not valid XML, so the
// parser runs in its loose mode. It does not read custom entities from a DTD.
const sax = require('sax');
const { FeedError } = require('./fetcher');
const { MAX_HTML, clean, toText } = require('./text');

const ATOM = ['http://www.w3.org/2005/Atom', 'http://purl.org/atom/ns#'];
const DC = ['http://purl.org/dc/elements/1.1/', 'dc'];
const CONTENT = ['http://purl.org/rss/1.0/modules/content/', 'content'];
const MAX_ITEMS = 1000;
const DAY = 86_400_000;

/** Returns the items in the order of the feed. Throws a FeedError when this is not a feed. */
function parseFeed(text, { baseUrl, now }) {
  const parser = sax.parser(false, { lowercase: true, xmlns: true });
  const items = [];
  let kind; // the name of the first element
  let depth = 0;
  let item; // { depth, fields }
  let field; // { depth, name, attributes, text }

  parser.onopentag = (tag) => {
    depth++;
    kind ??= tag.local;
    if (field) {
      field.text += ' '; // <p>one</p><p>two</p> are two words
    } else if (item) {
      field = { depth, name: nameOf(tag, kind), text: '', attributes: tag.attributes };
    } else if (['item', 'entry'].includes(nameOf(tag, kind)) && items.length < MAX_ITEMS) {
      item = { depth, fields: {} };
    }
  };
  const addText = (more) => {
    if (field && field.text.length < MAX_HTML) field.text += more.slice(0, MAX_HTML);
  };
  parser.ontext = addText;
  parser.oncdata = addText;
  parser.onclosetag = () => {
    if (field && depth === field.depth) {
      if (field.name) (item.fields[field.name] ??= []).push(field);
      field = undefined;
    } else if (item && depth === item.depth) {
      items.push(toItem(item.fields, kind, baseUrl, now));
      item = undefined;
    }
    depth--;
  };
  parser.onerror = () => { parser.error = null; }; // go on after a mistake in the XML

  parser.write(text).close();
  if (!['rss', 'rdf', 'feed'].includes(kind)) throw new FeedError('not_a_feed');
  return items;
}

// "atom:link" inside an RSS item is not the link of the item, so prefixes matter.
function nameOf(tag, kind) {
  if (!tag.prefix || (kind === 'feed' && ATOM.includes(tag.uri))) return tag.local;
  if (DC.includes(tag.uri) && tag.local === 'date') return 'dc:date';
  if (CONTENT.includes(tag.uri) && tag.local === 'encoded') return 'content:encoded';
  return '';
}

function toItem(fields, kind, baseUrl, now) {
  const first = (...names) => names.flatMap((name) => fields[name] || []).find((f) => f.text.trim());
  const attribute = (f, name) => f.attributes[name]?.value ?? '';
  // Atom says when a text is HTML. RSS does not say it, and there it mostly is.
  const plain = (f) => {
    if (!f) return '';
    const isHtml = kind !== 'feed' || /^(text\/)?html$/i.test(attribute(f, 'type'));
    return isHtml ? toText(f.text) : clean(f.text);
  };

  const guid = first('guid', 'id');
  const links = fields.link || [];
  const atomLink = links.find((l) => attribute(l, 'href') && ['', 'alternate'].includes(attribute(l, 'rel')));
  const link = (atomLink && attribute(atomLink, 'href'))
    || first('link')?.text
    || (guid?.name === 'guid' && attribute(guid, 'ispermalink') !== 'false' && /^https?:/i.test(guid.text.trim()) ? guid.text : '');

  return {
    id: guid ? guid.text.trim() : '',
    title: plain(first('title')),
    link: safeLink(link, baseUrl),
    summary: plain(first('description', 'summary', 'content:encoded', 'content')),
    publishedAt: parseDate(first('pubdate', 'published', 'dc:date', 'updated', 'issued')?.text, now),
  };
}

// Only web links get into the digest: no "javascript:", no hidden login names.
function safeLink(link, baseUrl) {
  const text = (link || '').trim();
  if (!text || !URL.canParse(text, baseUrl)) return '';
  const url = new URL(text, baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href.length > 2000) return '';
  return url.href;
}

/** Milliseconds, or 0 when the date is missing, broken, or not believable. */
function parseDate(value, now) {
  let text = (value || '').trim();
  if (text.length < 8 || text.length > 60) return 0;
  // Without a time zone Node would use the zone of the machine.
  if (/^\d{4}-\d\d-\d\dT[\d:.]+$/.test(text)) text += 'Z';
  else if (/\s\d{1,2}:\d\d(:\d\d)?$/.test(text)) text += ' UTC';
  const ms = Date.parse(text);
  return ms > Date.UTC(1990, 0, 1) && ms < now + DAY ? ms : 0;
}

module.exports = { parseFeed, parseDate };
