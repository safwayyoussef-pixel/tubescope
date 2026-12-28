import type { Channel, Video } from './youtube.js';

const DAY = 86_400_000;
const STOPWORDS = new Set('a an and are as at be but by for from how i if in into is it its my of on or our so that the their this to was we what when why will with you your vs'.split(' '));

export const clamp = (n: number, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, n));
export const round = (n: number, places = 1) => Math.round(n * 10 ** places) / 10 ** places;

export function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** 0 at `floor` or below, 100 at `ceiling` or above, logarithmic between. */
export function logScore(value: number, floor: number, ceiling: number): number {
  if (value <= floor) return 0;
  return clamp((100 * Math.log(value / floor)) / Math.log(ceiling / floor));
}

export const ageDays = (iso: string, now = Date.now()) => Math.max(0, (now - Date.parse(iso)) / DAY);

export function engagementRate(v: Video): number | null {
  if (!v.views || v.likes === null) return null;
  return round((100 * (v.likes + (v.comments ?? 0))) / v.views, 2);
}

export function words(text: string): string[] {
  return text.toLowerCase().normalize('NFKC').match(/[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}]+)*/gu) ?? [];
}

export interface Outlier {
  video: Video;
  multiplier: number;
  channelMedianViews: number;
  sampleSize: number;
}

/**
 * Compare candidates with the median of their channel's other videos of the same format.
 * Videos under 48 hours old are left out of the median because they are still collecting views.
 */
export function findOutliers(candidates: Video[], history: Video[], minMultiplier: number, now = Date.now()): Outlier[] {
  const found: Outlier[] = [];
  for (const video of candidates) {
    if (video.views === null || video.format === 'live_or_upcoming') continue;
    const sample = history.filter(
      (h) => h.channelId === video.channelId && h.id !== video.id && h.format === video.format && h.views !== null && ageDays(h.publishedAt, now) >= 2,
    );
    if (sample.length < 5) continue;
    const mid = median(sample.map((h) => h.views!));
    if (mid <= 0) continue;
    const multiplier = video.views / mid;
    if (multiplier >= minMultiplier) found.push({ video, multiplier: round(multiplier), channelMedianViews: Math.round(mid), sampleSize: sample.length });
  }
  return found.sort((a, b) => b.multiplier - a.multiplier);
}

export function containsPhrase(title: string, keyword: string): boolean {
  const k = words(keyword).join(' ');
  return k !== '' && ` ${words(title).join(' ')} `.includes(` ${k} `);
}

export function keywordMetrics(keyword: string, videos: Video[], channels: Channel[], now = Date.now()) {
  const byId = new Map(channels.map((c) => [c.id, c]));
  const views = videos.flatMap((v) => (v.views === null ? [] : [v.views]));
  const perDay = videos.flatMap((v) => (v.views === null ? [] : [v.views / Math.max(1, ageDays(v.publishedAt, now))]));
  const subs = videos.flatMap((v) => {
    const s = byId.get(v.channelId)?.subscribers;
    return s === null || s === undefined ? [] : [s];
  });
  const share = (n: number, total: number) => (total ? n / total : 0);
  const inTitle = share(videos.filter((v) => containsPhrase(v.title, keyword)).length, videos.length);
  const recent = share(videos.filter((v) => ageDays(v.publishedAt, now) <= 90).length, videos.length);
  const small = share(subs.filter((s) => s < 10_000).length, subs.length);

  const competition = Math.round(
    0.45 * logScore(median(subs), 1_000, 10_000_000) + 0.2 * logScore(median(views), 1_000, 10_000_000) + 20 * inTitle + 15 * recent,
  );
  const demand = Math.round(logScore(median(perDay), 1, 100_000));
  const opportunity = Math.round(clamp(0.5 * demand + 0.3 * (100 - competition) + 0.2 * 100 * small));
  return {
    competition_score_estimate: competition,
    demand_signal_estimate: demand,
    opportunity_score_estimate: opportunity,
    inputs: {
      videos_analyzed: videos.length,
      median_views: Math.round(median(views)),
      median_views_per_day: Math.round(median(perDay)),
      median_channel_subscribers: Math.round(median(subs)),
      share_with_exact_keyword_in_title: round(inTitle, 2),
      share_published_last_90_days: round(recent, 2),
      share_from_channels_under_10k_subs: round(small, 2),
    },
  };
}

const HAS_NUMBER = /\p{N}/u;
const HAS_QUESTION = /[?？]|^(how|why|what|can|is|does|do|should|which)\b/i;
const HAS_BRACKETS = /[[(【].+[\])】]/;
const HAS_EMOJI = /\p{Extended_Pictographic}/u;

