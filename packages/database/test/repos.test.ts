import { beforeEach, describe, expect, test } from 'bun:test';
import { type Db, applyMigrations, openInMemoryDb } from '../src/db.ts';
import { crawlRunsRepo } from '../src/repos/crawl-runs.ts';
import { matchesRepo } from '../src/repos/matches.ts';
import { playsRepo } from '../src/repos/plays.ts';
import { songsRepo } from '../src/repos/songs.ts';
import { syncRunsRepo } from '../src/repos/sync-runs.ts';
import { unmatchedRepo } from '../src/repos/unmatched.ts';

let db: Db;

beforeEach(() => {
  db = openInMemoryDb();
  applyMigrations(db, 'packages/database/migrations');
});

describe('songsRepo', () => {
  test('upserts by normalized_key and returns the row', () => {
    const inserted = songsRepo.upsertByNormalizedKey(db, {
      normalizedKey: 'kayah|podatek od milosci',
      primaryArtist: 'Kayah',
      allArtists: 'Kayah|Grzegorz Hyży',
      title: 'Podatek Od Miłości',
    });
    expect(inserted.id).toBeGreaterThan(0);

    const updated = songsRepo.upsertByNormalizedKey(db, {
      normalizedKey: 'kayah|podatek od milosci',
      primaryArtist: 'Kayah',
      allArtists: 'Kayah|Grzegorz Hyży',
      title: 'Podatek od Miłości (Remastered)',
    });
    expect(updated.id).toBe(inserted.id);
    expect(updated.title).toBe('Podatek od Miłości (Remastered)');
  });
});

describe('unmatchedRepo', () => {
  test('upsertOccurrence bumps occurrence_count on conflict', () => {
    const row = {
      normalizedKey: 'unknown|track',
      artist: 'Unknown',
      title: 'Track',
      source: 'malopolskie-media',
      station: 'radio-zet',
      firstSeenAt: '2026-05-24T00:00:00.000Z',
      lastSeenAt: '2026-05-24T00:00:00.000Z',
      reason: 'no_results' as const,
    };
    unmatchedRepo.upsertOccurrence(db, row);
    unmatchedRepo.upsertOccurrence(db, { ...row, lastSeenAt: '2026-05-25T01:00:00.000Z' });
    const got = unmatchedRepo.getByNormalizedKey(db, 'unknown|track');
    expect(got?.occurrenceCount).toBe(2);
    expect(got?.lastSeenAt).toBe('2026-05-25T01:00:00.000Z');
  });

  test('listOpen excludes resolved rows', () => {
    unmatchedRepo.upsertOccurrence(db, {
      normalizedKey: 'a|b',
      artist: 'A',
      title: 'B',
      source: 'malopolskie-media',
      station: 'radio-zet',
      firstSeenAt: '2026-05-24T00:00:00.000Z',
      lastSeenAt: '2026-05-24T00:00:00.000Z',
      reason: 'no_results',
    });
    unmatchedRepo.upsertOccurrence(db, {
      normalizedKey: 'c|d',
      artist: 'C',
      title: 'D',
      source: 'malopolskie-media',
      station: 'radio-zet',
      firstSeenAt: '2026-05-24T00:00:00.000Z',
      lastSeenAt: '2026-05-24T00:00:00.000Z',
      reason: 'no_results',
    });
    unmatchedRepo.markResolved(db, 'c|d', '2026-05-25T00:00:00.000Z');
    const open = unmatchedRepo.listOpen(db);
    expect(open).toHaveLength(1);
    expect(open[0]?.normalizedKey).toBe('a|b');
  });
});

describe('matchesRepo', () => {
  test('upserts and returns by song_id', () => {
    const song = songsRepo.upsertByNormalizedKey(db, {
      normalizedKey: 'k|p',
      primaryArtist: 'K',
      allArtists: 'K',
      title: 'P',
    });
    matchesRepo.upsert(db, {
      songId: song.id,
      spotifyTrackId: '0jXQrPLm0jKZTXdQRZzj1n',
      score: 0.92,
      matchedAt: '2026-05-24T03:00:00.000Z',
      sourceOfTruth: 'auto',
    });
    const got = matchesRepo.get(db, song.id);
    expect(got?.spotifyTrackId).toBe('0jXQrPLm0jKZTXdQRZzj1n');
  });
});

