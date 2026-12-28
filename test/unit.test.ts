import assert from 'node:assert/strict';
import { test } from 'node:test';
import { containsPhrase, findOutliers, median, scoreTitle, titlePatterns } from '../src/analysis.js';
import { TtlCache } from '../src/cache.js';
import { loadConfig } from '../src/config.js';
import { parseChannelRef, parseDuration, parseVideoRef } from '../src/parse.js';
import { nextReset, QuotaTracker } from '../src/quota.js';
import { classify, type Video } from '../src/youtube.js';

test('video references', () => {
  const id = 'dQw4w9WgXcQ';
  for (const ref of [id, `https://youtu.be/${id}?si=x`, `https://www.youtube.com/watch?v=${id}&t=3`, `youtube.com/shorts/${id}`, `https://m.youtube.com/live/${id}`]) {
    assert.equal(parseVideoRef(ref), id, ref);
  }
  for (const bad of ['', 'hello', `https://evil.com/watch?v=${id}`, `https://youtube.com.evil.com/watch?v=${id}`]) assert.equal(parseVideoRef(bad), null, bad);
});

test('channel references', () => {
  const id = `UC${'x'.repeat(22)}`;
  assert.deepEqual(parseChannelRef(id), { type: 'id', value: id });
  assert.deepEqual(parseChannelRef(`https://youtube.com/channel/${id}`), { type: 'id', value: id });
  assert.deepEqual(parseChannelRef('@MrBeast'), { type: 'handle', value: '@MrBeast' });
  assert.deepEqual(parseChannelRef('https://www.youtube.com/@MrBeast/videos'), { type: 'handle', value: '@MrBeast' });
  assert.deepEqual(parseChannelRef('youtube.com/user/abc'), { type: 'username', value: 'abc' });
  assert.equal(parseChannelRef('two words here'), null);
  assert.equal(parseChannelRef('https://youtube.com/watch?v=abc'), null);
  assert.equal(parseChannelRef('https://youtube.com/@%E0%A4%A'), null);
});

test('durations and Shorts estimate', () => {
  assert.equal(parseDuration('PT1H2M3S'), 3723);
  assert.equal(parseDuration('P1DT1S'), 86401);
  assert.equal(parseDuration('P0D'), 0);
  assert.equal(classify(170, '2026-01-01T00:00:00Z'), 'short');
  assert.equal(classify(170, '2024-01-01T00:00:00Z'), 'long');
  assert.equal(classify(181, '2026-01-01T00:00:00Z'), 'long');
  assert.equal(classify(0, '2026-01-01T00:00:00Z'), 'live_or_upcoming');
});

test('quota limits, buckets and Pacific-midnight reset', () => {
  let now = new Date('2026-12-27T07:00:00Z'); // 26 Dec, 23:00 Pacific
  const q = new QuotaTracker({ search: 2, general: 5 }, () => now);
  q.spend('search');
  q.spend('search');
  assert.throws(() => q.spend('search'), /used up/);
  q.spend('general');
  assert.equal(q.status().other_units.remaining, 4);
  assert.equal(q.status().resets_at, '2026-12-27T08:00:00.000Z');
  now = new Date('2026-12-27T08:00:01Z');
  assert.equal(q.status().search_calls.remaining, 2);
  assert.equal(nextReset(new Date('2027-07-01T12:00:00Z')).toISOString(), '2027-07-02T07:00:00.000Z');
});

test('cache expires and shares in-flight loads', async () => {
  let t = 0;
  let loads = 0;
  const cache = new TtlCache(2, () => t);
  const load = async () => ++loads;
  const [a, b] = await Promise.all([cache.getOrLoad('k', 100, load), cache.getOrLoad('k', 100, load)]);
  assert.deepEqual([a, b, loads], [1, 1, 1]);
  t = 101;
  assert.equal(await cache.getOrLoad('k', 100, load), 2);
  cache.set('x', 1, 100);
  cache.set('y', 1, 100);
  assert.equal(cache.get('k'), undefined, 'oldest entry evicted');
  await assert.rejects(cache.getOrLoad('bad', 100, async () => { throw new Error('boom'); }));
  assert.equal(await cache.getOrLoad('bad', 100, async () => 'ok'), 'ok', 'failures are not cached');
});

const video = (id: string, views: number, over: Partial<Video> = {}): Video => ({
  id, url: '', title: `Video ${id}`, channelId: 'c', channelTitle: 'C', publishedAt: new Date(Date.now() - 30 * 86_400_000).toISOString(),
  durationSeconds: 600, format: 'long', views, likes: 1, comments: 0, tags: [], categoryId: '', description: '', ...over,
});

test('outliers use the median of the same format', () => {
  const history = [1, 2, 3, 4, 5].map((n) => video(`h${n}`, 100));
  const shorts = [1, 2, 3, 4, 5].map((n) => video(`s${n}`, 100_000, { format: 'short' }));
  const hit = video('hit', 900);
  const [o] = findOutliers([hit], [...history, ...shorts, hit], 3);
  assert.equal(o?.multiplier, 9);
  assert.equal(o?.sampleSize, 5);
  assert.equal(findOutliers([hit], history.slice(0, 4), 3).length, 0, 'too small a sample');
  assert.equal(median([4, 1, 3, 2]), 2.5);
});

test('title scoring and patterns', () => {
  assert.equal(containsPhrase('Best Sourdough Bread!', 'sourdough bread'), true);
  assert.equal(containsPhrase('Sourdoughs', 'sourdough'), false);
  const top = ['7 sourdough bread mistakes', '5 sourdough bread tips', 'Easy sourdough bread'].map((title, i) => video(String(i), 10, { title }));
  const good = scoreTitle('Sourdough bread: 3 mistakes to stop', 'sourdough bread', top);
  const bad = scoreTitle('MY DAY!!!', 'sourdough bread', top);
  assert.ok(good.score_estimate > bad.score_estimate + 30);
  assert.ok(good.score_estimate <= 100 && bad.score_estimate >= 0);
  assert.equal(titlePatterns(top).share_with_number, 0.67);
  assert.equal(scoreTitle('Start here if you want to learn about art', 'art', top).breakdown.keyword, '25/30', 'late keyword is not matched inside "Start"');
  assert.equal(titlePatterns([]).median_title_characters, 0);
});

test('configuration is validated', () => {
  const token = 'a'.repeat(32);
  assert.throws(() => loadConfig({ MCP_AUTH_TOKEN: token }), /YOUTUBE_API_KEY/);
  assert.throws(() => loadConfig({ YOUTUBE_API_KEY: 'k', MCP_AUTH_TOKEN: 'short' }), /32/);
  assert.throws(() => loadConfig({ YOUTUBE_API_KEY: 'k', MCP_AUTH_TOKEN: 'a/'.repeat(20) }), /letters/);
  assert.equal(loadConfig({ YOUTUBE_API_KEY: 'k', MCP_AUTH_TOKEN: token, PORT: '8080' }).port, 8080);
});
