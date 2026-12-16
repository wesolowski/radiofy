# Report Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn `bun run report` into a monitoring dashboard (run history, found vs. not found per week, weekly top 10) that the Pi regenerates after every scheduled run and serves on the LAN.

**Architecture:** New range readers on the existing repos; a pure history model (`report-history.ts`) that turns them into 8 Monday–Sunday weeks; `report.ts` renders three new sections as inline SVG/HTML into the same self-contained file; a tiny `report:serve` command serves that file; ops templates wire regeneration and serving.

**Tech Stack:** Bun, TypeScript (strict), Drizzle + SQLite, `date-fns-tz`, `bun:test`, Biome.

**Spec:** `docs/superpowers/specs/2026-11-29-report-dashboard-design.md`

## Global Constraints

- One ticket: `RDFY-040` (`docs/ticket/backlog/in-progress/RDFY-040_report-dashboard.md`, from `.claude/templates/ticket-template.md`), branch `rdfy-040-report-dashboard`.
- Page stays one self-contained HTML file: no CDN, no external font, no chart library, no `<script src>`, no `http(s)://` URL in the output.
- Weeks are Monday 00:00 → next Monday 00:00 in `Europe/Warsaw`; the page shows the last **8** weeks, newest first; the current, unfinished week counts as one of the 8.
- Top list per station and week: **10** songs.
- Only configured, enabled stations and charts appear; retired ids are excluded.
- Serve port default **8791**, overridable by `RADIOFY_REPORT_PORT`; serves only `storage/report.html`.
- `prune-plays` in the shipped crontab example runs with `--keep-days=60`; the code default (30) is unchanged.
- No inline comments; `/** */` only where the why is non-obvious. English in code, docs, commits.
- Quality gate per changed file: `bunx biome check --write <file>`, then `bunx tsc --noEmit`, then `bun test`.
- No commit, push or PR without the operator's go-ahead (ask at Task 6).

## Review Focus

1. A week with plays but no crawl/sync runs (e.g. history from before audit pruning) → coverage and top 10 render, run timeline shows that week empty, no crash. Test in Task 2.
2. A song played in a week that has neither a `spotify_matches` row nor an open `unmatched_songs` row (never resolved yet) → counted as not found. Test in Task 1.
3. Plays exactly at a week boundary (Monday 00:00 Warsaw, i.e. Sunday 22:00/23:00 UTC across DST) → belong to the new week. Test in Task 2 (both a CET and a CEST date).
4. A station with zero plays in all 8 weeks → each week says "no plays" instead of an empty chart/list. Test in Task 3.
5. `report:serve` asked for any path other than `/` (e.g. `/../.env`, `/storage/auth/spotify.json`) → 404, never another file. Test in Task 4.

---

### Task 1: Range readers on the repositories

