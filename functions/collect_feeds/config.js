'use strict';

function wholeNumber(env, name, fallback, min, max) {
  const text = (env[name] || '').trim();
  if (!text) return fallback;
  const value = Number(text);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

function readConfig(env) {
  const timeZone = (env.TIME_ZONE || 'UTC').trim();
  try {
    new Intl.DateTimeFormat('en', { timeZone });
  } catch {
    throw new Error('TIME_ZONE must be a name such as Europe/London');
  }
  // Only the word "true" switches email on. A typing mistake must not send mail.
  const sendEmail = (env.SEND_EMAIL || 'false').trim();
  if (sendEmail !== 'true' && sendEmail !== 'false') throw new Error('SEND_EMAIL must be true or false');
  const from = (env.DIGEST_FROM || '').trim();
  const to = (env.DIGEST_TO || '').split(',').map((part) => part.trim()).filter(Boolean);
  if (sendEmail === 'true' && (!from || !to.length)) throw new Error('SEND_EMAIL is true, so DIGEST_FROM and DIGEST_TO are needed');
  return {
    timeZone,
    digestHour: wholeNumber(env, 'DIGEST_HOUR', 7, 0, 23),
    keepDays: wholeNumber(env, 'KEEP_DAYS', 90, 7, 3650),
    sendEmail: sendEmail === 'true',
    from,
    to,
  };
}

module.exports = { readConfig };
