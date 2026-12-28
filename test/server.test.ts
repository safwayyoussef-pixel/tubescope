import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { TtlCache } from '../src/cache.js';
import { loadConfig } from '../src/config.js';
import { createHttpServer } from '../src/http.js';
import { QuotaTracker } from '../src/quota.js';
import { YouTubeClient } from '../src/youtube.js';
import { CHANNELS, fakeYouTube, videoId } from './fake-youtube.js';

const TOKEN = 't'.repeat(40);
const fake = fakeYouTube();
const quota = new QuotaTracker({ search: 100, general: 10_000 });
const yt = new YouTubeClient('test-key', quota, new TtlCache(), fake.impl);
const server = createHttpServer(loadConfig({ YOUTUBE_API_KEY: 'test-key', MCP_AUTH_TOKEN: TOKEN }), yt);
let base = '';
const client = new Client({ name: 'test', version: '1.0.0' });

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/${TOKEN}`)));
});
after(async () => {
  await client.close();
  server.closeAllConnections();
  server.close();
});

async function call(name: string, args: Record<string, unknown> = {}): Promise<any> {
  const result: any = await client.callTool({ name, arguments: args });
  const text = result.content[0].text;
  assert.ok(!result.isError, `${name}: ${text}`);
  return JSON.parse(text);
}
async function callError(name: string, args: Record<string, unknown>): Promise<string> {
  const result: any = await client.callTool({ name, arguments: args });
  assert.equal(result.isError, true, `${name} should fail`);
  return result.content[0].text;
}

test('lists all tools as read-only', async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    'compare_channels', 'find_channels', 'find_outliers', 'get_channel', 'get_channel_videos', 'get_comments', 'get_title_brief',
    'get_video', 'keyword_research', 'quota_status', 'score_title', 'search_videos', 'trending_videos',
  ]);
  assert.ok(tools.every((t) => t.annotations?.readOnlyHint === true));
  assert.match(tools.find((t) => t.name === 'get_title_brief')!.description!, /exactly 5 original titles and 1 description/);
});

test('channel tools use no search calls', async () => {
  const before = quota.status().search_calls.used;
  assert.equal((await call('get_channel', { channel: '@chana' })).channel.id, CHANNELS[0]!.id);
  assert.equal((await call('get_channel', { channel: `https://youtube.com/channel/${CHANNELS[1]!.id}` })).channel.title, 'Channel B');
  const top = await call('get_channel_videos', { channel: '@chana', sort: 'top', format: 'long', limit: 3 });
  assert.equal(top.videos[0].views, 50_000);
  assert.equal(top.covers_all_uploads, true);
  const shorts = await call('get_channel_videos', { channel: '@chana', format: 'short' });
  assert.ok(shorts.videos.every((v: any) => v.format_estimate === 'short'));
  const compared = await call('compare_channels', { channels: ['@chana', '@chanb'] });
  assert.equal(compared.comparison.length, 2);
  assert.equal(compared.comparison[0].recent_sample, 30);
  const outliers = await call('find_outliers', { channels: ['@chana', '@chanc'] });
  assert.equal(outliers.outliers.length, 2);
  assert.equal(outliers.outliers[0].id.slice(1), videoId('A', 3).slice(1));
  assert.equal((await call('find_channels', { query: '@chanc' })).used_search, false);
  assert.equal((await call('find_channels', { query: 'https://m.youtube.com/@chanc' })).used_search, false);
  assert.equal(quota.status().search_calls.used, before);
});

test('video, comment and trending tools', async () => {
  const one = await call('get_video', { video: `https://youtu.be/${videoId('B', 3)}` });
  assert.deepEqual(one.video.tags, ['sourdough', 'bread']);
  assert.equal(one.video.duration_seconds, 605);
  assert.equal((await call('get_comments', { video: videoId('A', 2), order: 'newest' })).comments[0].text, 'Great bake');
  assert.equal(fake.calls.at(-1)!.params.order, 'time');
  assert.equal((await call('get_comments', { video: videoId('A', 1) })).comments_disabled, true);
  const trending = await call('trending_videos', { country: 'gb', category: 'gaming', limit: 5 });
  assert.equal(trending.videos.length, 5);
  assert.equal(fake.calls.at(-1)!.params.videoCategoryId, '20');
  assert.equal(fake.calls.at(-1)!.params.regionCode, 'GB');
});

