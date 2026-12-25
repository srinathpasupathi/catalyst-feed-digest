# Feed digest on Catalyst by Zoho

A daily digest of the RSS and Atom feeds you choose, on Catalyst by Zoho: a scheduled job reads the feeds, stores each new item once, and makes one digest a day that you can read on a page or get by email.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

- Email is off until you switch it on. You read the digest at an address that needs a key.
- Feeds are asked with `ETag` and `Last-Modified`, so an unchanged feed is not downloaded again.
- Broken dates, missing IDs, wrong XML and old character sets are handled.
- When the job runs twice, there is still one digest, and no second email is started.

```
Cron, every hour
   v
collect_feeds (functions/)              job function, Node 24
   |  1. claims the run, so two runs cannot overlap
   |  2. reads up to 50 feeds: time limit, size limit, public addresses only
   |  3. stores new items, item_key is unique
   |  4. after DIGEST_HOUR: makes the digest of the day, digest_day is unique
   |  5. SEND_EMAIL=true only: claims the email, then sends it
   v
DigestFeeds, DigestItems, Digests, DigestClaims       Data Store tables
   ^
feed_digest (functions/)                Advanced I/O function, only reads
   ^
   |  x-digest-key
browser or curl
```

## Status

Run live on 25 December 2026 in the Development environment, with email switched off:

- the job read three public feeds, stored their items and made one digest, and it ended with success;
- two jobs that overlapped, and repeat runs later: one digest, no item twice, no claim left behind;
- 10 and 20 runs started at once inside one function, with made-up items: one worked, the others stopped;
- an HTML page gave `not_a_feed`, `http://127.0.0.1/` gave `blocked`, and unchanged feeds were not downloaded again;
- the API with the right key, a wrong key and no key.

[RESULTS.md](RESULTS.md) has the numbers.

**No email was sent, live or locally.** `SEND_EMAIL` stayed `false` on the live project. The code that sends was only run against a fake Catalyst API.

**Also not tested live:** a cron created in the console, a run that is really killed, the page with a key entered (it was used locally with made-up feeds), and the Production environment.

Also tested locally with 58 automated tests on Node.js 24. They run the real functions and the real `@zcatalyst` packages against a small fake of the Catalyst API (`dev/fake-catalyst.js`), and the download code against a local web server. They include crashed runs, lost answers, and private addresses that are given directly, through DNS or through a redirect.

## Quickest way

Give [PROMPT.md](PROMPT.md) to your coding agent.

## Try it without Catalyst

You need Node 22 or later.

```bash
npm run setup
npm test
npm run dev
```

`npm run dev` reads three made-up feeds, makes a digest and serves the page on `http://127.0.0.1:3000`. It prints the key. Data is in memory and no email is sent.

## Set it up yourself

### 1. Tables

Create four tables in Data Store. Tick Is Unique when you create the column: it [cannot be changed later](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/).

`DigestFeeds`, the only table you fill yourself

| Column | Type | Settings |
|---|---|---|
| `feed_url` | VarChar, 255 | **Is Unique**, mandatory |
| `feed_name` | VarChar, 100 | |
| `enabled` | Boolean | |
| `url_hash` | VarChar, 64 | |
| `etag`, `last_modified` | VarChar, 255 | two columns |
| `last_read_ms` | BigInt | |
| `problem` | VarChar, 20 | |
| `failures` | Int | |

`DigestItems`

| Column | Type | Settings |
|---|---|---|
| `item_key` | VarChar, 64 | **Is Unique**, mandatory |
| `feed_id` | VarChar, 20 | |
| `item_title` | VarChar, 255 | |
| `item_link`, `item_summary` | Text | two columns |
| `published_ms` | BigInt | 0 means no usable date |
| `first_seen_ms` | BigInt | |
| `digest_state` | VarChar, 10 | `waiting`, `skipped` or the day of the digest |

`Digests`

| Column | Type | Settings |
|---|---|---|
| `digest_day` | VarChar, 10 | **Is Unique**, mandatory |
| `digest_state` | VarChar, 10 | `building` or `ready` |
| `email_state` | VarChar, 10 | `none`, `sent`, `failed` or `unknown` |
| `item_count` | Int | |
| `created_ms` | BigInt | |

