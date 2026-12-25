'use strict';

// Downloads one feed. It has a time limit, a size limit and refuses addresses
// that are not public.
const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const zlib = require('node:zlib');
const { pipeline } = require('node:stream/promises');
const { isPublicAddress } = require('./addresses');

const DEFAULTS = {
  timeoutMs: 20_000, // for everything, with redirects and the body
  maxBytes: 2 * 1024 * 1024, // after unpacking, so a small zip bomb is stopped too
  maxRedirects: 3,
  ports: ['', '80', '443', '8080', '8443'],
  isAllowedAddress: isPublicAddress,
  resolve: dns.lookup,
};
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const UNPACK = {
  gzip: zlib.createGunzip, 'x-gzip': zlib.createGunzip, deflate: zlib.createInflate, br: zlib.createBrotliDecompress,
};

class FeedError extends Error {
  constructor(problem) {
    super(problem);
    this.problem = problem;
  }
}

/**
 * Returns { unchanged: true }, { text, url, etag, lastModified } or { problem }.
 * It never throws. `etag` and `lastModified` are from the last good answer.
 */
async function fetchFeed(address, { etag, lastModified } = {}, options = {}) {
  const settings = { ...DEFAULTS, ...options };
  const signal = AbortSignal.timeout(settings.timeoutMs);
  const conditions = {
    ...(etag && { 'if-none-match': etag }),
    ...(lastModified && { 'if-modified-since': lastModified }),
  };
  try {
    return await follow(address, conditions, settings, signal);
  } catch (error) {
    return { problem: signal.aborted ? 'timeout' : problemOf(error) };
  }
}

async function follow(address, conditions, settings, signal) {
  let url = address;
  for (let hop = 0; hop <= settings.maxRedirects; hop++) {
    const target = parseTarget(url, settings);
    const { status, headers, body } = await request(target, conditions, settings, signal);
    if (REDIRECTS.has(status) && headers.location) {
      // The next address goes through the same rules as the first one.
      if (!URL.canParse(headers.location, target)) throw new FeedError('bad_url');
      url = new URL(headers.location, target).href;
      continue;
    }
    if (status === 304 && Object.keys(conditions).length) return { unchanged: true };
    if (status !== 200) throw new FeedError(`http_${status}`);
    return {
      text: decode(body, headers['content-type']),
      url: target.href,
      etag: storable(headers.etag),
      lastModified: storable(headers['last-modified']),
    };
  }
  throw new FeedError('redirects');
}

function parseTarget(address, settings) {
  if (!URL.canParse(address)) throw new FeedError('bad_url');
  const url = new URL(address);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new FeedError('bad_url');
  if (!settings.ports.includes(url.port)) throw new FeedError('blocked');
  // Node does not call lookup() when the host is already an IP address.
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && !settings.isAllowedAddress(host)) throw new FeedError('blocked');
  return url;
}

function request(url, conditions, settings, signal) {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    const req = client.request(url, {
      method: 'GET',
      agent: false,
      signal,
      lookup: safeLookup(settings),
      headers: {
        'user-agent': 'catalyst-feed-digest',
        accept: 'application/atom+xml, application/rss+xml, application/xml;q=0.9, */*;q=0.5',
        'accept-encoding': 'gzip',
        ...conditions,
      },
    });
    req.on('response', (res) => {
      const answer = { status: res.statusCode, headers: res.headers };
      if (res.statusCode === 200) {
        readBody(res, settings, signal).then((body) => resolve({ ...answer, body }), reject);
        return;
      }
      res.on('error', () => {});
      res.destroy(); // the body of an error page could be endless
      resolve(answer);
    });
    req.on('error', reject);
    req.end();
  });
}

async function readBody(res, { maxBytes }, signal) {
  const encoding = (res.headers['content-encoding'] || 'identity').trim().toLowerCase();
  if (encoding !== 'identity' && !Object.hasOwn(UNPACK, encoding)) {
    res.destroy();
    throw new FeedError('encoding');
  }
  const chunks = [];
  let size = 0;
  // pipeline() closes the connection when the limit stops it.
  await pipeline(res, ...(encoding === 'identity' ? [] : [UNPACK[encoding]()]), async (source) => {
    for await (const chunk of source) {
      size += chunk.length;
      if (size > maxBytes) throw new FeedError('too_large');
      chunks.push(chunk);
    }
  }, { signal });
  return Buffer.concat(chunks);
}

// The check happens on the addresses that the socket then connects to. Checking
// before the request would let a second DNS answer point somewhere else.
function safeLookup(settings) {
  return (hostname, options, callback) => {
    settings.resolve(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error);
      if (!addresses.length || !addresses.every((a) => settings.isAllowedAddress(a.address))) {
        return callback(new FeedError('blocked'));
      }
      if (options.all) return callback(null, addresses);
      callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

// Old feeds are often not UTF-8. The header counts first, then the XML declaration.
function decode(body, contentType = '') {
  const fromHeader = /charset\s*=\s*"?([\w.:-]+)/i.exec(contentType);
  const fromXml = /^[^>]*?encoding\s*=\s*["']([\w.:-]+)/i.exec(body.subarray(0, 200).toString('latin1'));
  const bom = body[0] === 0xfe && body[1] === 0xff ? 'utf-16be' : body[0] === 0xff && body[1] === 0xfe ? 'utf-16le' : undefined;
  for (const label of [bom, fromHeader?.[1], fromXml?.[1]]) {
    if (!label) continue;
    try {
      return new TextDecoder(label).decode(body);
    } catch {
      // Not a name we know, so try the next one.
    }
  }
  return new TextDecoder().decode(body);
}

// These go back to the server as headers and fit into a Var Char column. Without
// them the next run downloads the feed again, which is slower and still right.
const storable = (value) => (typeof value === 'string' && /^[\x20-\x7e]{1,255}$/.test(value) ? value : '');

function problemOf(error) {
  if (error.problem) return error.problem;
  const code = String(error.code || '');
  if (code === 'ENOTFOUND' || code.startsWith('EAI_')) return 'dns';
  if (code.startsWith('Z_') || code.startsWith('ERR__ERROR_FORMAT') || code.startsWith('ERR_BROTLI')) return 'encoding';
  if (/CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO|EPROTO/.test(code)) return 'tls';
  return 'connection';
}

module.exports = { fetchFeed, FeedError };
