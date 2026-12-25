'use strict';

// Turns the HTML of a feed into plain text. The result is still not safe HTML:
// render.js escapes everything it writes.
const { ENTITIES } = require('sax');

const MAX_HTML = 10_000;

function toText(html) {
  return clean(html.slice(0, MAX_HTML)
    .replace(/<(script|style)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/<\/?(?:a|abbr|b|code|em|i|mark|small|span|strong|sub|sup|u)\b[^>]*>/gi, '') // inside a word or sentence
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    .replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|\w{2,10});/gi, decodeEntity));
}

function decodeEntity(whole, name) {
  if (name[0] !== '#') {
    const value = Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : undefined;
    return typeof value === 'number' ? String.fromCodePoint(value) : value ?? whole;
  }
  const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
}

// Control characters, and characters that change the direction of the text
// around them, could make a title look like something else.
const clean = (text) => text.toWellFormed()
  .replace(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]+/gu, ' ')
  .replace(/\s+/g, ' ')
  .trim();

/** Cuts to `max` characters without breaking an emoji in two. */
function cut(text, max) {
  if (text.length <= max) return text;
  let short = text.slice(0, max - 1);
  if (!short.isWellFormed()) short = short.slice(0, -1);
  return `${short.trimEnd()}…`;
}

module.exports = { MAX_HTML, clean, toText, cut };