`DigestClaims`

| Column | Type | Settings |
|---|---|---|
| `claim_key` | VarChar, 30 | **Is Unique**, mandatory |
| `claim_owner` | VarChar, 36 | |
| `claimed_ms`, `expires_ms` | BigInt | two columns |

For all four, open [Scopes & Permissions](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/scopes-and-permissions/) and clear every permission for `App User`. A new table can have Select switched on for that role.

### 2. Feeds

Add one row to `DigestFeeds` for each feed: `feed_url`, `feed_name`, and `enabled` set to true. Leave the other columns empty.

### 3. Settings

```bash
cp functions/collect_feeds/catalyst-config.example.json functions/collect_feeds/catalyst-config.json
cp functions/feed_digest/catalyst-config.example.json functions/feed_digest/catalyst-config.json
npm run key
```

Keep the key in a password manager, and put its hash into `functions/feed_digest/catalyst-config.json` as `DIGEST_KEY_HASH`.

In `functions/collect_feeds/catalyst-config.json`:

| Variable | Example | Meaning |
|---|---|---|
| `TIME_ZONE` | `Europe/London` | decides when a day starts |
| `DIGEST_HOUR` | `7` | the first run after this hour makes the digest, 0 to 23 |
| `KEEP_DAYS` | `90` | how long items stay in the table, at least 7 |
| `SEND_EMAIL` | `false` | only `true` sends email |
| `DIGEST_FROM` | | a sender that is verified in Catalyst |
| `DIGEST_TO` | | one or more addresses with commas between them |

### 4. Deploy

The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

```bash
npm install -g zcatalyst-cli
catalyst login
npm run setup
catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
catalyst deploy --only functions:collect_feeds,functions:feed_digest
```

`init` may reformat `catalyst.json`. The content must stay the same.

### 5. Schedule

