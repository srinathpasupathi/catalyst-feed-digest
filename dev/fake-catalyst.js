'use strict';
// A small in-memory stand-in for the Data Store and Mail calls of the two store.js
// files. It lets the real @zcatalyst packages run in tests and in `npm run dev`.
// It copies these behaviours: unique columns, "=" that ignores case, LIMIT of at
// most 300, numbers that come back as text, and insertRows that saves all rows or
// none. It has no UPDATE with a condition, because nothing here may rely on one.
// It is not proof of how the real service behaves.
const http = require('node:http');

function createFakeCatalyst({ tables }) {
  const fake = {
    rows: {},
    log: [],
    emails: [],
    // Tests can set this to break things: return 'drop' to do the work and lose
    // the answer, or { status, code } to refuse. May be async.
    intercept: async () => undefined,
  };
  let nextId = 9007199254740993n; // too large for a JavaScript number, on purpose
  for (const name of Object.keys(tables)) fake.rows[name] = [];

  const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
  const stored = (value) => (value === null || value === undefined || value === '' ? null : String(value));

  function check(table, row, others) {
    for (const [column, value] of Object.entries(row)) {
      if (column === 'ROWID') continue;
      const spec = tables[table][column];
      if (!spec) throw fail(400, 'INVALID_COLUMN', `No column ${column} in ${table}`);
      if (value === null) continue;
      if (spec.max && String(value).length > spec.max) throw fail(400, 'INVALID_INPUT', `${column} is too long`);
      if (spec.int && !/^\d+$/.test(String(value))) throw fail(400, 'INVALID_INPUT', `${column} is not a number`);
      if (spec.unique && others.some((r) => r[column] === String(value))) {
        throw fail(409, 'DUPLICATE_VALUE', 'The value you have entered already exists. Please provide a different value.');
      }
    }
  }

  fake.add = (table, rows) => {
    const saved = [];
    for (const row of rows) {
      check(table, row, [...fake.rows[table], ...saved]);
      const empty = Object.fromEntries(Object.keys(tables[table]).map((c) => [c, null]));
      saved.push({ ...empty, ...Object.fromEntries(Object.entries(row).map(([k, v]) => [k, stored(v)])), ROWID: String(nextId++) });
    }
    fake.rows[table].push(...saved);
    return saved;
  };

  function matching(table, where) {
    const tests = (where ? where.split(' AND ') : []).map((part) => {
      const [, column, operator, text] = /^(\w+) (=|<|>|IN) ('[^']*'|\d+|true|\([^)]*\))$/.exec(part) || [];
      if (!column || !(column === 'ROWID' || column in tables[table])) throw fail(400, 'ZCQL_ERROR', `The fake cannot run: ${part}`);
      const wanted = text.replace(/[()']/g, '').split(',').map((v) => v.toLowerCase());
      return (row) => {
        if (row[column] === null) return false; // as SQL does with NULL
        if (operator === '=' || operator === 'IN') return wanted.includes(row[column].toLowerCase());
        return operator === '<' ? BigInt(row[column]) < BigInt(wanted[0]) : BigInt(row[column]) > BigInt(wanted[0]);
      };
    });
    return fake.rows[table].filter((row) => tests.every((ok) => ok(row)));
  }

  async function query(sql) {
    const gone = /^DELETE FROM (\w+) WHERE (.+)$/.exec(sql);
    if (gone) {
      const found = matching(gone[1], gone[2]);
      fake.rows[gone[1]] = fake.rows[gone[1]].filter((row) => !found.includes(row));
      return [{ [gone[1]]: { DELETED_ROWS_COUNT: found.length } }];
    }
    const m = /^SELECT ([\w, ]+|\*) FROM (\w+)(?: WHERE (.+?))?(?: ORDER BY (\w+) (ASC|DESC))? LIMIT (\d+)$/.exec(sql);
    if (!m || !fake.rows[m[2]]) throw fail(400, 'ZCQL_ERROR', `The fake cannot run: ${sql}`);
    const [, columns, table, where, order, way, limit] = m;
    if (Number(limit) < 1 || Number(limit) > 300) throw fail(400, 'ZCQL_ERROR', 'LIMIT must be from 1 to 300');
    const rows = matching(table, where).reverse(); // no order that code could rely on by accident
    const value = (r) => (order === 'ROWID' || tables[table][order].int ? BigInt(r[order] ?? 0) : r[order]);
    if (order) rows.sort((a, b) => (value(a) < value(b) ? -1 : value(a) > value(b) ? 1 : 0) * (way === 'ASC' ? 1 : -1));
    const wanted = columns === '*' ? ['ROWID', ...Object.keys(tables[table])] : columns.split(', ');
    return rows.slice(0, Number(limit)).map((row) => ({
      [table]: Object.fromEntries(wanted.map((c) => {
        if (!(c in row)) throw fail(400, 'ZCQL_ERROR', `No column ${c} in ${table}`);
        return [c, tables[table][c]?.bool ? row[c] === 'true' : row[c]];
      })),
    }));
  }

  function run(method, path, url, raw, auth) {
    // Table permissions are switched off for app users, as the README asks.
    if (auth !== 'Zoho-oauthtoken admin') throw fail(401, 'NO_ACCESS', 'No permission');
    if (path === '/query') return query(JSON.parse(raw).query);
    if (path === '/email/send') {
      const fields = {};
      for (const [, name, value] of raw.matchAll(/name="(\w+)"\r\n[^\r]*\r\n\r\n([\s\S]*?)\r\n--/g)) fields[name] = value;
      fake.emails.push(fields);
      return { ...fields, to_email: fields.to_email.split(',') };
    }
    const [, table, what] = /^\/table\/(\w+)\/(\w+)$/.exec(path) || [];
    if (!fake.rows[table]) throw fail(404, 'INVALID_ID', 'No such table');
    if (what === 'column') return Object.entries(tables[table]).map(([column_name, s]) => ({ column_name, is_unique: Boolean(s.unique) }));
    if (method === 'POST') return fake.add(table, JSON.parse(raw)).map((row) => ({ ...row }));
    if (method === 'PATCH') {
      return JSON.parse(raw).map((change) => {
        const row = fake.rows[table].find((r) => r.ROWID === String(change.ROWID));
        if (!row) throw fail(404, 'INVALID_ID', 'No such row');
        check(table, change, fake.rows[table].filter((r) => r !== row));
        for (const [column, value] of Object.entries(change)) row[column] = stored(value);
        return { ...row };
      });
    }
    if (method === 'DELETE') {
      const ids = url.searchParams.get('ids').split(',');
      if (!fake.rows[table].some((r) => ids.includes(r.ROWID))) throw fail(404, 'INVALID_ID', 'No such rows');
      fake.rows[table] = fake.rows[table].filter((r) => !ids.includes(r.ROWID));
      return ids;
    }
    throw fail(400, 'BAD_REQUEST', `The fake does not know ${method} ${path}`);
  }

  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req.setEncoding('utf8')) raw += chunk;
    const url = new URL(req.url, 'http://local');
    const path = url.pathname.replace(/^\/baas\/v1\/project\/\w+/, '');
    const call = { method: req.method, path, raw };
    fake.log.push(call);
    let status = 200;
    let answer;
    const verdict = await fake.intercept(call);
    try {
      if (verdict?.status) throw fail(verdict.status, verdict.code, 'Injected failure');
      answer = { status: 'success', data: await run(req.method, path, url, raw, req.headers.authorization) };
    } catch (err) {
      status = err.status || 500;
      answer = { status: 'failure', data: { error_code: err.code, message: err.message } };
    }
    if (verdict === 'drop') return req.socket.destroy();
    res.writeHead(status, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(answer));
  });

  fake.start = async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    // The SDK reads its API address from this variable.
    process.env.X_ZOHO_CATALYST_CONSOLE_URL = `http://127.0.0.1:${server.address().port}`;
  };
  fake.stop = () => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(resolve);
  });
  return fake;
}

// The headers that Catalyst adds to a request, and to the context of a job.
const CATALYST_HEADERS = {
  'x-zc-projectid': '1',
  'x-zc-project-key': '1',
  'x-zc-environment': 'Development',
  'x-zc-project-domain': 'example.test',
  'x-zc-admin-cred-type': 'token',
  'x-zc-admin-cred-token': 'admin',
  'x-zc-user-type': 'admin',
};

module.exports = { createFakeCatalyst, CATALYST_HEADERS };
