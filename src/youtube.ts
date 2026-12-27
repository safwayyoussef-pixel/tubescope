import { TtlCache } from './cache.js';
import { parseChannelRef, parseDuration } from './parse.js';
import { QuotaError, QuotaTracker, type Bucket } from './quota.js';

const BASE = 'https://www.googleapis.com/youtube/v3/';
const MIN = 60_000;
const HOUR = 60 * MIN;
/** Shorts may be up to 3 minutes for uploads from this date; before it the limit was 60 seconds. */
const THREE_MINUTE_SHORTS = Date.parse('2024-10-15T00:00:00Z');

export class YouTubeError extends Error {
  constructor(message: string, readonly reason: string = 'unknown') {
    super(message);
  }
}

export type Format = 'short' | 'long' | 'live_or_upcoming';

export interface Video {
  id: string;
  url: string;
  title: string;
  channelId: string;
  channelTitle: string;
  publishedAt: string;
  durationSeconds: number;
  format: Format;
  views: number | null;
  likes: number | null;
  comments: number | null;
  tags: string[];
  categoryId: string;
  description: string;
}

export interface Channel {
  id: string;
  url: string;
  title: string;
  handle: string | null;
  description: string;
  country: string | null;
  createdAt: string;
  subscribers: number | null;
  totalViews: number;
  videoCount: number;
  uploadsPlaylistId: string | null;
  keywords: string;
}

const num = (v: unknown): number | null => (v === undefined || v === null ? null : Number(v));

/** The API has no "is this a Short" field, so this is an estimate from the length and date. */
export function classify(seconds: number, publishedAt: string): Format {
  if (seconds === 0) return 'live_or_upcoming';
  const limit = Date.parse(publishedAt) >= THREE_MINUTE_SHORTS ? 180 : 60;
  return seconds <= limit ? 'short' : 'long';
}

function toVideo(item: any): Video {
  const s = item.snippet ?? {};
  const st = item.statistics ?? {};
  const seconds = parseDuration(item.contentDetails?.duration);
  return {
    id: item.id,
    url: `https://www.youtube.com/watch?v=${item.id}`,
    title: s.title ?? '',
    channelId: s.channelId ?? '',
    channelTitle: s.channelTitle ?? '',
    publishedAt: s.publishedAt ?? '',
    durationSeconds: seconds,
    format: classify(seconds, s.publishedAt ?? ''),
    views: num(st.viewCount),
    likes: num(st.likeCount),
    comments: num(st.commentCount),
    tags: s.tags ?? [],
    categoryId: s.categoryId ?? '',
    description: s.description ?? '',
  };
}

function toChannel(item: any): Channel {
  const s = item.snippet ?? {};
  const st = item.statistics ?? {};
  return {
    id: item.id,
    url: `https://www.youtube.com/channel/${item.id}`,
    title: s.title ?? '',
    handle: s.customUrl ?? null,
    description: s.description ?? '',
    country: s.country ?? null,
    createdAt: s.publishedAt ?? '',
    subscribers: st.hiddenSubscriberCount ? null : num(st.subscriberCount),
    totalViews: Number(st.viewCount ?? 0),
    videoCount: Number(st.videoCount ?? 0),
    uploadsPlaylistId: item.contentDetails?.relatedPlaylists?.uploads ?? null,
    keywords: item.brandingSettings?.channel?.keywords ?? '',
  };
}

