# RDFY-041 Gorąca 20 page changed its markup

## Type
bug

## Risk
low

## Priority
high

## Status
review

## Owner
implementer

## Background
The chart playlist was not updated on 14 December. Eska rebuilt the Gorąca 20
page: titles and artists are no longer links, so the page no longer carries the
links the song id was read from, and advertising blocks now sit between the
entries. The parser found nothing, and the chart run stopped — correctly
leaving the playlist untouched rather than emptying it — so the playlist has
kept last week's songs.

## Symptom (bugs only)
`bun run chart` on 2026-12-14 logged `chart: parsed … entries: 0`, then
`chart: implausible parse` and exited 1. The page itself still lists 20 ranked
songs and 30 proposals.

## Scope
- **In scope**: read title, artists and song id from the current page markup;
  keep reading the previous markup; skip the advertising blocks.
- **Out of scope (explicit)**: changes to the sync, the plausibility threshold,
  or the chart configuration.

## References
- `packages/sources/src/eska-goraca20/parse.ts`
- `packages/sources/test/eska-goraca20/parse.test.ts`
- `packages/sources/test/eska-goraca20/fixtures/goraca20-2026-12.html` (page as of 2026-12-16)

## Acceptance Criteria
- [ ] The 2026-12-16 page parses to 50 entries: positions 1–20 as `chart`, 30 `proposal`s.
- [ ] Top entry: `Stop the Wedding!` by `Ashe`, id `so-NVW6-nzk3-haGZ`; `Flower in a Hurricane` keeps all five credited artists.
- [ ] The `Radio ESKA` advertising blocks produce no entry.
- [ ] HTML entities are decoded (`Ain't in La`).
- [ ] Every existing test against the previous page still passes.
- [ ] `bun test packages/sources/test/eska-goraca20/parse.test.ts` passes.

## Verification (manual)
1. On the Pi: `bun run chart` → logs `chart: parsed` with 50 entries and exits 0.
2. The Gorąca 20 playlist on Spotify shows this week's number one first.
