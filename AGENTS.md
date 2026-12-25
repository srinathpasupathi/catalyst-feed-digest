# For coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

Daily digest of RSS and Atom feeds on Catalyst by Zoho. One job function, one read-only Advanced I/O function, four Data Store tables.

## Layout

- `functions/collect_feeds/collector.js`: the run. Feeds, digest, email, in this order
- `functions/collect_feeds/fetcher.js`, `addresses.js`: download with time, size and address limits
- `functions/collect_feeds/parser.js`, `text.js`: feed to plain items, HTML to plain text
- `functions/collect_feeds/store.js`: the only file with Catalyst SDK calls in the job
- `functions/feed_digest/handler.js`: key check, routes, page. `store.js` there only reads
- `functions/*/render.js`: the digest as HTML. Both files must be equal, a test checks it
- `dev/`: fake Catalyst API, local server, key maker. Never deployed

## Commands

- `npm run setup`: install both functions
- `npm test`: 58 tests
- `npm run dev`: local page with made-up feeds on `http://127.0.0.1:3000`
- `npm run key`: a new key and its hash
- `catalyst deploy --only functions:collect_feeds,functions:feed_digest`: ask the user first

## Catalyst facts this code relies on

- Use `@zcatalyst/auth` 1.0.1, `@zcatalyst/datastore` 1.0.0 and `@zcatalyst/mail` 1.0.0, exact versions, Node 22 or later, stack `node24`. On Node 20 an unpinned install silently gives 0.0.x.
- Do not add `zcatalyst-sdk-node` or Web SDK v4. They have been [deprecated since 1 October 2026](https://docs.catalyst.zoho.com/en/announcements/2026/js-sdk-launch/).
- Pass `scope` to every `zcAuth.init`. In a job, pass `context`. Always pass the app to the service class, so calls run with the scope you chose.
- `executeZCQLQuery` is a method of `Datastore` and returns rows wrapped as `{ TableName: { ... } }`. Numbers come back as text.
- Failed calls reject with a plain object `{ statusCode, code, message }`, not an `Error`. Log these fields only. An SDK error can hold request headers.
- The SDK repeats a request after a connection error, so an insert can report a duplicate of itself. Compare `claim_owner`.
- A conditional UPDATE is not a lock. Use an insert into a unique column.
- ZCQL has no bind parameters here. Only values that pass `word()` or `int()` in `store.js` may go into a query. Never put feed text or addresses there.
- `LIMIT` gives at most 300 rows by default.

## Do not change

- `item_key`, `digest_day` and `claim_key` must stay unique.
- The email claim comes before the email. Do not add an automatic retry.
- `SEND_EMAIL` stays `false` unless the user asks for email. Never send a test email without asking.
- ETag and Last-Modified are saved after the items, never before.
- Do not use HTML from a feed. Everything goes through `text.js` and is escaped in `render.js`.
- Do not loosen `addresses.js`, and keep the check inside `lookup`.
- RESULTS.md says what ran on a live project and what did not. No email was ever sent. Do not claim more than that.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).