function frequent(lists: string[][], limit: number) {
  const counts = new Map<string, number>();
  for (const list of lists) for (const item of new Set(list)) counts.set(item, (counts.get(item) ?? 0) + 1);
  return [...counts].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([term, videos]) => ({ term, videos }));
}

export function titlePatterns(videos: Video[]) {
  const titles = videos.map((v) => v.title);
  const share = (test: RegExp) => (titles.length ? round(titles.filter((t) => test.test(t)).length / titles.length, 2) : 0);
  const tokens = titles.map(words);
  return {
    median_title_characters: Math.round(median(titles.map((t) => [...t].length))),
    share_with_number: share(HAS_NUMBER),
    share_question: share(HAS_QUESTION),
    share_with_brackets: share(HAS_BRACKETS),
    share_with_emoji: share(HAS_EMOJI),
    common_words: frequent(tokens.map((t) => t.filter((w) => !STOPWORDS.has(w) && w.length > 1)), 20),
    common_two_word_phrases: frequent(tokens.map((t) => t.slice(1).map((w, i) => `${t[i]} ${w}`)), 10),
    common_opening_words: frequent(tokens.map((t) => t.slice(0, 1)), 8),
    common_tags: frequent(videos.map((v) => v.tags.map((tag) => tag.toLowerCase())), 30),
    common_hashtags: frequent(videos.map((v) => (v.description.match(/#[\p{L}\p{M}\p{N}_]+/gu) ?? []).map((h) => h.toLowerCase())), 10),
  };
}

export function scoreTitle(title: string, keyword: string, top: Video[]) {
  const length = [...title].length;
  const titleWords = new Set(words(title));
  const keyWords = words(keyword);
  const patterns = titlePatterns(top);
  const notes: string[] = [];

  let keywordPoints: number;
  if (containsPhrase(title, keyword)) {
    // Match whole words, so "art" is not found inside "Start".
    const at = ` ${words(title).join(' ')} `.indexOf(` ${keyWords.join(' ')} `);
    keywordPoints = at < 30 ? 30 : 25;
    if (keywordPoints < 30) notes.push('Move the keyword closer to the start.');
  } else {
    const covered = keyWords.filter((w) => titleWords.has(w)).length / Math.max(1, keyWords.length);
    keywordPoints = Math.round(18 * covered);
    notes.push('The exact keyword phrase is not in the title.');
  }

  const ideal = clamp(patterns.median_title_characters || 50, 30, 70);
  const lengthPoints = Math.round(clamp(20 - Math.abs(length - ideal) / 2, 0, 20));

  const features: [RegExp, number][] = [
    [HAS_NUMBER, patterns.share_with_number],
    [HAS_QUESTION, patterns.share_question],
    [HAS_BRACKETS, patterns.share_with_brackets],
  ];
  const featurePoints = Math.round((15 * features.reduce((sum, [re, p]) => sum + (re.test(title) ? p : 1 - p), 0)) / features.length);

  const vocabulary = patterns.common_words.map((w) => w.term).filter((w) => !keyWords.includes(w));
  const shared = vocabulary.filter((w) => titleWords.has(w));
  const vocabularyPoints = vocabulary.length ? Math.round(20 * Math.min(1, shared.length / 3)) : 10;

  let readability = 15;
  const letters = title.match(/\p{L}/gu) ?? [];
  const caps = title.match(/\p{Lu}/gu) ?? [];
  if (letters.length > 8 && caps.length / letters.length > 0.7) {
    readability -= 6;
    notes.push('Mostly capital letters is harder to read.');
  }
  if (/[!?]{2,}/.test(title)) {
    readability -= 4;
    notes.push('Repeated punctuation looks spammy.');
  }
  if (length > 100) {
    readability = 0;
    notes.push('YouTube rejects titles over 100 characters.');
  } else if (length > 70) {
    readability -= 5;
    notes.push('Titles over about 70 characters are often cut off.');
  }

  return {
    score_estimate: keywordPoints + lengthPoints + featurePoints + vocabularyPoints + readability,
    out_of: 100,
    breakdown: {
      keyword: `${keywordPoints}/30`,
      length: `${lengthPoints}/20`,
      format_match: `${featurePoints}/15`,
      shared_vocabulary: `${vocabularyPoints}/20`,
      readability: `${Math.max(0, readability)}/15`,
    },
    characters: length,
    shared_words: shared,
    notes,
  };
}