test('search tools, caching and batching', async () => {
  const start = quota.status().search_calls.used;
  const args = { query: 'sourdough', published_after: '2026-01-01', sort: 'views', region: 'US' };
  assert.equal((await call('search_videos', args)).videos.length, 15);
  await call('search_videos', args);
  assert.equal(quota.status().search_calls.used, start + 1, 'repeat search is cached');
  assert.equal((await call('find_channels', { query: 'bread baking' })).channels.length, 3);
  assert.ok((await call('search_videos', { query: 'sourdough', length: 'shorts', limit: 2 })).videos.length > 2, 'no Shorts are dropped from a page');

  const research = await call('keyword_research', { keyword: 'Sourdough Bread' });
  for (const key of ['competition_score_estimate', 'demand_signal_estimate', 'opportunity_score_estimate']) {
    assert.ok(research[key] >= 0 && research[key] <= 100, key);
  }
  const used = quota.status().search_calls.used;
  const scored = await call('score_title', { title: 'Sourdough bread mistakes: 7 fixes', keyword: 'sourdough bread' });
  assert.ok(scored.score_estimate > 0);
  assert.equal(quota.status().search_calls.used, used, 'score_title reuses the keyword search');
  assert.equal((await call('find_outliers', { query: 'sourdough bread' })).outliers.length, 3);
  assert.ok(fake.calls.every((c) => !c.params.id || c.params.id.split(',').length <= 50));
});

test('title brief returns research and writing instructions', async () => {
  for (const [format, goal] of [['long', 'views'], ['short', 'subscribers'], ['long', 'search']] as const) {
    const brief = await call('get_title_brief', { topic: 'sourdough bread', format, goal });
    assert.match(brief.writing_instructions, /exactly 5 original titles and 1 description/);
    assert.match(brief.writing_instructions, new RegExp(`Goal: ${goal.toUpperCase()}`));
    assert.ok(brief.top_videos.length > 0 && brief.patterns.common_tags.length > 0);
    if (format === 'long') assert.ok(brief.outliers.length > 0);
  }
});

test('bad input and API failures are reported safely', async () => {
  assert.match(await callError('get_video', { video: 'not a video' }), /not a YouTube video/);
  assert.match(await callError('get_channel', { channel: '@nobody' }), /No channel found/);
  assert.match(await callError('find_outliers', {}), /exactly one/);
  assert.match(await callError('search_videos', { query: 'ok', region: 'USA' }), /2-letter/);
  assert.match(await callError('search_videos', { query: 'ok', limit: 500 }), /limit/);
  assert.match(await callError('search_videos', { query: 'exhaust' }), /quota is used up/);
  assert.equal((await call('quota_status')).search_calls.remaining, 0);
  const count = fake.calls.length;
  assert.match(await callError('keyword_research', { keyword: 'something new' }), /used up/);
  assert.equal(fake.calls.length, count, 'no request once quota is gone');
});

const post = (path: string, headers: Record<string, string> = {}, body = '') =>
  fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body });
const init = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '1' } } });

test('accepts older clients by URL secret or bearer header', async () => {
  for (const response of [await post(`/mcp/${TOKEN}`, {}, init), await post('/mcp', { authorization: `Bearer ${TOKEN}` }, init)]) {
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.match(text, /"name":"tubescope"/);
    assert.match(text, /"protocolVersion":"2025-06-18"/);
  }
});

test('newest protocol revision works too', async () => {
  const modern = new Client({ name: 'modern', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
  await modern.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/${TOKEN}`)));
  assert.equal((await modern.listTools()).tools.length, 13);
  await modern.close();
});

test('rejects missing tokens, bad origins, big and broken bodies', async () => {
  assert.equal((await fetch(`${base}/health`)).status, 200);
  assert.equal((await post('/mcp', {}, init)).status, 401);
  assert.equal((await post('/mcp/wrong', {}, init)).status, 401);
  assert.equal((await post('/mcp', { authorization: 'Bearer nope' }, init)).status, 401);
  assert.equal((await fetch(`${base}/.well-known/oauth-protected-resource`)).status, 404);
  assert.equal((await post(`/mcp/${TOKEN}`, { origin: 'https://evil.example' }, init)).status, 403);
  assert.equal((await post(`/mcp/${TOKEN}`, {}, 'x'.repeat(300_000))).status, 413);
  assert.equal((await post(`/mcp/${TOKEN}`, {}, '{oops')).status, 400);
  let status = 0;
  for (let i = 0; i < 25; i++) status = (await post('/mcp/guess', {}, init)).status;
  assert.equal(status, 429);
  assert.equal((await post(`/mcp/${TOKEN}`, {}, init)).status, 200, 'the real token still works');
});

test('serves the logo as a favicon without a token', async () => {
  for (const [path, type] of [['/', 'text/html'], ['/favicon.ico', 'image/x-icon'], ['/favicon.png', 'image/png']] as const) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    assert.ok(res.headers.get('content-type')!.startsWith(type), path);
  }
});
