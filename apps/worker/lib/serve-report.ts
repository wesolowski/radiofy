import { logger } from '@radiofy/shared';
import type { Server } from 'bun';

const DEFAULT_PORT = 8791;
const DEFAULT_REPORT_PATH = 'storage/report.html';

export interface ServeReportOptions {
  port?: number;
  reportPath?: string;
}

const notFound = (): Response => new Response('Not found', { status: 404 });

/**
 * Answers exactly one path. The page lives next to the token and the database
 * under storage/, so the server never maps a URL onto the filesystem.
 */
export const handleReportRequest = async (req: Request, reportPath: string): Promise<Response> => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return notFound();
  if (new URL(req.url).pathname !== '/') return notFound();

  const file = Bun.file(reportPath);
  if (!(await file.exists())) {
    return new Response('No report yet. Run bun run report first.', { status: 503 });
  }
  return new Response(req.method === 'HEAD' ? null : file, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
};

const portFrom = (raw: string | undefined): number => {
  const port = Number(raw);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULT_PORT;
};

export const runServeReport = (options: ServeReportOptions = {}): Server<undefined> => {
  const reportPath = options.reportPath ?? DEFAULT_REPORT_PATH;
  const port = options.port ?? portFrom(process.env['RADIOFY_REPORT_PORT']);
  const server = Bun.serve({
    hostname: '0.0.0.0',
    port,
    fetch: (req) => handleReportRequest(req, reportPath),
  });
  logger.info('report:serve listening', { port, reportPath });
  return server;
};
