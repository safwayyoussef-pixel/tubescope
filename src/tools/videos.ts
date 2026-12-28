import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { parseVideoRef } from '../parse.js';
import { YouTubeError, type YouTubeClient } from '../youtube.js';
import { keywordInput, region, tool, UNTRUSTED, videoInput, videoRow } from './common.js';

function requireVideoId(input: string): string {
  const id = parseVideoRef(input);
  if (!id) throw new YouTubeError(`"${input}" is not a YouTube video URL or ID.`, 'badVideo');
  return id;
}

const date = z.iso.date().describe('YYYY-MM-DD');
const CATEGORY_ALIASES: Record<string, string> = { music: '10', gaming: '20', movies: '1', film: '1' };

export function registerVideoTools(server: McpServer, yt: YouTubeClient): void {
  tool(server, yt, 'get_video', 'Get video',
    'Views, likes, comment count, tags, description and duration for one video.',
    z.object({ video: videoInput }),
    async ({ video }) => {
      const [v] = await yt.videos([requireVideoId(video)]);
      if (!v) throw new YouTubeError('That video was not found. It may be private or deleted.', 'videoNotFound');
      return { video: { ...videoRow(v), tags: v.tags, category_id: v.categoryId, description: v.description }, note: UNTRUSTED };
    });

  tool(server, yt, 'search_videos', 'Search videos',
    'Search videos with date, length, region and sort filters. Costs 1 of the 100 daily search calls per page. For one channel\'s videos use get_channel_videos instead.',
    z.object({
      query: keywordInput,
      published_after: date.optional(),
      published_before: date.optional(),
      length: z.enum(['any', 'shorts', 'under_4_min', '4_to_20_min', 'over_20_min']).default('any'),
      region: region.optional(),
      language: z.string().regex(/^[a-z]{2}$/).optional().describe('Preferred language, e.g. en'),
      sort: z.enum(['relevance', 'date', 'views', 'rating']).default('relevance'),
      limit: z.number().int().min(1).max(50).default(15).describe('Results per page. With length "shorts", every Short found on the page is returned'),
      page_token: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/).optional(),
    }),
    async (a) => {
      const duration = { any: undefined, shorts: 'short', under_4_min: 'short', '4_to_20_min': 'medium', over_20_min: 'long' }[a.length];
      const found = await yt.search({
        type: 'video',
        q: a.query,
        order: a.sort === 'views' ? 'viewCount' : a.sort,
        publishedAfter: a.published_after && `${a.published_after}T00:00:00Z`,
        publishedBefore: a.published_before && `${a.published_before}T23:59:59Z`,
        videoDuration: duration,
        regionCode: a.region,
        relevanceLanguage: a.language,
        maxResults: a.length === 'shorts' ? '50' : String(a.limit),
        pageToken: a.page_token,
      });
      let videos = await yt.videos(found.ids);
      if (a.length === 'shorts') videos = videos.filter((v) => v.format === 'short');
      // The next page token skips this whole page, so cutting Shorts to `limit` would lose the rest for good.
      if (a.length !== 'shorts') videos = videos.slice(0, a.limit);
      return { videos: videos.map(videoRow), next_page_token: found.nextPageToken, note: UNTRUSTED };
    });

  tool(server, yt, 'get_comments', 'Get comments',
    'Top or newest top-level comments on a video. "top" is YouTube\'s own relevance ranking.',
    z.object({
      video: videoInput,
      order: z.enum(['top', 'newest']).default('top'),
      limit: z.number().int().min(1).max(100).default(30),
      page_token: z.string().regex(/^[A-Za-z0-9_=-]{1,1000}$/).optional(),
    }),
    async ({ video, order, limit, page_token }) => {
      const id = requireVideoId(video);
      let body: any;
      try {
        body = await yt.comments(id, order === 'top' ? 'relevance' : 'time', limit, page_token);
      } catch (error) {
        if (error instanceof YouTubeError && error.reason === 'commentsDisabled') return { video_id: id, comments_disabled: true, comments: [] };
        throw error;
      }
      const comments = (body.items ?? []).map((i: any) => {
        const c = i.snippet.topLevelComment.snippet;
        return { author: c.authorDisplayName, text: c.textDisplay, likes: c.likeCount, replies: i.snippet.totalReplyCount, published: c.publishedAt };
      });
      return { video_id: id, comments, next_page_token: body.nextPageToken ?? null, note: UNTRUSTED };
    });

  tool(server, yt, 'trending_videos', 'Trending videos',
    'YouTube\'s "most popular" chart for a country. Since July 2025 the API chart only covers Trending Music, Movies and Gaming; there is no all-topics trending list. category may be music, gaming, movies or a numeric category ID, and many IDs have no chart.',
    z.object({
      country: region.default('US'),
      category: z.string().trim().min(1).max(40).optional(),
      limit: z.number().int().min(1).max(50).default(20),
    }),
    async ({ country, category, limit }) => {
      let categoryId: string | undefined;
      if (category) {
        categoryId = /^\d{1,3}$/.test(category) ? category : CATEGORY_ALIASES[category.toLowerCase()];
        if (!categoryId) categoryId = (await yt.categories(country)).find((c) => c.title.toLowerCase() === category.toLowerCase())?.id;
        if (!categoryId) throw new YouTubeError(`Unknown category "${category}". Try music, gaming or movies.`, 'badCategory');
      }
      try {
        const videos = await yt.mostPopular(country, categoryId, limit);
        return { country, category_id: categoryId ?? null, videos: videos.map(videoRow), note: `Chart covers Music, Movies and Gaming only. ${UNTRUSTED}` };
      } catch (error) {
        if (error instanceof YouTubeError && ['videoChartNotFound', 'notFound'].includes(error.reason)) {
          throw new YouTubeError(`YouTube has no chart for that category in ${country}. Try music, gaming, movies or no category.`, 'videoChartNotFound');
        }
        throw error;
      }
    });
}