describe('crawlRunsRepo', () => {
  test('open / close lifecycle with stuck detection', () => {
    const run = crawlRunsRepo.open(db, {
      station: 'radio-zet',
      day: '2026-05-24',
      startedAt: '2026-05-24T03:00:00.000Z',
    });
    expect(run.id).toBeGreaterThan(0);

    const open = crawlRunsRepo.findOpen(db, 'radio-zet');
    expect(open).toHaveLength(1);

    crawlRunsRepo.close(db, run.id, '2026-05-24T03:00:05.000Z', 248, null);
    const afterClose = crawlRunsRepo.findOpen(db, 'radio-zet');
    expect(afterClose).toHaveLength(0);
  });

  test('findStuckOlderThan returns only runs older than the cutoff and still open', () => {
    crawlRunsRepo.open(db, {
      station: 'radio-zet',
      day: '2026-05-24',
      startedAt: '2026-05-24T01:00:00.000Z',
    });
    crawlRunsRepo.open(db, {
      station: 'radio-zet',
      day: '2026-05-24',
      startedAt: '2026-05-24T05:00:00.000Z',
    });
    const stuck = crawlRunsRepo.findStuckOlderThan(db, '2026-05-24T03:00:00.000Z');
    expect(stuck).toHaveLength(1);
    expect(stuck[0]?.startedAt).toBe('2026-05-24T01:00:00.000Z');
  });
});

describe('syncRunsRepo.recent', () => {
  test('returns the newest closed runs first, failures included', () => {
    const db = openInMemoryDb();
    applyMigrations(db, 'packages/database/migrations');

    const a = syncRunsRepo.open(db, { station: 'chart', startedAt: '2026-09-01T10:00:00.000Z' });
    syncRunsRepo.close(db, a.id, '2026-09-01T10:00:05.000Z', 40, null);
    const b = syncRunsRepo.open(db, { station: 'chart', startedAt: '2026-09-02T10:00:00.000Z' });
    syncRunsRepo.close(db, b.id, '2026-09-02T10:00:05.000Z', null, 'playlist missing');
    syncRunsRepo.open(db, { station: 'chart', startedAt: '2026-09-03T10:00:00.000Z' });
    syncRunsRepo.open(db, { station: 'other', startedAt: '2026-09-02T11:00:00.000Z' });

    const runs = syncRunsRepo.recent(db, 'chart', 5);

    expect(runs).toHaveLength(2);
    expect(runs[0]?.error).toBe('playlist missing');
    expect(runs[1]?.tracksWritten).toBe(40);
  });

  test('honours the limit', () => {
    const db = openInMemoryDb();
    applyMigrations(db, 'packages/database/migrations');
    for (let i = 1; i <= 4; i++) {
      const r = syncRunsRepo.open(db, {
        station: 'chart',
        startedAt: `2026-09-0${i}T10:00:00.000Z`,
      });
      syncRunsRepo.close(db, r.id, `2026-09-0${i}T10:00:05.000Z`, i, null);
    }
    expect(syncRunsRepo.recent(db, 'chart', 2)).toHaveLength(2);
  });
});

const seedSong = (key: string, plays: string[], station = 'zet'): number => {
  const song = songsRepo.upsertByNormalizedKey(db, {
    normalizedKey: key,
    primaryArtist: key.toUpperCase(),
    allArtists: key.toUpperCase(),
    title: `${key} title`,
  });
  plays.forEach((playedAt, i) => {
    playsRepo.insert(db, {
      source: 'odsluchane-eu',
      sourceTrackId: `${key}-${i}`,
      station,
      songId: song.id,
      playedAt,
      crawledAt: playedAt,
    });
  });
  return song.id;
};

describe('playsRepo.topInRange', () => {
  const FROM = '2026-11-16T23:00:00.000Z';
  const TO = '2026-11-23T23:00:00.000Z';

  test('ranks by play count within the half-open range', () => {
    seedSong('a', ['2026-11-17T10:00:00.000Z']);
    seedSong('b', ['2026-11-18T10:00:00.000Z', '2026-11-19T10:00:00.000Z', FROM]);

    const top = playsRepo.topInRange(db, 'zet', FROM, TO, 10);

    expect(top.map((r) => r.title)).toEqual(['b title', 'a title']);
    expect(top[0]?.playCount).toBe(3);
  });

  test('leaves out a play at exactly the end of the range', () => {
    seedSong('edge', [TO]);
    expect(playsRepo.topInRange(db, 'zet', FROM, TO, 10)).toHaveLength(0);
  });

  test('honours the limit and the station', () => {
    seedSong('a', ['2026-11-17T10:00:00.000Z']);
    seedSong('b', ['2026-11-17T11:00:00.000Z']);
    seedSong('c', ['2026-11-17T12:00:00.000Z'], 'rmf');
    expect(playsRepo.topInRange(db, 'zet', FROM, TO, 1)).toHaveLength(1);
  });
});

