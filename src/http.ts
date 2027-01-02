import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import type { Config } from './config.js';
import { FAVICON_ICO, FAVICON_PNG, HOME_PAGE } from './favicon.js';
import type { Extras } from './extras.js';
import { buildServer } from './server.js';
import type { YouTubeClient } from './youtube.js';

const MAX_BODY = 256 * 1024;
const PUBLIC_FILES = new Map<string, [type: string, body: Buffer | string]>([
  ['/', ['text/html; charset=utf-8', HOME_PAGE]],
  ['/favicon.ico', ['image/x-icon', FAVICON_ICO]],
  ['/favicon.png', ['image/png', FAVICON_PNG]],
]);
const digest = (value: string) => createHash('sha256').update(value).digest();

function limiter(max: number, windowMs = 60_000) {
  const hits = new Map<string, { count: number; reset: number }>();
  return {
    over(key: string): boolean {
      const entry = hits.get(key);
      return entry !== undefined && entry.reset > Date.now() && entry.count >= max;
    },
    add(key: string): void {
      const now = Date.now();
      if (hits.size > 10_000) hits.clear();
      const entry = hits.get(key);
      if (!entry || entry.reset <= now) hits.set(key, { count: 1, reset: now + windowMs });
      else entry.count++;
    },
  };
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY) chunks.push(chunk);
  }
  return size > MAX_BODY ? null : Buffer.concat(chunks).toString('utf8');
}

export function createHttpServer(config: Config, yt: YouTubeClient, extras?: Extras): Server {
  const handler = createMcpHandler(() => buildServer(yt, extras), { onerror: (e) => console.error('mcp:', e.message) });
  const node = toNodeHandler(handler);
  const expected = digest(config.authToken);
  const failures = limiter(20);
  const requests = limiter(120);
  const valid = (token: string) => timingSafeEqual(digest(token), expected);

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? '/').split('?')[0]!;
    if (path === '/health') return send(res, 200, { ok: true });
    const file = PUBLIC_FILES.get(path);
    if (file && (req.method === 'GET' || req.method === 'HEAD')) {
      res.writeHead(200, { 'content-type': file[0], 'cache-control': 'public, max-age=3600' });
      res.end(file[1]);
      return;
    }
    const match = /^\/mcp(?:\/([^/]+))?\/?$/.exec(path);
    if (!match) return send(res, 404, { error: 'Not found' });

    const origin = req.headers.origin;
    if (origin && !config.allowedOrigins.includes(origin)) return send(res, 403, { error: 'Origin not allowed' });

    // Railway's proxy sets x-real-ip to the caller's address.
    const ip = String(req.headers['x-real-ip'] ?? req.socket.remoteAddress ?? 'unknown');
    const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '')?.[1]?.trim();
    const token = match[1] ?? bearer;
    if (!token || !valid(token)) {
      // A correct token is never locked out, so strangers cannot block the owner.
      if (failures.over(ip)) return send(res, 429, { error: 'Too many failed attempts' }, { 'retry-after': '60' });
      failures.add(ip);
      return send(res, 401, { error: 'Missing or wrong token' });
    }
    if (requests.over('all')) return send(res, 429, { error: 'Rate limit: 120 requests a minute' }, { 'retry-after': '60' });
    requests.add('all');

    req.url = '/mcp'; // keep the secret out of anything downstream
    if (req.method !== 'POST') return node(req, res);
    const raw = await readBody(req);
    if (raw === null) return send(res, 413, { error: 'Request too large' });
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    }
    await node(req, res, parsed);
  }

  const server = createServer((req, res) => {
    route(req, res).catch((error) => {
      console.error('request failed:', error instanceof Error ? error.message : 'unknown error');
      if (!res.headersSent) send(res, 500, { error: 'Internal error' });
      else res.end();
    });
  });
  server.requestTimeout = 60_000;
  return server;
}
