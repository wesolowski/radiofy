import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleReportRequest } from '../lib/serve-report.ts';

let dir: string;
let reportPath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'radiofy-serve-'));
  reportPath = join(dir, 'report.html');
  writeFileSync(reportPath, '<!doctype html><title>Radiofy report</title>');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const get = (path: string, method = 'GET'): Promise<Response> =>
  handleReportRequest(new Request(`http://pi.local:8791${path}`, { method }), reportPath);

describe('handleReportRequest', () => {
  test('serves the report at the root, never cached', async () => {
    const res = await get('/');

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.text()).toContain('Radiofy report');
  });

  test.each(['/../.env', '/storage/auth/spotify.json', '/report.html', '/%2e%2e/.env'])(
    'answers %s with 404 and nothing else',
    async (path) => {
      const res = await get(path);

      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain('Radiofy report');
    },
  );

  test('refuses anything but GET and HEAD', async () => {
    expect((await get('/', 'POST')).status).toBe(404);
    expect((await get('/', 'HEAD')).status).toBe(200);
  });

  test('says how to produce the page when it is missing', async () => {
    rmSync(reportPath);

    const res = await get('/');

    expect(res.status).toBe(503);
    expect(await res.text()).toContain('bun run report');
  });
});
