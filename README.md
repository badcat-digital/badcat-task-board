# BadCat Daily Task Board

A live board of the team's ClickUp tasks. It runs in two places from the same
page source:

- **In Claude** as an artifact (the Dashboard type), reading ClickUp through
  Claude's ClickUp connector: https://claude.ai/artifact/1xSdmNTYa2sZZyeDazCGXh
- **On Cloudflare** as a standalone site for the office touchscreen and direct
  links, reading ClickUp through a small Worker. See
  [Live link on Cloudflare](#live-link-on-cloudflare).

- **Owner:** Gabriel Gilmore (AI integrations). Point of contact: Mike Lee.

This repo is the reference copy of the board's source, and the home for the
ClickUp integrations that feed it (see [integrations/](integrations/)).

## What the board shows

| Section | What it is |
|---|---|
| **Key Watch Items** | Urgent priority, Due today and Overdue (up to 14 days late). A tile turns red (yellow for Due today) when its count isn't zero. Tap a tile to list its tasks. |
| **Team Tasks** | Due later this week, Waiting on client, Stale (over 14 days overdue) and Completed in the last 7 days. |
| **Assigned Tasks** | One widget per person with their task count. Tap to open a table you can sort, filter and group by any column. |
| **2026 Opened vs Closed** | Tasks created and closed each month, with dashed straight-line trends. Tap a bar to list its tasks. |

Task numbers come from ClickUp's Custom Task IDs (`TSK-####`). Tasks tagged
`via granola` show as `MTG-####` and tasks tagged `via email` as `EML-####`.
The number is the same, so MTG-2045 is TSK-2045 in ClickUp.

## Repo layout

```
board/
  index.html          The board's page: styles, layout and all scripts
  datasets/*.json     The ClickUp queries the page runs (one per dataset)
  dash/meta.json      Board title
  dash/params.json    Default values for the query parameters
site/
  shell.html          Page wrapper for the Cloudflare version
  dash-shim.js        Stand-in for Claude's dashboard runtime
  theme.css           Colors, fonts and spacing the board's styles expect
worker/index.js       Cloudflare Worker: /api/data from ClickUp, cache, sign-in check
public/               Built site that Cloudflare serves (made by scripts/build.py)
scripts/build.py      Builds public/ from board/index.html and site/
test/                 Runs the Worker in a browser against made-up data
wrangler.toml         Cloudflare settings (no secrets)
integrations/         Granola → ClickUp and email → ClickUp (planned)
```

### Datasets

| Dataset | ClickUp tool | What it fetches |
|---|---|---|
| `tasks` | `clickup_filter_tasks` | Open tasks due on or before Sunday (`{{week_end}}`), overdue included |
| `closed` | `clickup_filter_tasks` | Tasks closed since a week ago (`{{week_ago}}`) |
| `opened_2026` | `clickup_search` | Tasks created in 2026; the page repeats the search for each month |
| `closed_2026` | `clickup_filter_tasks` | Tasks closed since January 1, 2026 |

The page sets `week_end` and `week_ago` itself when it loads and every 15
minutes, so the values in `dash/params.json` are only fallbacks.

## How changes are made

The live artifact is the source of truth. Changes are made with Claude, which
edits the artifact and publishes a new version. After a change, update this
repo so it matches:

1. Ask Claude to export the board's current `index.html` and dataset queries
   into this repo.
2. Review the diff, then commit with a short note on what changed and why.

Editing `board/index.html` here does not change the live board on its own;
Claude has to publish it to the artifact.

To update the Cloudflare site after a board change, also run
`python3 scripts/build.py` and commit `public/`. Pushing to `main` redeploys.

## Live link on Cloudflare

The Cloudflare version uses `board/index.html` exactly as exported, inside
`site/shell.html`. `site/dash-shim.js` gives it the same `dash` functions Claude
provides, so nothing in the board itself had to change.

```
browser ──> Cloudflare Access (BadCat sign-in) ──> Worker
                                                   ├─ /            the board page (public/)
                                                   └─ /api/data    ClickUp data, cached
cron every 15 min ──> Worker refreshes the cache from the ClickUp API
```

- **Data:** `/api/data` makes two sweeps of ClickUp's API: open tasks due by
  Sunday, and every task updated since January 1. It builds the same four
  datasets the artifact loads, about 25 to 30 API calls in all. The result is
  saved in a shared KV store (`badcat-task-board-cache`). The cron refreshes it
  every 15 minutes and page loads only read it, so they never wait on ClickUp.
  Only the very first load, with nothing saved yet, waits for ClickUp.
- **Privacy:** `/api/data` answers only requests that carry a valid Cloudflare
  Access sign-in token for this app. Until Access is set up it refuses every
  request, so client data is never on an open URL. The page itself holds no data.
- **Refresh:** the page reloads data every 15 minutes, when the screen wakes up,
  and when someone taps Refresh. Refresh reads straight from ClickUp, at most
  once a minute; if ClickUp is slow or down it shows the saved copy and says so.

### One-time setup (in the Cloudflare dashboard, signed in as marketing@)

1. **ClickUp token.** In ClickUp, open Settings → Apps and generate an API
   token. A shared or service account is better than a personal one, because
   the board shows whatever that account can see. Keep the token out of chats,
   docs and this repo.
2. **Create the Worker from GitHub.** Go to Workers & Pages → Create →
   Import a repository → `mike-badcat/badcat-task-board`, branch `main`.
   Leave the build command empty. The deploy command is `npx wrangler deploy`,
   which reads `wrangler.toml`.
3. **Add the token as a secret.** Open the Worker → Settings → Variables and
   Secrets → Add → type *Secret*, name `CLICKUP_TOKEN`, then paste the token.
4. **Turn on sign-in.** Go to Zero Trust → Access → Applications → Add →
   Self-hosted. Use the Worker's URL (and the custom domain, if you add one).
   Add a policy: *Allow*, rule *Emails ending in* `@badcatdigital.com`, login
   method *One-time PIN*. Also turn on Access for the workers.dev and preview
   URLs (Worker → Settings → Domains & Routes).
   - For the office touchscreen, set the session duration long, for example
     1 month.
5. **Tell the Worker about Access.** Copy the application's *AUD tag* and the
   team domain (`<team>.cloudflareaccess.com`) into `ACCESS_AUD` and
   `ACCESS_TEAM_DOMAIN` in `wrangler.toml`, then commit. Or ask Claude to
   do it.
6. **The cache (done).** Storage & Databases → Workers KV →
   `badcat-task-board-cache`. Its id is in the `[[kv_namespaces]]` block in
   `wrangler.toml`. Don't add the binding in the dashboard: deploys follow
   `wrangler.toml`.
7. **Check it.** `https://<worker-url>/api/health` should show
   `clickup_token_set`, `sign_in_configured` and (with step 6) `cache_bound`
   all `true`. Then open the board.

### Testing locally

```bash
python3 scripts/build.py --test
python3 -m http.server 8788 --bind 127.0.0.1
```

Open http://localhost:8788/test/. It runs `worker/index.js` in the browser
against made-up ClickUp tasks. No token or real data is involved.
`window.__tbTest` holds the sign-in checks.

## Notes and known limits

- **Load time (Claude version):** the 2026 chart needs about 23 ClickUp
  searches for the opened counts (around a minute) and 11 pages for the closed
  counts. The rest of the board loads in a few seconds. The Cloudflare version
  serves everything from its cache.
- **Year:** the chart year is set to 2026 in the page and in `wrangler.toml`
  (`YEAR`). Both need updating in January.
- **Closed means ClickUp's closed status.** Statuses ClickUp treats as "done"
  but not closed (on website, in client dropbox, ad launched, posting, live,
  sold) still show as open, and don't count as completed.
- **Hidden tasks:** status lost, complete or paused; any task whose name
  contains "template"; and tasks with no due date.

## Guardrails

- Never commit API keys, passwords or tokens. ClickUp, Microsoft 365 and
  Granola access stays in each connector's own sign-in. The Cloudflare
  version's ClickUp token lives only in Cloudflare's secret storage.
- Client data stays in ClickUp and BadCat systems. This repo holds code and
  notes only, never exported task lists, meeting notes or emails.
