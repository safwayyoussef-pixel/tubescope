/** Local entry point for the Claude desktop app: no hosting and no secret token needed. */
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { TtlCache } from './cache.js';
import { QuotaTracker } from './quota.js';
import { buildServer } from './server.js';
import { YouTubeClient } from './youtube.js';

const key = process.env.YOUTUBE_API_KEY?.trim();
if (!key) {
  console.error('Startup failed: YOUTUBE_API_KEY is not set');
  process.exit(1);
}
const yt = new YouTubeClient(key, new QuotaTracker({ search: 100, general: 10_000 }), new TtlCache());
serveStdio(() => buildServer(yt));
