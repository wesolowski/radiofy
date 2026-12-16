import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type Db,
  applyMigrations,
  crawlRunsRepo,
  matchesRepo,
  openInMemoryDb,
  playsRepo,
  songsRepo,
  syncRunsRepo,
  unmatchedRepo,
} from '@radiofy/database';
import { buildReport, renderReport, runReport } from '../lib/report.ts';

const STATION = {
  id: 'zet',
  name: 'ZET',
  source: 'odsluchane-eu',
  sourceSlug: '1',
  playlistName: 'Radio Zet Weekly Playlist',
  enabled: true,
};

const CHART = {
  id: 'eska-goraca20',
  name: 'Eska Gorąca 20',
  source: 'eska-goraca20',
  url: 'https://www.eska.pl/goraca20/',
  playlistName: 'Eska Gorąca',
  minEntries: 20,
  enabled: true,
};

let dir: string;
let stationsPath: string;
let chartsPath: string;
let db: Db;

const fakeNow = (): Date => new Date('2026-05-26T12:00:00.000Z');

const seedPlays = (title: string, artist: string, times: number, playedAt: string): void => {
  const song = songsRepo.upsertByNormalizedKey(db, {
    normalizedKey: `${artist.toLowerCase()}|${title.toLowerCase()}`,
    primaryArtist: artist,
    allArtists: artist,
    title,
  });
  for (let i = 0; i < times; i++) {
    playsRepo.insert(db, {
      source: 'odsluchane-eu',
      sourceTrackId: `${song.id}-${i}`,
      station: STATION.id,
      songId: song.id,
      playedAt,
      crawledAt: playedAt,
    });
  }
};

const options = (): Parameters<typeof buildReport>[0] => ({
  db,
  stationsPath,
  chartsPath,
  now: fakeNow,
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'radiofy-report-'));
  stationsPath = join(dir, 'stations.json');
  chartsPath = join(dir, 'charts.json');
  writeFileSync(stationsPath, JSON.stringify([STATION]));
  writeFileSync(chartsPath, JSON.stringify([CHART]));
  db = openInMemoryDb();
  applyMigrations(db, 'packages/database/migrations');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('buildReport', () => {
  test('ranks the week by play count and says when the playlist was updated', () => {
    seedPlays('Nareszcie', 'Męskie Granie', 5, '2026-05-24T10:00:00.000Z');
    seedPlays('New Religion', 'Bebe Rexha', 2, '2026-05-24T11:00:00.000Z');
    const run = syncRunsRepo.open(db, {
      station: STATION.id,
      startedAt: '2026-05-25T04:00:00.000Z',
    });
    syncRunsRepo.close(db, run.id, '2026-05-25T04:00:30.000Z', 412, null);

    const model = buildReport(options());
    const station = model.stations[0];

    expect(station?.songs.map((s) => [s.rank, s.title, s.plays])).toEqual([
      [1, 'Nareszcie', 5],
      [2, 'New Religion', 2],
    ]);
    expect(station?.lastUpdatedAt).toBe('2026-05-25T04:00:30.000Z');
    expect(station?.tracksWritten).toBe(412);
  });

  test('leaves out plays that fell out of the week', () => {
    seedPlays('Old News', 'Someone', 9, '2026-04-01T10:00:00.000Z');

    expect(buildReport(options()).stations[0]?.songs).toEqual([]);
  });

  test('reports chart runs newest first, failures included', () => {
    const ok = syncRunsRepo.open(db, { station: CHART.id, startedAt: '2026-05-20T09:00:00.000Z' });
    syncRunsRepo.close(db, ok.id, '2026-05-20T09:00:04.000Z', 48, null, 48);
    const bad = syncRunsRepo.open(db, { station: CHART.id, startedAt: '2026-05-25T09:00:00.000Z' });
    syncRunsRepo.close(db, bad.id, '2026-05-25T09:00:04.000Z', null, 'playlist not found');

    const chart = buildReport(options()).charts[0];

    expect(chart?.runs.map((r) => r.error)).toEqual(['playlist not found', null]);
    expect(chart?.runs.map((r) => r.entriesSeen)).toEqual([null, 48]);
    expect(chart?.lastUpdatedAt).toBe('2026-05-20T09:00:04.000Z');
    expect(chart?.tracksWritten).toBe(48);
  });

  test('hides unmatched songs belonging to a station that is no longer configured', () => {
    const seen = '2026-05-24T10:00:00.000Z';
    unmatchedRepo.upsertOccurrence(db, {
      normalizedKey: 'years and years|king',
      artist: 'Years & Years',
      title: 'King',
      source: 'odsluchane-eu',
      station: 'radio-zet',
      firstSeenAt: seen,
      lastSeenAt: seen,
      reason: 'no_results',
    });
    unmatchedRepo.upsertOccurrence(db, {
      normalizedKey: 'tabb|dach',
      artist: 'Tabb',
      title: 'Dach',
      source: 'odsluchane-eu',
      station: STATION.id,
      firstSeenAt: seen,
      lastSeenAt: seen,
      reason: 'no_results',
    });

    const rows = buildReport(options()).unmatched;

    expect(rows.map((r) => r.title)).toEqual(['Dach']);
  });

  test('skips a disabled station', () => {
    writeFileSync(stationsPath, JSON.stringify([{ ...STATION, enabled: false }]));

    expect(buildReport(options()).stations).toEqual([]);
  });
});