1. Create a [job pool](https://docs.catalyst.zoho.com/en/job-scheduling/help/implementation/create-jobpool/) of type Function. Its memory [must be higher](https://docs.catalyst.zoho.com/en/job-scheduling/help/jobpool/key-concepts/) than the memory of `collect_feeds`.
2. Create a [pre-defined cron](https://docs.catalyst.zoho.com/en/job-scheduling/help/implementation/submit-job-predefined-cron/) that runs every hour and submits a job for `collect_feeds` to that pool. As a cron expression that is `0 * * * *`. Set retries to 0, because the next run comes soon anyway.

To see something at once, submit a job yourself in the console. If it is before `DIGEST_HOUR`, set that to `0` first and deploy again.

Add your feeds before the first run. A day has one digest, so a feed that you add after it was made appears in the digest of the next day. To make today's digest again, delete its row in `Digests` and run the job once more.

### 6. Read it

Open `https://YOUR_APP_DOMAIN/server/feed_digest/` and enter the key.

### 7. Email, if you want it

[Add and verify a sender](https://docs.catalyst.zoho.com/en/sdk/javascript/v1/cloudscale/mail/send-email/) in the console. Set `DIGEST_FROM`, `DIGEST_TO` and `SEND_EMAIL` to `true` in `catalyst-config.json`, and deploy again. A digest that is ready and less than a day old goes out with the next run.

## API

```bash
URL=https://YOUR_APP_DOMAIN/server/feed_digest
curl -H "x-digest-key: $KEY" $URL/api/digests/latest
```

| Route | Result |
|---|---|
| `GET /api/digests` | the last 30 digests |
| `GET /api/digests/latest` | `day`, `subject`, `html` and `items`. `html` is what the email contains |
| `GET /api/digests/2027-02-01` | the same for one of the last 30 digests |
| `GET /api/feeds` | name, last good read, problem, and how many reads failed in a row |

401 means that the key is wrong. 503 `not_configured` means that `DIGEST_KEY_HASH` is not set. Feed addresses are not in the answers, because some contain a token.

Values of `problem`:

| Value | Meaning |
|---|---|
| `http_404` and other numbers | the answer was not 200 |
| `not_a_feed` | an answer, but not RSS or Atom. Often an HTML page |
| `timeout` | not finished in 20 seconds, with redirects |
| `too_large` | more than 2 MB after unpacking |
| `redirects` | more than 3 redirects |
| `blocked` | a private or local address, or another port than 80, 443, 8080 and 8443 |
| `bad_url` | not http or https, or a user name in the address |
| `dns`, `tls`, `connection`, `encoding` | the download failed there |

## How it behaves

**What counts as the same item.** The feed's own ID. If there is none, the link. If there is no link either, title and summary together. IDs count inside one feed only, so an article in two feeds comes twice.

**Dates.** A date that is missing, unreadable, before 1990 or more than a day in the future is shown as "no date". A date without a time zone is read as UTC. New items go into the digest because they are new in the table, not because of their date. Only an item whose date is more than 14 days old is skipped.

**A new feed** puts its 3 newest items into the digest. The others are stored as `skipped`.

**Size.** At most 200 items are used from a feed in each run, and 100 go into a digest. The rest waits for the next day.

**One digest.** `digest_day` is unique, so a day has one row. If a run stops halfway, the next run finishes that digest.

**One email.** The job inserts the claim `email-2027-02-01` into a unique column before it sends. After a crash or an error the email is not sent again, because nobody can tell if it went out. The digest is still on the page. To send it after all, delete that claim row and set `email_state` back to `none` within a day.

**HTML from feeds** never reaches you as HTML. Titles and summaries become plain text and are escaped, links are http or https only, and there are no pictures. The page shows the digest in a frame that cannot run scripts.

## Things that can catch you out

- **Old SDK versions on Node 20.** `@zcatalyst/*` 1.x needs Node 22 or later. On Node 20, `npm install @zcatalyst/auth` without a version quietly installs 0.0.4. The versions here are pinned; keep them pinned.
- **A forgotten Is Unique.** The job checks `item_key`, `digest_day` and `claim_key` at the start, and stops if one is not unique. It does not check `feed_url`: the same feed twice means its items twice.
- **"Once" ends at the mail service.** The SDK repeats a request when the connection breaks. If that happens while it sends, the same email can arrive twice.
- **A crashed run blocks the next ones for 16 minutes.** A job function can run for [15 minutes](https://docs.catalyst.zoho.com/en/serverless/help/functions/job-functions/) by default, and the claim lasts a little longer than that.
- **A conditional UPDATE is not a lock.** Use an insert into a unique column. All claims here do.
- **`=` in ZCQL ignores upper and lower case, unique columns do not.** Feed IDs can differ only in case, so the table stores a hash of them.
- **A deploy replaces the environment variables** with the ones in `catalyst-config.json`. Change them there, not only in the console.
- **Checking an address before the request is not enough.** The name can point somewhere else a moment later. `fetcher.js` checks the address that the connection really uses, for every redirect too.
- **Always pass the app to the service class,** so calls run with the scope you chose. A test checks it.
- **Create the cron in the console.** [Pre-defined crons](https://docs.catalyst.zoho.com/en/job-scheduling/help/cron/key-concepts/) can be moved to Production when you deploy the project there.
- **Removed feeds keep their items.** Set `enabled` to false instead of deleting the row, or the items are shown under "Other". They are not cleaned up after that.
- **Feeds that need a login do not work.** An address with a token in it does, but then the token is in your table.

## When not to use this

- You want to read full articles, mark them as read or search. Use a feed reader.
- You need news within minutes. This is made for one digest a day.
- You want to send a newsletter to other people. That needs consent and an unsubscribe link, and a product made for it such as [Zoho Campaigns](https://www.zoho.com/campaigns/).
- You follow more than 50 feeds. The job would need to be split up.

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-cron-heartbeat](https://github.com/srinathpasupathi/catalyst-cron-heartbeat): get an alert when a scheduled job did not run
- [catalyst-scheduled-reports](https://github.com/srinathpasupathi/catalyst-scheduled-reports): email a daily or weekly report from a table, once per period
- [catalyst-uptime-monitor](https://github.com/srinathpasupathi/catalyst-uptime-monitor): check sites on a schedule and show a status page
- [catalyst-form-backend](https://github.com/srinathpasupathi/catalyst-form-backend): receive forms from a static site

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

MIT

The job uses [sax](https://www.npmjs.com/package/sax) 1.6.1 to read XML. That package has its own license, BlueOak-1.0.0.
