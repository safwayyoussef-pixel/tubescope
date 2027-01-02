import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { TtlCache } from '../src/cache.js';
import { ExternalError, Extras } from '../src/extras.js';
import { QuotaTracker } from '../src/quota.js';
import { buildServer } from '../src/server.js';
import { YouTubeClient } from '../src/youtube.js';

const requests: { url: string; headers: Record<string, string>; body: any }[] = [];
const fake = (async (url: any, init: any) => {
  requests.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
  const body = String(url).includes('tavily')
    ? { results: [{ title: 'A', url: 'https://example.com', content: 'x'.repeat(900) }] }
    : { candidates: [{ content: { parts: [{ text: 'hidden', thought: true }, { text: 'Three ideas' }] } }] };
  return new Response(JSON.stringify(body), { status: 200 });
}) as typeof fetch;

test('web search sends the key in a header, trims text, caches and caps', async () => {
  const x = new Extras({ tavilyApiKey: 'tk', webSearchDailyLimit: 1 }, fake);
  const first = await x.webSearch('Roblox trend', 3, 'general');
  assert.equal(first[0]!.snippet.length, 600);
  assert.equal(requests.at(-1)!.headers.authorization, 'Bearer tk');
  assert.deepEqual(requests.at(-1)!.body, { query: 'Roblox trend', topic: 'general', max_results: 3, search_depth: 'basic' });
  await x.webSearch('roblox trend', 3, 'general');
  assert.equal(requests.length, 1);
  await assert.rejects(x.webSearch('other', 3, 'general'), /Daily limit/);
});

test('gemini returns only the answer text and explains a bad key', async () => {
  const x = new Extras({ geminiApiKey: 'gk' }, fake);
  assert.deepEqual(await x.askGemini('ideas please'), { model: 'gemini-3.8-flash', answer: 'Three ideas' });
  assert.equal(requests.at(-1)!.headers['x-goog-api-key'], 'gk');
  assert.ok(!requests.at(-1)!.url.includes('gk'));
  assert.equal(requests.at(-1)!.body.generationConfig.thinkingConfig.thinkingLevel, 'low');
  const bad = new Extras({ geminiApiKey: 'gk' }, (async () => new Response('', { status: 403 })) as typeof fetch);
  await assert.rejects(bad.askGemini('hi there'), (e: Error) => e instanceof ExternalError && /rejected the API key/.test(e.message));
  const invalid = new Extras({ geminiApiKey: 'gk' }, (async () => new Response('{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}', { status: 400 })) as typeof fetch);
  await assert.rejects(invalid.askGemini('hi there'), /rejected the API key/);
  const slow = new Extras({ geminiApiKey: 'gk' }, (async () => { throw new DOMException('timed out', 'TimeoutError'); }) as typeof fetch);
  await assert.rejects(slow.askGemini('hi there'), /took too long/);
});

async function toolNames(extras: Extras): Promise<string[]> {
  const server = buildServer(new YouTubeClient('k', new QuotaTracker({ search: 100, general: 10_000 }), new TtlCache()), extras);
  const client = new Client({ name: 't', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const names = (await client.listTools()).tools.map((t) => t.name);
  await client.close();
  return names;
}

test('new tools appear only when their key is set', async () => {
  const none = await toolNames(new Extras({}));
  assert.ok(!none.includes('web_search') && !none.includes('ask_gemini'));
  const both = await toolNames(new Extras({ tavilyApiKey: 'a', geminiApiKey: 'b' }));
  assert.ok(both.includes('web_search') && both.includes('ask_gemini'));
  assert.equal(both.length, none.length + 2);
});