describe('renderReport', () => {
  test('pulls in nothing from the network', () => {
    const html = renderReport(buildReport(options()));

    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/https?:\/\/[^"']*\.(?:css|js|woff2?)/i);
    expect(html).not.toMatch(/<link[^>]+href/i);
  });

  test('says so instead of drawing an empty chart of plays', () => {
    expect(renderReport(buildReport(options()))).toContain('No plays collected');
  });

  test('escapes song text rather than letting it into the markup', () => {
    seedPlays('<script>alert(1)</script>', 'Someone & Co', 1, '2026-05-24T10:00:00.000Z');

    const html = renderReport(buildReport(options()));

    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('Someone &amp; Co');
    expect(html).not.toContain('<script>alert');
  });
});

describe('renderReport: chart result', () => {
  const runChartWith = (entriesSeen: number, tracksWritten: number): string => {
    const run = syncRunsRepo.open(db, {
      station: CHART.id,
      startedAt: '2026-05-25T09:00:00.000Z',
    });
    syncRunsRepo.close(db, run.id, '2026-05-25T09:00:04.000Z', tracksWritten, null, entriesSeen);
    return renderReport(buildReport(options()));
  };

  test('says every song was found when the counts match', () => {
    expect(runChartWith(48, 48)).toContain('all found on Spotify');
  });

  test('names how many were missed when they do not', () => {
    expect(runChartWith(48, 45)).toContain('3 not found on Spotify');
  });
});

describe('renderReport: freshness', () => {
  const dotsIn = (html: string): string[] =>
    [...html.matchAll(/<span class="dot([^"]*)"/g)].map((m) => m[1]?.trim() ?? '');

  test('marks a playlist that missed its weekly update', () => {
    const run = syncRunsRepo.open(db, {
      station: STATION.id,
      startedAt: '2026-05-17T04:00:00.000Z',
    });
    syncRunsRepo.close(db, run.id, '2026-05-17T04:00:30.000Z', 400, null);

    expect(dotsIn(renderReport(buildReport(options())))).toContain('bad');
  });

  test('leaves a playlist unmarked mid-week after its weekly update', () => {
    const run = syncRunsRepo.open(db, {
      station: STATION.id,
      startedAt: '2026-05-21T04:00:00.000Z',
    });
    syncRunsRepo.close(db, run.id, '2026-05-21T04:00:30.000Z', 400, null);

    const dots = dotsIn(renderReport(buildReport(options())));
    expect(dots.filter((d) => d === '')).toHaveLength(1);
  });

  test('leaves a recently updated playlist unmarked', () => {
    const run = syncRunsRepo.open(db, {
      station: STATION.id,
      startedAt: '2026-05-26T04:00:00.000Z',
    });
    syncRunsRepo.close(db, run.id, '2026-05-26T04:00:30.000Z', 400, null);

    const dots = dotsIn(renderReport(buildReport(options())));
    expect(dots.filter((d) => d === '')).toHaveLength(1);
  });
});

describe('renderReport: dashboard', () => {
  const seedMatched = (title: string, playedAt: string): void => {
    seedPlays(title, 'Artist', 1, playedAt);
    const song = songsRepo.upsertByNormalizedKey(db, {
      normalizedKey: `artist|${title.toLowerCase()}`,
      primaryArtist: 'Artist',
      allArtists: 'Artist',
      title,
    });
    matchesRepo.upsert(db, {
      songId: song.id,
      spotifyTrackId: '0jXQrPLm0jKZTXdQRZzj1n',
      score: 0.9,
      matchedAt: playedAt,
      sourceOfTruth: 'auto',
    });
  };

  const weekTops = (html: string): string[] =>
    [...html.matchAll(/<ol class="week-top">([\s\S]*?)<\/ol>/g)].map((m) => m[1] ?? '');

  test('draws a run timeline that names a failure, escaped', () => {
    const run = syncRunsRepo.open(db, {
      station: STATION.id,
      startedAt: '2026-05-25T04:00:00.000Z',
    });
    syncRunsRepo.close(db, run.id, '2026-05-25T04:00:30.000Z', null, '<oops> & gone');

    const html = renderReport(buildReport(options()));

    expect(html).toMatch(/<svg[^>]*class="timeline"/);
    expect(html).toMatch(/<circle[^>]*class="bad"[^>]*>\s*<title>[^<]*&lt;oops&gt; &amp; gone/);
  });

  test('counts how many of the week’s songs were found on Spotify', () => {
    seedMatched('Found One', '2026-05-24T10:00:00.000Z');
    seedPlays('Lost One', 'Artist', 1, '2026-05-24T11:00:00.000Z');
    seedPlays('Lost Two', 'Artist', 2, '2026-05-24T12:00:00.000Z');

    expect(renderReport(buildReport(options()))).toContain('1 of 3 found');
  });

  test('offers eight weeks per station with the newest one selected', () => {
    const html = renderReport(buildReport(options()));
    const radios = [...html.matchAll(/<input type="radio" name="week-zet"[^>]*>/g)].map(
      (m) => m[0],
    );

    expect(radios).toHaveLength(8);
    expect(radios[0]).toContain('checked');
    expect(radios.slice(1).some((r) => r.includes('checked'))).toBe(false);
  });

  test('shows at most ten songs for a week', () => {
    for (let i = 0; i < 12; i++) seedPlays(`Song ${i}`, 'Artist', 1, '2026-05-24T10:00:00.000Z');

    const first = weekTops(renderReport(buildReport(options())))[0] ?? '';

    expect([...first.matchAll(/<li/g)]).toHaveLength(10);
  });

  test('draws a failed run on top of successful ones finished at the same moment', () => {
    const at = '2026-05-25T04:00:30.000Z';
    const bad = crawlRunsRepo.open(db, { station: STATION.id, day: '2026-05-23', startedAt: at });
    crawlRunsRepo.close(db, bad.id, at, null, 'source down');
    const ok = crawlRunsRepo.open(db, { station: STATION.id, day: '2026-05-24', startedAt: at });
    crawlRunsRepo.close(db, ok.id, at, 250, null);

    const classes = [
      ...renderReport(buildReport(options())).matchAll(/<circle[^>]*class="([^"]*)"/g),
    ].map((m) => m[1]);

    expect(classes).toEqual(['ok crawl', 'bad crawl']);
  });

  test('says a week had no plays instead of drawing empty bars', () => {
    const html = renderReport(buildReport(options()));

    expect(html).toContain('No plays this week');
    expect(html).not.toContain('<rect');
  });
});

