import { beforeEach, describe, expect, test } from 'bun:test';
import {
  type Db,
  applyMigrations,
  crawlRunsRepo,
  openInMemoryDb,
  playsRepo,
  songsRepo,
  syncRunsRepo,
} from '@radiofy/database';
import { buildHistory, weekWindows } from '../lib/report-history.ts';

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

const NOW = new Date('2026-11-29T12:00:00.000Z');

let db: Db;

beforeEach(() => {
  db = openInMemoryDb();
  applyMigrations(db, 'packages/database/migrations');
});

const play = (key: string, playedAt: string): void => {
  const song = songsRepo.upsertByNormalizedKey(db, {
    normalizedKey: key,
    primaryArtist: key,
    allArtists: key,
    title: key,
  });
  playsRepo.insert(db, {
    source: 'odsluchane-eu',
    sourceTrackId: `${key}-${playedAt}`,
    station: STATION.id,
    songId: song.id,
    playedAt,
    crawledAt: playedAt,
  });
};

describe('weekWindows', () => {
  test('returns Monday-to-Monday weeks in Warsaw time, newest first and contiguous', () => {
    const weeks = weekWindows(NOW, 8);

    expect(weeks).toHaveLength(8);
    expect(weeks[0]?.fromIso).toBe('2026-11-15T23:00:00.000Z');
    expect(weeks[0]?.toIso).toBe('2026-11-22T23:00:00.000Z');
    for (let i = 1; i < weeks.length; i++) {
      expect(weeks[i]?.toIso).toBe(weeks[i - 1]?.fromIso);
    }
  });

  test('uses summer time when the Monday is in summer', () => {
    expect(weekWindows(new Date('2026-07-01T12:00:00.000Z'), 1)[0]?.fromIso).toBe(
      '2026-06-21T22:00:00.000Z',
    );
  });

  test('labels a week by its Monday and Sunday', () => {
    expect(weekWindows(NOW, 1)[0]?.label).toBe('16 Nov – 22 Nov');
  });
});

describe('buildHistory', () => {
  test('a play at Monday midnight Warsaw belongs to the week starting that Monday', () => {
    play('edge-new', '2026-11-15T23:00:00.000Z');
    play('edge-old', '2026-11-15T22:59:59.999Z');

    const history = buildHistory(db, [STATION], [CHART], NOW);
    const weeks = history.stations[0]?.weeks ?? [];

    expect(weeks[0]?.top.map((s) => s.title)).toEqual(['edge-new']);
    expect(weeks[1]?.top.map((s) => s.title)).toEqual(['edge-old']);
  });

  test('fills station weeks even when no runs were recorded', () => {
    play('song', '2026-11-20T10:00:00.000Z');

    const history = buildHistory(db, [STATION], [CHART], NOW);

    expect(history.runs).toEqual([]);
    expect(history.stations[0]?.weeks[0]).toMatchObject({ songs: 1, found: 0 });
  });

  test('keeps at most ten songs per week', () => {
    for (let i = 0; i < 12; i++) play(`s${i}`, '2026-11-20T10:00:00.000Z');

    const history = buildHistory(db, [STATION], [CHART], NOW);

    expect(history.stations[0]?.weeks[0]?.top).toHaveLength(10);
  });

  test('lists runs of configured stations and charts only, sync and crawl alike', () => {
    const s = syncRunsRepo.open(db, { station: 'zet', startedAt: '2026-11-23T05:00:00.000Z' });
    syncRunsRepo.close(db, s.id, '2026-11-23T05:01:00.000Z', 700, null);
    const c = syncRunsRepo.open(db, {
      station: 'eska-goraca20',
      startedAt: '2026-11-23T05:30:00.000Z',
    });
    syncRunsRepo.close(db, c.id, '2026-11-23T05:31:00.000Z', null, 'page changed');
    const r = syncRunsRepo.open(db, {
      station: 'radio-zet',
      startedAt: '2026-11-23T05:00:00.000Z',
    });
    syncRunsRepo.close(db, r.id, '2026-11-23T05:01:00.000Z', 1, null);
    const k = crawlRunsRepo.open(db, {
      station: 'zet',
      day: '2026-11-22',
      startedAt: '2026-11-23T04:00:00.000Z',
    });
    crawlRunsRepo.close(db, k.id, '2026-11-23T04:00:05.000Z', 250, null);

    const history = buildHistory(db, [STATION], [CHART], NOW);

    expect(history.runs).toEqual([
      {
        id: 'zet',
        kind: 'crawl',
        at: '2026-11-23T04:00:05.000Z',
        ok: true,
        count: 250,
        error: null,
      },
      {
        id: 'zet',
        kind: 'sync',
        at: '2026-11-23T05:01:00.000Z',
        ok: true,
        count: 700,
        error: null,
      },
      {
        id: 'eska-goraca20',
        kind: 'sync',
        at: '2026-11-23T05:31:00.000Z',
        ok: false,
        count: null,
        error: 'page changed',
      },
    ]);
  });
});

describe('buildHistory: the unfinished week', () => {
  test('a play in the current, unfinished week belongs to none of the eight', () => {
    play('too-new', '2026-11-24T10:00:00.000Z');

    const history = buildHistory(db, [STATION], [CHART], NOW);

    expect(history.stations[0]?.weeks.every((w) => w.songs === 0)).toBe(true);
  });

  test('its runs still appear, so a Monday run shows up right after it finishes', () => {
    const s = syncRunsRepo.open(db, { station: 'zet', startedAt: '2026-11-23T05:00:00.000Z' });
    syncRunsRepo.close(db, s.id, '2026-11-23T05:01:00.000Z', 700, null);

    expect(buildHistory(db, [STATION], [CHART], NOW).runs).toHaveLength(1);
  });
});

describe('buildHistory: runs that never finished', () => {
  test('a run left open for over an hour counts as failed', () => {
    syncRunsRepo.open(db, { station: 'zet', startedAt: '2026-11-23T05:00:00.000Z' });
    crawlRunsRepo.open(db, {
      station: 'zet',
      day: '2026-11-22',
      startedAt: '2026-11-23T04:00:00.000Z',
    });

    const runs = buildHistory(db, [STATION], [CHART], NOW).runs;

    expect(runs.map((r) => [r.kind, r.ok, r.error])).toEqual([
      ['crawl', false, 'did not finish'],
      ['sync', false, 'did not finish'],
    ]);
  });

  test('a run still in progress is left alone', () => {
    syncRunsRepo.open(db, { station: 'zet', startedAt: '2026-11-29T11:50:00.000Z' });

    expect(buildHistory(db, [STATION], [CHART], NOW).runs).toEqual([]);
  });
});