const chunk = <T>(list: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

export class YouTubeClient {
  constructor(
    private apiKey: string,
    readonly quota: QuotaTracker,
    readonly cache: TtlCache,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  private async request(endpoint: string, params: Record<string, string>): Promise<any> {
    const bucket: Bucket = endpoint === 'search' ? 'search' : 'general';
    this.quota.spend(bucket);
    const url = new URL(endpoint, BASE);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    let res: Response;
    try {
      // The key goes in a header so it never appears in a URL or a log.
      res = await this.fetchImpl(url, { headers: { 'x-goog-api-key': this.apiKey }, signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new YouTubeError('Could not reach the YouTube API. Try again shortly.', 'network');
    }
    const body: any = await res.json().catch(() => ({}));
    if (res.ok) return body;
    const reason: string = body?.error?.errors?.[0]?.reason ?? String(res.status);
    if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') {
      this.quota.markExhausted(bucket);
      throw new QuotaError('YouTube says the daily quota is used up. It resets at midnight Pacific.');
    }
    const message = String(body?.error?.message ?? res.statusText).replace(/<[^>]*>/g, '').slice(0, 300);
    throw new YouTubeError(`YouTube API error (${reason}): ${message}`, reason);
  }

  private cached(endpoint: string, params: Record<string, string>, ttl: number): Promise<any> {
    const key = `${endpoint}?${new URLSearchParams(Object.entries(params).sort())}`;
    return this.cache.getOrLoad(key, ttl, () => this.request(endpoint, params));
  }

  /** Fetch by ID: cached one by one, missing ones requested in groups of 50. */
  private async byIds<T>(kind: 'videos' | 'channels', ids: string[], part: string, ttl: number, map: (item: any) => T): Promise<T[]> {
    const unique = [...new Set(ids)];
    const found = new Map<string, T>();
    const missing: string[] = [];
    for (const id of unique) {
      const hit = this.cache.get<T>(`${kind}:${id}`);
      if (hit) found.set(id, hit);
      else missing.push(id);
    }
    for (const group of chunk(missing, 50)) {
      const body = await this.request(kind, { part, id: group.join(',') });
      for (const item of body.items ?? []) {
        const value = map(item);
        found.set(item.id, value);
        this.cache.set(`${kind}:${item.id}`, value, ttl);
      }
    }
    return unique.flatMap((id) => (found.has(id) ? [found.get(id)!] : []));
  }

  videos(ids: string[]): Promise<Video[]> {
    return this.byIds('videos', ids, 'snippet,statistics,contentDetails', 30 * MIN, toVideo);
  }

  channels(ids: string[]): Promise<Channel[]> {
    return this.byIds('channels', ids, 'snippet,statistics,contentDetails,brandingSettings', HOUR, toChannel);
  }

  /** Accepts a URL, @handle or channel ID. Never spends a search call. */
  async resolveChannel(input: string): Promise<Channel> {
    const ref = parseChannelRef(input);
    if (!ref) throw new YouTubeError(`"${input}" is not a channel URL, @handle or ID. Use find_channels to search by name.`, 'badChannel');
    if (ref.type === 'id') {
      const [channel] = await this.channels([ref.value]);
      if (channel) return channel;
    } else {
      const filter = ref.type === 'username' ? 'forUsername' : 'forHandle';
      const body = await this.cached('channels', { part: 'snippet,statistics,contentDetails,brandingSettings', [filter]: ref.value }, HOUR);
      if (body.items?.[0]) {
        const channel = toChannel(body.items[0]);
        this.cache.set(`channels:${channel.id}`, channel, HOUR);
        return channel;
      }
    }
    throw new YouTubeError(`No channel found for "${input}". Try find_channels, or paste the @handle from the channel page.`, 'channelNotFound');
  }

  /** Newest-first video IDs from the uploads playlist (1 unit per 50). */
  async uploadIds(channel: Channel, max: number): Promise<string[]> {
    if (!channel.uploadsPlaylistId) return [];
    const ids: string[] = [];
    let pageToken = '';
    do {
      const params: Record<string, string> = { part: 'contentDetails', playlistId: channel.uploadsPlaylistId, maxResults: '50' };
      if (pageToken) params.pageToken = pageToken;
      let body: any;
      try {
        body = await this.cached('playlistItems', params, 30 * MIN);
      } catch (error) {
        if (error instanceof YouTubeError && error.reason === 'playlistNotFound') break;
        throw error;
      }
      ids.push(...(body.items ?? []).map((i: any) => i.contentDetails.videoId));
      pageToken = body.nextPageToken ?? '';
    } while (pageToken && ids.length < max);
    return ids.slice(0, max);
  }

  async search(params: Record<string, string | undefined>): Promise<{ ids: string[]; channelIds: string[]; nextPageToken: string | null }> {
    const clean: Record<string, string> = { part: 'snippet' };
    for (const [k, v] of Object.entries(params)) if (v) clean[k] = v;
    const body = await this.cached('search', clean, 12 * HOUR);
    const items: any[] = body.items ?? [];
    return {
      ids: items.map((i) => i.id?.videoId).filter(Boolean),
      channelIds: items.map((i) => i.id?.channelId).filter(Boolean),
      nextPageToken: body.nextPageToken ?? null,
    };
  }

  comments(videoId: string, order: 'relevance' | 'time', max: number, pageToken?: string): Promise<any> {
    const params: Record<string, string> = { part: 'snippet', videoId, order, maxResults: String(max), textFormat: 'plainText' };
    if (pageToken) params.pageToken = pageToken;
    return this.cached('commentThreads', params, 15 * MIN);
  }

  async mostPopular(regionCode: string, categoryId: string | undefined, max: number): Promise<Video[]> {
    const params: Record<string, string> = { part: 'snippet,statistics,contentDetails', chart: 'mostPopular', regionCode, maxResults: String(max) };
    if (categoryId) params.videoCategoryId = categoryId;
    const body = await this.cached('videos', params, HOUR);
    return (body.items ?? []).map(toVideo);
  }

  async categories(regionCode: string): Promise<{ id: string; title: string }[]> {
    const body = await this.cached('videoCategories', { part: 'snippet', regionCode }, 7 * 24 * HOUR);
    return (body.items ?? []).map((i: any) => ({ id: i.id, title: i.snippet.title }));
  }
}
