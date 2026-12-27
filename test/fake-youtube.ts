/** In-memory stand-in for the YouTube Data API, shaped like its documented responses. */
export const CHANNELS = ['A', 'B', 'C'].map((letter) => ({
  id: `UC${letter.repeat(22)}`,
  uploads: `UU${letter.repeat(22)}`,
  handle: `@chan${letter.toLowerCase()}`,
  letter,
}));

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
export const videoId = (letter: string, n: number) => `${letter}vid${String(n).padStart(7, '0')}`;

/** 60 uploads per channel. #3 is a long-form outlier, every 4th is a Short. */
export const VIDEOS = CHANNELS.flatMap((c) =>
  Array.from({ length: 60 }, (_, n) => ({
    id: videoId(c.letter, n),
    snippet: {
      channelId: c.id,
      channelTitle: `Channel ${c.letter}`,
      title: n === 3 ? 'Sourdough Bread: 7 Mistakes (Fix Them)' : `Sourdough bread recipe part ${n}`,
      description: 'How to bake sourdough #bread #baking',
      publishedAt: daysAgo(n * 3 + 3),
      tags: ['sourdough', 'bread'],
      categoryId: '26',
    },
    statistics: { viewCount: String(n === 3 ? 50_000 : 1_000 + n), likeCount: '100', commentCount: '10' },
    contentDetails: { duration: n % 4 === 0 && n !== 3 ? 'PT45S' : 'PT10M5S' },
  })),
);

export function fakeYouTube() {
  const calls: { endpoint: string; params: Record<string, string> }[] = [];
  const fail = (status: number, reason: string) => Response.json({ error: { message: reason, errors: [{ reason }] } }, { status });

  const impl = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    const endpoint = url.pathname.split('/').pop()!;
    const p = Object.fromEntries(url.searchParams);
    calls.push({ endpoint, params: p });
    if (url.searchParams.has('key')) throw new Error('API key leaked into URL');
    if (!new Headers(init?.headers).get('x-goog-api-key')) return fail(400, 'keyMissing');
    const ids = p.id?.split(',') ?? [];
    if (ids.length > 50 || Number(p.maxResults ?? 0) > 100) return fail(400, 'invalidFilters');

    if (endpoint === 'channels') {
      const found = CHANNELS.filter((c) => (p.id ? ids.includes(c.id) : c.handle === p.forHandle?.toLowerCase()));
      return Response.json({
        items: found.map((c) => ({
          id: c.id,
          snippet: { title: `Channel ${c.letter}`, customUrl: c.handle, description: 'Bread', publishedAt: daysAgo(900), country: 'US' },
          statistics: { subscriberCount: '5000', viewCount: '900000', videoCount: '60' },
          contentDetails: { relatedPlaylists: { uploads: c.uploads } },
        })),
      });
    }
    if (endpoint === 'playlistItems') {
      const channel = CHANNELS.find((c) => c.uploads === p.playlistId);
      if (!channel) return fail(404, 'playlistNotFound');
      const all = VIDEOS.filter((v) => v.snippet.channelId === channel.id);
      const start = Number(p.pageToken ?? 0);
      const size = Number(p.maxResults);
      return Response.json({
        items: all.slice(start, start + size).map((v) => ({ contentDetails: { videoId: v.id } })),
        nextPageToken: start + size < all.length ? String(start + size) : undefined,
      });
    }
    if (endpoint === 'videos') {
      const items = p.chart ? VIDEOS.slice(0, Number(p.maxResults)) : VIDEOS.filter((v) => ids.includes(v.id));
      return Response.json({ items });
    }
    if (endpoint === 'search') {
      if (p.q === 'exhaust') return fail(403, 'quotaExceeded');
      if (p.type === 'channel') return Response.json({ items: CHANNELS.map((c) => ({ id: { channelId: c.id } })) });
      const matching = VIDEOS.filter((v) => p.videoDuration !== 'medium' || v.contentDetails.duration === 'PT10M5S');
      const picked = CHANNELS.flatMap((c) => matching.filter((v) => v.snippet.channelId === c.id).slice(0, 16));
      return Response.json({ items: picked.map((v) => ({ id: { videoId: v.id } })) });
    }
    if (endpoint === 'commentThreads') {
      if (p.videoId === videoId('A', 1)) return fail(403, 'commentsDisabled');
      return Response.json({
        items: [{ snippet: { totalReplyCount: 2, topLevelComment: { snippet: { authorDisplayName: '@viewer', textDisplay: 'Great bake', likeCount: 5, publishedAt: daysAgo(1) } } } }],
      });
    }
    if (endpoint === 'videoCategories') return Response.json({ items: [{ id: '26', snippet: { title: 'Howto & Style' } }] });
    return fail(404, 'unknownEndpoint');
  }) as typeof fetch;

  return { impl, calls };
}
