import { TtlCache } from './cache.js';
import { loadConfig } from './config.js';
import { Extras } from './extras.js';
import { createHttpServer } from './http.js';
import { QuotaTracker } from './quota.js';
import { YouTubeClient } from './youtube.js';

try {
  const config = loadConfig();
  const quota = new QuotaTracker({ search: config.searchDailyLimit, general: config.unitsDailyLimit });
  const yt = new YouTubeClient(config.youtubeApiKey, quota, new TtlCache());
  const server = createHttpServer(config, yt, new Extras(config));
  server.listen(config.port, config.host, () => console.log(`TubeScope listening on port ${config.port}`));
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => server.close(() => process.exit(0)));
} catch (error) {
  console.error(`Startup failed: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
