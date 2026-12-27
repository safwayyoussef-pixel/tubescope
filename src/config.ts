export interface Config {
  youtubeApiKey: string;
  authToken: string;
  port: number;
  host: string;
  allowedOrigins: string[];
  searchDailyLimit: number;
  unitsDailyLimit: number;
}

const DEFAULT_ORIGINS = ['https://claude.ai', 'https://claude.com', 'https://chatgpt.com', 'https://chat.openai.com'];

function int(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value.trim() === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a whole number`);
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const youtubeApiKey = env.YOUTUBE_API_KEY?.trim() ?? '';
  const authToken = env.MCP_AUTH_TOKEN?.trim() ?? '';
  if (!youtubeApiKey) throw new Error('YOUTUBE_API_KEY is not set');
  if (authToken.length < 32) throw new Error('MCP_AUTH_TOKEN must be at least 32 characters');
  if (!/^[A-Za-z0-9_-]+$/.test(authToken)) throw new Error('MCP_AUTH_TOKEN may only contain letters, numbers, _ and -');
  const extra = (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return {
    youtubeApiKey,
    authToken,
    port: int(env.PORT, 3000, 'PORT'),
    host: env.HOST || '0.0.0.0',
    allowedOrigins: [...DEFAULT_ORIGINS, ...extra],
    searchDailyLimit: int(env.SEARCH_DAILY_LIMIT, 100, 'SEARCH_DAILY_LIMIT'),
    unitsDailyLimit: int(env.UNITS_DAILY_LIMIT, 10_000, 'UNITS_DAILY_LIMIT'),
  };
}
