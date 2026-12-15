# BadCat Daily Task Board

A live board of the team's ClickUp tasks, built as a Claude artifact (the
Dashboard type). It reads ClickUp through Claude's ClickUp connector each time
it opens, so there is no server, database or API key to run.

- **Live board:** https://claude.ai/artifact/1xSdmNTYa2sZZyeDazCGXh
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

## Notes and known limits

- **Load time:** the 2026 chart needs about 23 ClickUp searches for the opened
  counts (around a minute) and 11 pages for the closed counts. The rest of the
  board loads in a few seconds.
- **Closed means ClickUp's closed status.** Statuses ClickUp treats as "done"
  but not closed (on website, in client dropbox, ad launched, posting, live,
  sold) still show as open, and don't count as completed.
- **Hidden tasks:** status lost, complete or paused; any task whose name
  contains "template"; and tasks with no due date.

## Guardrails

- Never commit API keys, passwords or tokens. ClickUp, Microsoft 365 and
  Granola access stays in each connector's own sign-in.
- Client data stays in ClickUp and BadCat systems. This repo holds code and
  notes only, never exported task lists, meeting notes or emails.