describe('runReport', () => {
  test('writes the file and hands back where it went', () => {
    const outPath = join(dir, 'nested', 'report.html');

    const { path } = runReport({ ...options(), outPath });

    expect(path).toBe(outPath);
    expect(existsSync(outPath)).toBe(true);
    expect(readFileSync(outPath, 'utf-8')).toContain('Radiofy report');
  });
});

describe('renderReport: timeline bounds', () => {
  test('draws a run from the current week inside the timeline', () => {
    const run = syncRunsRepo.open(db, {
      station: STATION.id,
      startedAt: '2026-05-26T04:00:00.000Z',
    });
    syncRunsRepo.close(db, run.id, '2026-05-26T04:00:30.000Z', 400, null);

    const cx = Number(
      /<circle cx="([\d.]+)"/.exec(renderReport(buildReport(options())))?.[1] ?? 'NaN',
    );

    expect(cx).toBeGreaterThan(110);
    expect(cx).toBeLessThanOrEqual(590);
  });
});

describe('renderReport: failures in writing', () => {
  test('lists each failed run as text, so it reads on a phone', () => {
    const run = syncRunsRepo.open(db, {
      station: STATION.id,
      startedAt: '2026-05-25T04:00:00.000Z',
    });
    syncRunsRepo.close(db, run.id, '2026-05-25T04:00:30.000Z', null, 'token <revoked>');

    const html = renderReport(buildReport(options()));

    expect(html).toMatch(
      /<ul class="failures">[\s\S]*ZET[\s\S]*token &lt;revoked&gt;[\s\S]*<\/ul>/,
    );
  });

  test('says there were no failures when there were none', () => {
    expect(renderReport(buildReport(options()))).toContain('No failures in the last eight weeks.');
  });
});
