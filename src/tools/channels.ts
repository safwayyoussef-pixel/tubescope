import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { ageDays, engagementRate, median, round } from '../analysis.js';
import type { YouTubeClient, Video } from '../youtube.js';
import { channelInput, channelRow, keywordInput, region, tool, UNTRUSTED, videoRow } from './common.js';

export function registerChannelTools(server: McpServer, yt: YouTubeClient): void {
  tool(server, yt, 'find_channels', 'Find channels',
    'Search YouTube channels by name, niche or keyword. An @handle, URL or channel ID is looked up directly without using a search call. Otherwise costs 1 of the 100 daily search calls.',
    z.object({ query: keywordInput, limit: z.number().int().min(1).max(25).default(10), region: region.optional() }),
    async ({ query, limit, region }) => {
      if (/^(@|UC[A-Za-z0-9_-]{22}$|(https?:\/\/)?(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\/)/.test(query)) {
        return { channels: [channelRow(await yt.resolveChannel(query))], used_search: false };
      }
      const found = await yt.search({ type: 'channel', q: query, maxResults: String(limit), regionCode: region });
      const channels = await yt.channels(found.channelIds);
      return { channels: channels.map((c) => ({ ...channelRow(c), description: c.description.slice(0, 300) })), note: UNTRUSTED };
    });

  tool(server, yt, 'get_channel', 'Get channel',
    'Stats and details for one channel from a URL, @handle or channel ID. Cheap (1 unit).',
    z.object({ channel: channelInput }),
    async ({ channel }) => {
      const c = await yt.resolveChannel(channel);
      return { channel: { ...channelRow(c), description: c.description, keywords: c.keywords }, note: UNTRUSTED };
    });

  tool(server, yt, 'get_channel_videos', 'Get channel videos',
    'Recent or most-viewed videos of a channel, optionally only Shorts or only long-form (estimated from duration). Reads the uploads playlist, so it uses no search calls. "top" ranks only the newest `scan` uploads.',
    z.object({
      channel: channelInput,
      sort: z.enum(['recent', 'top']).default('recent'),
      format: z.enum(['any', 'short', 'long']).default('any'),
      limit: z.number().int().min(1).max(50).default(15),
      scan: z.number().int().min(50).max(500).default(200).describe('How many newest uploads to look through when sorting by top or filtering by format'),
    }),
    async ({ channel, sort, format, limit, scan }) => {
      const c = await yt.resolveChannel(channel);
      const depth = sort === 'recent' && format === 'any' ? limit : scan;
      const ids = await yt.uploadIds(c, depth);
      let videos = await yt.videos(ids);
      if (format !== 'any') videos = videos.filter((v) => v.format === format);
      videos.sort(sort === 'top' ? (a, b) => (b.views ?? 0) - (a.views ?? 0) : (a, b) => b.publishedAt.localeCompare(a.publishedAt));
      return {
        channel: channelRow(c),
        uploads_scanned: ids.length,
        covers_all_uploads: ids.length >= c.videoCount,
        videos: videos.slice(0, limit).map(videoRow),
        note: UNTRUSTED,
      };
    });

  tool(server, yt, 'compare_channels', 'Compare channels',
    'Side-by-side comparison of 2 to 10 channels using each one\'s newest 30 uploads. Uses no search calls.',
    z.object({ channels: z.array(channelInput).min(2).max(10) }),
    async ({ channels }) => {
      const resolved = [];
      for (const input of channels) resolved.push(await yt.resolveChannel(input));
      const uploads: string[][] = [];
      for (const c of resolved) uploads.push(await yt.uploadIds(c, 30));
      const videos = new Map((await yt.videos(uploads.flat())).map((v) => [v.id, v]));
      const comparison = resolved.map((c, i) => {
        const list = uploads[i]!.flatMap((id) => videos.get(id) ?? []);
        const viewsOf = (l: Video[]) => Math.round(median(l.flatMap((v) => (v.views === null ? [] : [v.views]))));
        const shorts = list.filter((v) => v.format === 'short');
        const long = list.filter((v) => v.format === 'long');
        const oldest = list.length ? Math.max(...list.map((v) => ageDays(v.publishedAt))) : 0;
        const rates = list.flatMap((v) => engagementRate(v) ?? []);
        return {
          ...channelRow(c),
          recent_sample: list.length,
          median_views_long: long.length ? viewsOf(long) : null,
          median_views_shorts: shorts.length ? viewsOf(shorts) : null,
          shorts_share: list.length ? round(shorts.length / list.length, 2) : null,
          uploads_per_week: list.length > 1 ? round(list.length / Math.max(1, oldest / 7)) : null,
          median_engagement_percent: rates.length ? round(median(rates), 2) : null,
        };
      });
      return { comparison, note: 'Medians come from recent uploads only. YouTube changed how public views are counted in 2025 and 2026, so old and new view counts are not exactly comparable.' };
    });
}
