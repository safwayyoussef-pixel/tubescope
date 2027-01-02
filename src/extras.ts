/** Optional web search (Tavily) and second-opinion AI (Gemini). Each is on only when its key is set. */
import { TtlCache } from './cache.js';

export class ExternalError extends Error {}

export interface ExtraKeys {
  tavilyApiKey?: string;
  geminiApiKey?: string;
  geminiModel?: string;
  webSearchDailyLimit?: number;
  geminiDailyLimit?: number;
}

export interface WebResult { title: string; url: string; snippet: string }

export class Extras {
  private day = '';
  private used = { web: 0, gemini: 0 };
  private cache = new TtlCache(500);

  constructor(readonly keys: ExtraKeys, private fetchImpl: typeof fetch = fetch, private now: () => number = Date.now) {}

  get hasWebSearch(): boolean { return Boolean(this.keys.tavilyApiKey); }
  get hasGemini(): boolean { return Boolean(this.keys.geminiApiKey); }

  /** Daily caps (UTC day, counted since the last restart) so a chatty AI cannot burn the monthly allowance. */
  private spend(kind: 'web' | 'gemini', limit: number): void {
    const today = new Date(this.now()).toISOString().slice(0, 10);
    if (today !== this.day) {
      this.day = today;
      this.used = { web: 0, gemini: 0 };
    }
    if (this.used[kind] >= limit) throw new ExternalError(`Daily limit of ${limit} ${kind === 'web' ? 'web searches' : 'Gemini requests'} reached. Try again tomorrow.`);
    this.used[kind]++;
  }

  private async post(service: string, url: string, headers: Record<string, string>, body: unknown, timeoutMs = 60_000): Promise<any> {
    let response: Response;
    try {
      response = await this.fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      const slow = (error as Error)?.name === 'TimeoutError';
      console.error(`${service} request failed: ${slow ? 'timed out' : 'network error'}`);
      if (slow) throw new ExternalError(`${service} took too long to answer. Try again with a shorter request.`);
      throw new ExternalError(`Could not reach ${service}. Try again.`);
    }
    if (!response.ok) console.error(`${service} returned HTTP ${response.status}`);
    // Google reports a wrong key as 400, not 401.
    const badKey = response.status === 400 && (await response.text().catch(() => '')).includes('API_KEY_INVALID');
    if (badKey || response.status === 401 || response.status === 403) throw new ExternalError(`${service} rejected the API key. Check the variable in Railway.`);
    if (response.status === 429 || response.status === 432 || response.status === 433) throw new ExternalError(`${service} says the usage limit is reached.`);
    if (response.status === 404 && service === 'Gemini') throw new ExternalError('Gemini model not found. Set the GEMINI_MODEL variable to a current model name.');
    if (!response.ok) throw new ExternalError(`${service} returned error ${response.status}.`);
    try {
      return await response.json();
    } catch {
      throw new ExternalError(`${service} sent an unreadable reply.`);
    }
  }

  async webSearch(query: string, maxResults: number, topic: 'general' | 'news'): Promise<WebResult[]> {
    return this.cache.getOrLoad(`web|${topic}|${maxResults}|${query.toLowerCase()}`, 6 * 3_600_000, async () => {
      this.spend('web', this.keys.webSearchDailyLimit ?? 30);
      const data = await this.post('Tavily', 'https://api.tavily.com/search', { authorization: `Bearer ${this.keys.tavilyApiKey}` }, { query, topic, max_results: maxResults, search_depth: 'basic' });
      return (Array.isArray(data?.results) ? data.results : []).slice(0, maxResults).map((r: any) => ({
        title: String(r?.title ?? ''),
        url: String(r?.url ?? ''),
        snippet: String(r?.content ?? '').slice(0, 600),
      }));
    });
  }

  async askGemini(prompt: string): Promise<{ model: string; answer: string }> {
    const model = this.keys.geminiModel || 'gemini-3.8-flash';
    this.spend('gemini', this.keys.geminiDailyLimit ?? 50);
    // Deep thinking can outlast the 60 seconds AI apps wait for a tool, so keep it low.
    const generationConfig = /^gemini-3/.test(model) ? { thinkingConfig: { thinkingLevel: 'low' } } : undefined;
    const data = await this.post('Gemini', `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, { 'x-goog-api-key': this.keys.geminiApiKey! }, { contents: [{ parts: [{ text: prompt }] }], generationConfig }, 50_000);
    const parts: any[] = data?.candidates?.[0]?.content?.parts ?? [];
    const answer = parts.filter((p) => !p?.thought).map((p) => String(p?.text ?? '')).join('').trim();
    if (!answer) throw new ExternalError('Gemini returned no text, possibly because it blocked the request.');
    return { model, answer: answer.slice(0, 12_000) };
  }
}
