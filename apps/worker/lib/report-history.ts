import { type Db, crawlRunsRepo, playsRepo, syncRunsRepo } from '@radiofy/database';
import { type Chart, type Station, toUtc, toZoned } from '@radiofy/shared';

const HISTORY_TZ = 'Europe/Warsaw';
const HISTORY_WEEKS = 8;
const TOP_PER_WEEK = 10;
const DAY_MS = 24 * 3_600_000;
/** A run still open after this long was killed (power loss, OOM) rather than slow. */
const UNFINISHED_AFTER_MS = 3_600_000;

export interface TopSong {
  rank: number;
  title: string;
  primaryArtist: string;
  plays: number;
}

export interface WeekWindow {
  label: string;
  fromIso: string;
  toIso: string;
}

export interface StationWeek {
  week: WeekWindow;
  songs: number;
  found: number;
  top: TopSong[];
}

export interface StationHistory {
  id: string;
  name: string;
  weeks: StationWeek[];
}

export interface RunMark {
  id: string;
  kind: 'sync' | 'crawl';
  at: string;
  ok: boolean;
  count: number | null;
  error: string | null;
}

export interface History {
  weeks: WeekWindow[];
  stations: StationHistory[];
  runs: RunMark[];
}

const calendarDay = (utcMidnightMs: number): string =>
  new Date(utcMidnightMs).toISOString().slice(0, 10);

const labelOf = (utcMidnightMs: number): string =>
  new Date(utcMidnightMs).toLocaleDateString('en-GB', {
    timeZone: 'UTC',
    day: '2-digit',
    month: 'short',
  });

/**
 * Calendar arithmetic runs on UTC midnights so the host's own timezone and DST
 * never shift a day; only the final Monday-midnight is converted from Warsaw
 * wall-clock to an instant. Only completed weeks are returned: the report is
 * regenerated right after the Monday run, when the new week holds no plays yet.
 */
export const weekWindows = (now: Date, count: number): WeekWindow[] => {
  const wall = toZoned(now, HISTORY_TZ);
  const today = Date.UTC(wall.getFullYear(), wall.getMonth(), wall.getDate());
  const sinceMonday = (wall.getDay() + 6) % 7;
  const thisMonday = today - sinceMonday * DAY_MS;

  const mondayInstant = (mondayMs: number): string =>
    toUtc(`${calendarDay(mondayMs)}T00:00:00`, HISTORY_TZ).toISOString();

  return Array.from({ length: count }, (_, i) => {
    const monday = thisMonday - (i + 1) * 7 * DAY_MS;
    const nextMonday = monday + 7 * DAY_MS;
    return {
      label: `${labelOf(monday)} – ${labelOf(nextMonday - DAY_MS)}`,
      fromIso: mondayInstant(monday),
      toIso: mondayInstant(nextMonday),
    };
  });
};

const stationHistory = (db: Db, station: Station, weeks: WeekWindow[]): StationHistory => ({
  id: station.id,
  name: station.name,
  weeks: weeks.map((week) => {
    const coverage = playsRepo.coverageInRange(db, station.id, week.fromIso, week.toIso);
    const top = playsRepo
      .topInRange(db, station.id, week.fromIso, week.toIso, TOP_PER_WEEK)
      .map((r, idx) => ({
        rank: idx + 1,
        title: r.title,
        primaryArtist: r.primaryArtist,
        plays: r.playCount,
      }));
    return { week, songs: coverage.songs, found: coverage.found, top };
  }),
});

export const buildHistory = (db: Db, stations: Station[], charts: Chart[], now: Date): History => {
  const weeks = weekWindows(now, HISTORY_WEEKS);
  const sinceIso = weeks[weeks.length - 1]?.fromIso ?? now.toISOString();
  const known = new Set<string>([...stations.map((s) => s.id), ...charts.map((c) => c.id)]);

  const crawls: RunMark[] = crawlRunsRepo
    .finishedSince(db, sinceIso)
    .filter((r) => known.has(r.station))
    .map((r) => ({
      id: r.station,
      kind: 'crawl',
      at: r.finishedAt ?? r.startedAt,
      ok: r.error === null,
      count: r.songsSeen,
      error: r.error,
    }));
  const syncs: RunMark[] = syncRunsRepo
    .finishedSince(db, sinceIso)
    .filter((r) => known.has(r.station))
    .map((r) => ({
      id: r.station,
      kind: 'sync',
      at: r.finishedAt ?? r.startedAt,
      ok: r.error === null,
      count: r.tracksWritten,
      error: r.error,
    }));

  const abandonedBefore = new Date(now.getTime() - UNFINISHED_AFTER_MS).toISOString();
  const abandoned = (kind: RunMark['kind'], rows: { station: string; startedAt: string }[]) =>
    rows
      .filter((r) => known.has(r.station) && r.startedAt >= sinceIso)
      .map(
        (r): RunMark => ({
          id: r.station,
          kind,
          at: r.startedAt,
          ok: false,
          count: null,
          error: 'did not finish',
        }),
      );

  return {
    weeks,
    stations: stations.map((s) => stationHistory(db, s, weeks)),
    runs: [
      ...crawls,
      ...syncs,
      ...abandoned('crawl', crawlRunsRepo.findStuckOlderThan(db, abandonedBefore)),
      ...abandoned('sync', syncRunsRepo.findStuckOlderThan(db, abandonedBefore)),
    ].sort((a, b) => a.at.localeCompare(b.at)),
  };
};
