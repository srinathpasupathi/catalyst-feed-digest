# Prompt

Paste this into your coding agent, in an empty folder.

```text
Set up this feed digest in my Catalyst by Zoho project:
https://github.com/srinathpasupathi/catalyst-feed-digest

1. Clone the repo. Read AGENTS.md and README.md before you change anything.
2. Check that Node is version 22 or later, then run "npm run setup" and "npm test". Stop if a test fails.
3. Check that the Catalyst CLI is installed and that I am logged in. If not, tell me what to run. Do not ask me for passwords.
4. Show me my Catalyst projects and ask which one to use. Do not pick one yourself.
5. Walk me through README step 1 in the console: four tables with every column, Is Unique on feed_url, item_key, digest_day and claim_key, and no table permissions for App User. Create these for me only if you have a tool for it, and show me the list first.
6. Ask me for the feeds, and help me add them to DigestFeeds with enabled set to true.
7. Ask me for the time zone and the hour of the digest. Copy both catalyst-config.example.json files to catalyst-config.json and fill them in. Leave SEND_EMAIL on false.
8. Ask me to run "npm run key" myself, to keep the key in my password manager and to give you only the hash.
9. Run "catalyst init" for the project I chose. Keep the catalyst.json from the repo.
10. Show me what you are about to deploy and wait for my yes. Then run "catalyst deploy --only functions:collect_feeds,functions:feed_digest".
11. Guide me through the job pool and the hourly cron in the console, as in README step 5. Then let me submit one job by hand and look at the page together with me.
12. Ask me if I want the digest by email. Only if I say yes, do README step 7 with me.

Keep the unique columns, the order of claim and email, the address checks and the pinned @zcatalyst versions as they are.

Changes I want: (none)
```
