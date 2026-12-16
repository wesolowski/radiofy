import { logger } from '@radiofy/shared';
import * as cheerio from 'cheerio';

const ID_PATTERN = /(?:^|[^A-Za-z0-9])(so(?:-[A-Za-z0-9]{4}){3})(?![A-Za-z0-9-])/;

export interface ChartParseInput {
  html: string;
}

export interface ChartEntry {
  sourceTrackId: string;
  rank: number;
  section: 'chart' | 'proposal';
  position: number | null;
  artists: string[];
  title: string;
  displayText: string;
}

interface ParsedHit {
  sourceTrackId: string;
  position: number | null;
  artists: string[];
  title: string;
}

/**
 * The song id appears in the song page link (markup until late 2026) and in the
 * hook audio element and cover image (markup since December 2026). Links are
 * tried first so the older markup keeps resolving to the same id.
 */
const extractTrackId = (candidates: string[]): string | null => {
  for (const candidate of candidates) {
    const match = ID_PATTERN.exec(candidate);
    if (match?.[1] !== undefined) return match[1];
  }
  return null;
};

/**
 * Sections are told apart structurally rather than by heading text: the ranked
 * chart carries a numeric `.single-hit__position`, the proposals below it do
 * not. Both use identical markup, so a document-wide selector would silently
 * merge them.
 */
export const parseChart = ({ html }: ChartParseInput): ChartEntry[] => {
  const $ = cheerio.load(html);
  const hits: ParsedHit[] = [];

  $('div.single-hit').each((_, el) => {
    const $hit = $(el);

    const candidates = [
      ...$hit
        .find('a[href]')
        .map((_i, a) => $(a).attr('href') ?? '')
        .get(),
      ...$hit
        .find('audio')
        .map((_i, a) => [$(a).attr('id') ?? '', $(a).attr('data-src') ?? ''])
        .get(),
      ...$hit
        .find('img[src]')
        .map((_i, img) => $(img).attr('src') ?? '')
        .get(),
    ];
    const sourceTrackId = extractTrackId(candidates);
    if (sourceTrackId === null) {
      logger.debug('eska-goraca20.parse: skipping entry without a usable track id');
      return;
    }

    const title = $hit.find('.single-hit__title').first().text().trim();
    if (title === '') {
      logger.debug('eska-goraca20.parse: skipping entry without a title', { sourceTrackId });
      return;
    }

    const artists = $hit
      .find('.single-hit__author')
      .map((_i, a) => $(a).text().trim())
      .get()
      .filter((name) => name !== '');
    if (artists.length === 0) {
      logger.debug('eska-goraca20.parse: skipping entry without artists', { sourceTrackId });
      return;
    }

    const positionText = $hit.find('.single-hit__position').first().text().trim();
    const position = /^\d+$/.test(positionText) ? Number(positionText) : null;

    hits.push({ sourceTrackId, position, artists, title });
  });

  const chart = hits
    .filter((h): h is ParsedHit & { position: number } => h.position !== null)
    .sort((a, b) => a.position - b.position);
  const proposals = hits.filter((h) => h.position === null);

  return [...chart, ...proposals].map((hit, index) => ({
    sourceTrackId: hit.sourceTrackId,
    rank: index + 1,
    section: hit.position === null ? 'proposal' : 'chart',
    position: hit.position,
    artists: hit.artists,
    title: hit.title,
    displayText: `${hit.artists.join(', ')} - ${hit.title}`,
  }));
};