**Files:**
- Modify: `packages/database/src/repos/plays.ts`, `packages/database/src/repos/sync-runs.ts`, `packages/database/src/repos/crawl-runs.ts`
- Test: `packages/database/test/repos.test.ts`
- Create: `docs/ticket/backlog/in-progress/RDFY-040_report-dashboard.md` (acceptance criteria = the spec's goals + Review Focus items)

**Interfaces:**
- Produces:
  - `playsRepo.topInRange(db: Db, station: string, fromIso: string, toIso: string, limit: number): { primaryArtist: string; title: string; playCount: number }[]` — half-open `[from, to)`, ordered by play count desc, then latest play desc.
  - `playsRepo.coverageInRange(db: Db, station: string, fromIso: string, toIso: string): { songs: number; found: number }` — distinct songs played in range; `found` = those with a `spotify_matches` row.
  - `syncRunsRepo.finishedSince(db: Db, fromIso: string): PlaylistSyncRun[]` and `crawlRunsRepo.finishedSince(db: Db, fromIso: string): CrawlRun[]` — closed runs with `finished_at >= fromIso`, oldest first.

- [ ] **Step 1:** Write the ticket file, create branch `rdfy-040-report-dashboard`.
- [ ] **Step 2: Failing tests** in `repos.test.ts`:
  - `topInRange` excludes a play at exactly `toIso`, includes one at `fromIso`, returns at most `limit`, orders 3 plays > 1 play.
  - `coverageInRange` with songs A (matched, played twice), B (unmatched row), C (no match, no unmatched row) → `{ songs: 3, found: 1 }`.
  - `finishedSince` skips open runs and runs finished before `fromIso`, returns oldest first.
- [ ] **Step 3:** Run `bun test packages/database/test/repos.test.ts` → FAIL (methods missing).
- [ ] **Step 4:** Implement the four methods with Drizzle (`gte`/`lt` on `played_at`, `count(distinct)`, left join `spotify_matches` on `song_id`).
- [ ] **Step 5:** Re-run → PASS; quality gate on the three repo files and the test.

### Task 2: History model

**Files:**
- Create: `apps/worker/lib/report-history.ts`
- Test: `apps/worker/test/report-history.test.ts`

**Interfaces:**
- Consumes: Task 1 readers; `toUtc`, `toZoned` from `@radiofy/shared`.
- Produces:
  ```ts
  export interface WeekWindow { label: string; fromIso: string; toIso: string } // label e.g. "23 Nov – 29 Nov"
  export interface StationWeek { week: WeekWindow; songs: number; found: number; top: TopSong[] }
  export interface RunMark { id: string; kind: 'sync' | 'crawl'; at: string; ok: boolean; count: number | null; error: string | null }
  export interface History { weeks: WeekWindow[]; stations: { id: string; name: string; weeks: StationWeek[] }[]; runs: RunMark[] }
  export const weekWindows: (now: Date, count: number) => WeekWindow[];
  export const buildHistory: (db: Db, stations: Station[], charts: Chart[], now: Date) => History;
  ```
  `TopSong` is the existing type exported from `report.ts` (move it to `report-history.ts` and re-export from `report.ts` to avoid a cycle). `runs` covers configured stations and charts only, since `weeks.at(-1).fromIso`; sync runs `count = tracksWritten`, crawl runs `count = songsSeen`.

- [ ] **Step 1: Failing tests:**
  - `weekWindows(new Date('2026-11-29T12:00:00Z'), 8)` → 8 windows, first `fromIso` `2026-11-22T23:00:00.000Z` (Mon 23 Nov 00:00 CET), each `toIso` equals the previous window's `fromIso`.
  - Summer: `weekWindows(new Date('2026-07-01T12:00:00Z'), 1)[0].fromIso === '2026-06-28T22:00:00.000Z'`.
  - `buildHistory`: a play at `2026-11-22T23:00:00.000Z` lands in the newest week, one at `22:59:59.999Z` in the one before.
  - Plays without any runs → station weeks filled, `runs` empty.
  - A sync run for a retired id (`radio-zet`) is excluded from `runs`.
- [ ] **Step 2:** `bun test apps/worker/test/report-history.test.ts` → FAIL.
- [ ] **Step 3:** Implement (`toZoned` to find Warsaw Monday, `toUtc` back; 10 per `topInRange`).
- [ ] **Step 4:** Re-run → PASS; quality gate.

### Task 3: Render the dashboard sections

**Files:**
- Modify: `apps/worker/lib/report.ts` (`ReportModel` gains `history: History`; `buildReport` calls `buildHistory`; `renderReport` adds sections)
- Test: `apps/worker/test/report.test.ts`

**Interfaces:**
- Consumes: `buildHistory`, `History` from Task 2.

Section order under the existing health strip: **Runs** (inline `<svg>`: one row per configured station/chart, x = time over the 8 weeks, one circle per run, class `ok`/`bad`, `<title>` with date, count and error), **Found on Spotify** (per station, inline `<svg>` stacked bars per week: found in `--healthy`, not found in `--onair`, numbers as `<text>`), **Top 10 per week** (per station: one radio input per week + CSS `:checked` to show that week's `<ol>`; newest week checked), then the existing chart, station top-20 and not-found sections unchanged. All colours from existing CSS variables.

- [ ] **Step 1: Failing tests:**
  - Rendered HTML contains `<svg`, a `class="bad"` run mark whose `<title>` contains the run's error text (escaped), and a `found` bar text `"1 of 3"` for the Task 1 fixture shape.
  - Top 10 section: 8 radio inputs per station, the first `checked`, each week's list has ≤ 10 `li.song`.
  - Station with no plays in any week → every week shows "No plays this week" and no empty `<svg>` bars.
  - Existing "pulls in nothing from the network" test still passes against the bigger page (no `http://`/`https://`, no `<script src`).
- [ ] **Step 2:** `bun test apps/worker/test/report.test.ts` → new tests FAIL.
- [ ] **Step 3:** Implement rendering helpers `runTimeline(history)`, `coverageBars(station)`, `weeklyTop(station)` in `report.ts`.
- [ ] **Step 4:** Re-run → PASS; quality gate.

### Task 4: `report:serve` command and ops wiring

**Files:**
- Create: `apps/worker/lib/serve-report.ts`, `apps/worker/commands/serve-report.ts`, `docs/operations/systemd/radiofy-report.service`
- Modify: `package.json` (`"report:serve": "bun apps/worker/commands/serve-report.ts"`), `docs/operations/cron/crontab.example`, `docs/operations/runbook.md` (replace the one-liner with the command + unit), `README.md` (`report` / `report:serve` entries)
- Test: `apps/worker/test/serve-report.test.ts`

**Interfaces:**
- Produces: `export const handleReportRequest: (req: Request, reportPath: string) => Promise<Response>` (pure, testable) and `export const runServeReport: (opts?: { port?: number; reportPath?: string }) => Server` using `Bun.serve({ hostname: '0.0.0.0', port, fetch })`.

Behaviour: `GET /` → 200 `text/html; charset=utf-8` with the file and `cache-control: no-store`; file missing → 503 with "Run bun run report first."; any other path or method → 404.

Crontab example: after the weekly and chart lines, run `report` on the same line with `;` so a failed run still refreshes the page, e.g. `0 4 * * 0  $RUN RADIOFY_HEALTHCHECK_WEEKLY weekly; $RUN RADIOFY_HEALTHCHECK_REPORT report`; `prune-plays --keep-days=60`.

Systemd unit: user service, `WorkingDirectory=%h/radiofy`, `Environment=BUN=/usr/local/bin/bun`, `ExecStart=/bin/sh -c '"$BUN" run report:serve'`, `Restart=on-failure`, `[Install] WantedBy=default.target`; runbook notes `loginctl enable-linger <user>` so it runs without a login.

- [ ] **Step 1: Failing tests:** `/` → 200 + body; `/../.env`, `/storage/auth/spotify.json`, `/report.html` → 404; `POST /` → 404; missing file → 503.
- [ ] **Step 2:** `bun test apps/worker/test/serve-report.test.ts` → FAIL.
- [ ] **Step 3:** Implement; write unit, crontab and docs changes.
- [ ] **Step 4:** Re-run → PASS; full quality gate (`biome` per file, `tsc --noEmit`, `bun test`).

### Task 5: Deploy to the Pi and verify

Not code; done by the operator's session.

- [ ] **Step 1:** `bun run report` locally against a copy of the Pi DB; open the page and check all sections by eye.
- [ ] **Step 2:** rsync the checkout to `ninja@192.168.178.69:/home/ninja/radiofy/` excluding `node_modules`, `.idea`, `.DS_Store`, `.claude/worktrees` and **`storage/`** (the Pi's DB is the live one).
- [ ] **Step 3:** On the Pi: `bun install --frozen-lockfile`; install the user unit with `BUN=/home/ninja/.bun/bin/bun`; `sudo loginctl enable-linger ninja`; `systemctl --user enable --now radiofy-report.service`; update the crontab (Monday 06:00 weekly; report, 06:30 chart; report, `prune-plays --keep-days=60`); run `bun run report` once.
- [ ] **Step 4:** From the Mac: `curl -s -o /dev/null -w "%{http_code}" http://192.168.178.69:8791/` → `200`; `/../.env` → `404`. After reboot the service is active again.

### Task 6: Close the ticket

- [ ] **Step 1:** Move the ticket to `review/`, write `docs/ticket/results/RDFY-040_report-dashboard.md`.
- [ ] **Step 2:** Ask the operator before committing, pushing and opening the PR (English, business-only description, no AI attribution).
