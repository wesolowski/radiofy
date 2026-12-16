# Report dashboard on the Pi — design

## Intent

The operator runs Radiofy unattended on a Raspberry Pi (weekly job, Monday
06:00). They want one page on the local network to **check at a glance** that
the weekly run worked: did every run succeed, how many songs were found on
Spotify and how many were not, and what the top ten songs of each week were.
Monitoring, not browsing.

## Goals

- Run health over the last weeks: per station and chart, each sync run with
  date, ok / failed, tracks written; per day, crawl ok / failed and songs seen.
- Found vs. not found per station and week, as a chart and as numbers.
- Top 10 songs per station for each of the last weeks.
- Reachable from any device on the LAN at a fixed URL on the Pi.
- Fresh after every scheduled run without anyone doing anything.

## Non-goals

- A live view, a JSON API, filters, search, or login.
- Editing anything from the page (overrides stay a file).
- History beyond what the database keeps.

## Anti-goals

- A page that looks healthy while the job silently stopped — the "last
  updated" age and stale marker from RDFY-038 stay at the top.
- Any external resource (CDN, fonts, chart library): the page must render with
  no internet, as in RDFY-038.
- Anything that leaks listening history into the repository.

## Constraints

- Raspberry Pi 3, 1 GB RAM: no long-running heavy process.
- The existing `report` command and its tests are the base; diffs stay minimal
  and follow `.claude/CLAUDE.md` (one ticket, tests, quality gate, no inline
  comments).
- Only configured stations and charts appear (retired ids excluded).

## Approaches

| | Approach | Trade-off |
|---|---|---|
| **A (picked)** | Extend `bun run report`, regenerate it after each scheduled run, serve the file with a tiny static server | Reuses existing code; a snapshot, but data only changes on Mondays |
| B | Live dashboard server reading SQLite per request | Always current, but a new server, routes and API for a weekly glance |
| C | Grafana or similar | Ready-made charts, too heavy for a Pi 3 and four stations |

The operator picked A.

## Design

**Data (no schema change).** Weeks are Monday–Sunday in `Europe/Warsaw`; the
page shows the last **8 weeks**.

- *Found vs. not found* per station and week: distinct songs played that week,
  split into those with a row in `spotify_matches` and those without (the
  latter matched against open `unmatched_songs` where present).
- *Top 10* per station and week: the existing top-played grouping, applied per
  week instead of the rolling window.
- *Run health*: `playlist_sync_runs` (sync + chart) and `crawl_runs`, last 8
  weeks.

**Page.** Same single self-contained HTML file, same visual language as today.
Top to bottom: health strip (unchanged), run timeline (inline SVG: one mark per
run, green ok / red failed), found-vs-not-found stacked bars per station and
week (inline SVG), top 10 per station with a week switcher (plain HTML/CSS,
no framework), not-found table (unchanged).

**Regeneration.** The Pi's crontab runs `report` after `weekly` and after
`chart`.

**Serving.** A user-level systemd service on the Pi runs a minimal Bun static
server for `storage/report.html` on port `8791`, bound to the LAN. The runbook
already documents the same one-liner; this makes it a committed script plus a
unit template in `docs/operations/`.

**Retention.** The monthly `prune-plays` keeps 64 days instead of the default
30, so 8 weeks of history survive. Changed in the Pi's crontab (and the
crontab example), not in the code default.

## Left to the builder

- Exact SVG layout, colours within the existing palette, mobile behaviour.
- How the week switcher is implemented (radio inputs + CSS is enough).
- Test shape, following the existing report tests.
