const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
const HANDLE = /^[\p{L}\p{M}\p{N}_.\-·]{3,30}$/u;
const HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be']);

function toUrl(input: string): URL | null {
  if (!/^(https?:\/\/)?(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i.test(input)) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
    return HOSTS.has(url.hostname.toLowerCase()) ? url : null;
  } catch {
    return null;
  }
}

export function parseVideoRef(input: string): string | null {
  const text = input.trim();
  if (VIDEO_ID.test(text)) return text;
  const url = toUrl(text);
  if (!url) return null;
  const parts = url.pathname.split('/').filter(Boolean);
  let id: string | null | undefined;
  if (url.hostname.toLowerCase() === 'youtu.be') id = parts[0];
  else if (parts[0] === 'watch') id = url.searchParams.get('v');
  else if (['shorts', 'live', 'embed'].includes(parts[0] ?? '')) id = parts[1];
  return id && VIDEO_ID.test(id) ? id : null;
}

export type ChannelRef = { type: 'id' | 'handle' | 'username' | 'custom'; value: string };

export function parseChannelRef(input: string): ChannelRef | null {
  const text = input.trim();
  if (CHANNEL_ID.test(text)) return { type: 'id', value: text };
  const url = toUrl(text);
  if (url) {
    let parts: string[];
    try {
      parts = url.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
    } catch {
      return null;
    }
    const [first, second] = parts;
    if (!first) return null;
    if (first.startsWith('@')) return HANDLE.test(first.slice(1)) ? { type: 'handle', value: first } : null;
    if (first === 'channel') return second && CHANNEL_ID.test(second) ? { type: 'id', value: second } : null;
    if (first === 'user') return second && HANDLE.test(second) ? { type: 'username', value: second } : null;
    if (first === 'c') return second && HANDLE.test(second) ? { type: 'custom', value: second } : null;
    return null;
  }
  const bare = text.startsWith('@') ? text.slice(1) : text;
  return HANDLE.test(bare) ? { type: 'handle', value: `@${bare}` } : null;
}

/** ISO 8601 duration (PT1H2M3S) to seconds. */
export function parseDuration(iso: string | undefined): number {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso ?? '');
  if (!m) return 0;
  const [, d, h, min, s] = m.map((v) => Number(v ?? 0));
  return d * 86400 + h * 3600 + min * 60 + s;
}