describe('playsRepo.coverageInRange', () => {
  test('counts distinct songs and those found on Spotify; unresolved songs are not found', () => {
    const FROM = '2026-11-16T23:00:00.000Z';
    const TO = '2026-11-23T23:00:00.000Z';
    const matched = seedSong('matched', ['2026-11-17T10:00:00.000Z', '2026-11-18T10:00:00.000Z']);
    seedSong('unmatched', ['2026-11-17T10:00:00.000Z']);
    seedSong('never-resolved', ['2026-11-17T10:00:00.000Z']);
    seedSong('outside', ['2026-11-10T10:00:00.000Z']);
    matchesRepo.upsert(db, {
      songId: matched,
      spotifyTrackId: '0jXQrPLm0jKZTXdQRZzj1n',
      score: 0.9,
      matchedAt: '2026-11-17T10:00:00.000Z',
      sourceOfTruth: 'auto',
    });
    unmatchedRepo.upsertOccurrence(db, {
      normalizedKey: 'unmatched',
      artist: 'UNMATCHED',
      title: 'unmatched title',
      source: 'odsluchane-eu',
      station: 'zet',
      firstSeenAt: '2026-11-17T10:00:00.000Z',
      lastSeenAt: '2026-11-17T10:00:00.000Z',
      reason: 'no_results',
    });

    expect(playsRepo.coverageInRange(db, 'zet', FROM, TO)).toEqual({ songs: 3, found: 1 });
  });
});

describe('finishedSince', () => {
  test('sync runs: closed runs since the cutoff, oldest first', () => {
    const old = syncRunsRepo.open(db, { station: 'zet', startedAt: '2026-11-01T06:00:00.000Z' });
    syncRunsRepo.close(db, old.id, '2026-11-01T06:01:00.000Z', 10, null);
    const b = syncRunsRepo.open(db, { station: 'zet', startedAt: '2026-11-23T06:00:00.000Z' });
    syncRunsRepo.close(db, b.id, '2026-11-23T06:01:00.000Z', 20, null);
    const a = syncRunsRepo.open(db, { station: 'rmf', startedAt: '2026-11-16T06:00:00.000Z' });
    syncRunsRepo.close(db, a.id, '2026-11-16T06:01:00.000Z', null, 'boom');
    syncRunsRepo.open(db, { station: 'zet', startedAt: '2026-11-24T06:00:00.000Z' });

    const runs = syncRunsRepo.finishedSince(db, '2026-11-10T00:00:00.000Z');

    expect(runs.map((r) => r.station)).toEqual(['rmf', 'zet']);
  });

  test('crawl runs: closed runs since the cutoff, oldest first', () => {
    const b = crawlRunsRepo.open(db, {
      station: 'zet',
      day: '2026-11-22',
      startedAt: '2026-11-23T06:00:00.000Z',
    });
    crawlRunsRepo.close(db, b.id, '2026-11-23T06:00:05.000Z', 200, null);
    const a = crawlRunsRepo.open(db, {
      station: 'zet',
      day: '2026-11-21',
      startedAt: '2026-11-22T06:00:00.000Z',
    });
    crawlRunsRepo.close(db, a.id, '2026-11-22T06:00:05.000Z', 190, null);
    const old = crawlRunsRepo.open(db, {
      station: 'zet',
      day: '2026-10-01',
      startedAt: '2026-10-02T06:00:00.000Z',
    });
    crawlRunsRepo.close(db, old.id, '2026-10-02T06:00:05.000Z', 1, null);
    crawlRunsRepo.open(db, {
      station: 'zet',
      day: '2026-11-23',
      startedAt: '2026-11-24T06:00:00.000Z',
    });

    const runs = crawlRunsRepo.finishedSince(db, '2026-11-10T00:00:00.000Z');

    expect(runs.map((r) => r.day)).toEqual(['2026-11-21', '2026-11-22']);
  });
});
