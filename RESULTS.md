# Test results

What happened when this app ran on a live Catalyst project, with a few public feeds and made-up items.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**No email was sent in any test.** `SEND_EMAIL` was `false` on the live project the whole time. The code that sends was only run against a fake Catalyst API, so treat it as not tested live.

## Setup

| | |
|---|---|
| Test date | 25 December 2026 |
| Catalyst environment | Development, shared with other tests |
| Data centre | India (`.in`) |
| Functions | Job and Advanced I/O, stack `node24` |
| Job pool | Type Function, 1024 MB. The job ran with 256 MB |
| Settings | As in the example file, but `DIGEST_HOUR` was `0` so that a digest was made at once |

These are observations from one morning, not guarantees.

## The job

Submitted by hand, without a cron. All five jobs ended with the status `SUCCESS`.

| Job | Log line |
|---|---|
| 1, no feeds in the table yet | `"feeds":0, "newItems":0, "digests":[{"day":"2026-12-25","items":0}], "errors":[]` |
| 2a, with feeds. The empty digest was deleted before | `"feeds":5,"unchanged":0,"unreadable":2,"newItems":9,"digests":[{"day":"2026-12-25","items":9}],"emails":0,"errors":[]` |
| 2b, started 1.2 seconds after 2a, while 2a was still running | `"skipped":true,"errors":[]` |
| 3, half a minute later | `"feeds":5,"unchanged":2,"unreadable":2,"newItems":0,"digests":[],"emails":0,"errors":[]` |
| 4, three minutes later | No log line was read. The tables were checked instead |

After job 4 there was one digest with 9 items, 214 items in the table, each once, and no claim left behind. The jobs with feeds took 2.5 to 2.9 seconds.

### Feeds

| Feed | Result |
|---|---|
| Node.js releases on GitHub (Atom) | 10 items, the 3 newest in the digest. Second time: 304 |
| xkcd (Atom) | 4 items, the 3 newest in the digest. Second time: 304 |
| Node.js blog (RSS) | 200 items stored, the most for one run, and 3 in the digest. The feed sent no usable `ETag` or `Last-Modified`, so it was read again each time. Nothing was stored twice |
| `https://example.com/`, an HTML page | `not_a_feed`, and the counter went to 3 |
| `http://127.0.0.1/` | `blocked`, and the counter went to 3 |
| A feed with `enabled` set to false | Not read |

`127.0.0.1` was the only address that is not public that was tried live. The others were tested locally: private, link-local, shared and reserved ranges, IPv6 forms that carry an IPv4 address, `localhost`, other spellings such as `http://2130706433/`, names that resolve to such an address, and redirects to one. All were refused.

## Runs at the same moment

A temporary function ran the same job code several times at once with `Promise.all`, on the real tables and with made-up items. That function is not part of this repo.

| Test | Rounds | Result |
|---|---|---|
| 10 runs at once, 60 items | 2 | 1 worked, 9 stopped. 60 items, one digest for the day |
| 20 runs at once, 60 items | 1 | 1 worked, 19 stopped. 60 items, one digest for the day |
| The same feed again, an hour later on its clock | 3 | Nothing new, no second digest |
| 10 runs at once, with an expired claim of a crashed run in the table | 2 | 1 worked, 9 stopped |
| 5 runs at once with the run claim switched off on purpose | 2 | 60 items, each once, and one digest. The unique columns `item_key` and `digest_day` held on their own |

No claim was left behind after any of them.

## Data Store

| What the code relies on | Result |
|---|---|
| `WHERE enabled = true` | Only the feeds that are switched on |
| `IN (...)` with 25 values | Found the items that were there already |
| Insert, update and delete in batches of up to 100 rows | 130 items stored, 100 put into one digest, 125 old ones deleted |
| Clearing a column with `null` | `problem`, `etag` and `last_modified` were empty afterwards |
| Comparing and sorting BigInt columns | Old items were found by time, and the digest was sorted from new to old |
| More than 100 waiting items | 150 items: 100 in the first digest, 50 in the next |
| Quotes, `&` and an emoji in a title | Stored and read back unchanged |

All permissions of `App User` were cleared on the four tables, with an API call and not in the console. The job and the page function still worked, because they use admin scope.

## API and page

| Request | Result |
|---|---|
| `/api/digests`, `/api/feeds` without a key | 401 |
| `/api/digests/latest` with a wrong key | 401 |
| The same routes with the right key | 200 |
| A day without a digest, or a day with quotes and `OR` in it | 404 |
| `POST` | 405 |
| The page itself | 200. It has no data in it and asks for the key |

- The page opened with and without the slash at the end of the address. Both times it reached the API: a wrong key gave "Wrong or missing key".
- With the key entered, the page was used locally with made-up feeds. It was looked at in 1200 and 375 pixels width, light and dark. The digest itself is always black on white, like an email.

## Not tested

- Sending email
- A cron created in the console
- A run that is really killed
- The page with a key entered, on a live project
- The Production environment and other data centres
