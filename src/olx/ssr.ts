import type { SsrAd, SsrListing, SsrState } from './types.js';
import { log, randomDelay, truncate, warn } from '../util.js';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

const REQUEST_HEADERS: Record<string, string> = {
  'user-agent': UA,
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'accept-language': 'uk-UA,uk;q=0.9,ru;q=0.8,en;q=0.7',
  'cache-control': 'no-cache',
};

export interface HttpScrapeOptions {
  maxItems?: number;
  maxPages: number;
  delay: [number, number];
  /** Retries per page on transient failures. */
  retries?: number;
}

export interface HttpScrapeResult {
  url: string;
  locale: string;
  params: Record<string, string | string[]>;
  totalFound: number;
  pagesFetched: number;
  ads: SsrAd[];
}

const LOCALES = new Set(['uk', 'ru', 'en', 'pl', 'ro', 'bg', 'pt', 'kz', 'uz', 'md']);

const RANGE_KEY = /^search\[([^\]]+)\]\s*\[(from|to)\]$/;

/**
 * The web UI builds `search[filter_float_price][from]=…`, which the backend rejects
 * (this is why OLX renders "Ой, щось пішло не так…"). The accepted spelling is
 * `search[filter_float_price:from]=…`, so rewrite range filters before fetching.
 */
export function normalizeSearchUrl(input: URL): URL {
  const out = new URL(input.toString());
  const search = new URLSearchParams();
  for (const [key, value] of input.searchParams) {
    const range = key.match(RANGE_KEY);
    if (range) {
      search.append(`search[${range[1]}:${range[2]}]`, value);
    } else {
      search.append(key, value);
    }
  }
  out.search = search.toString();
  return out;
}

export function localeOf(url: URL): string {
  const first = url.pathname.split('/').filter(Boolean)[0];
  return first && LOCALES.has(first.toLowerCase()) ? first.toLowerCase() : 'uk';
}

function withPage(url: URL, page: number): string {
  const out = new URL(url.toString());
  out.searchParams.set('page', String(page));
  return out.toString();
}

/** Reads the JSON payload OLX's React app hydrates from. */
export function extractPrerenderedState(html: string): SsrState {
  const marker = /window\.__PRERENDERED_STATE__\s*=\s*/g;
  const match = marker.exec(html);
  if (!match) {
    throw new Error(
      'window.__PRERENDERED_STATE__ not found — OLX changed its page layout or returned a bot-check page.',
    );
  }
  const start = match.index + match[0].length;
  if (html[start] !== '"') {
    throw new Error('window.__PRERENDERED_STATE__ is not a JSON string literal (OLX layout changed).');
  }

  let end = start + 1;
  let escaped = false;
  for (; end < html.length; end++) {
    const ch = html[end];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"') break;
  }

  const literal = html.slice(start, end + 1);
  const json = JSON.parse(literal) as string;
  return JSON.parse(json) as SsrState;
}

async function fetchPage(url: string, retries: number): Promise<{ html: string; status: number }> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= retries + 1; attempt++) {
    try {
      const response = await fetch(url, { headers: REQUEST_HEADERS, redirect: 'follow' });
      const html = await response.text();

      if (response.ok) return { html, status: response.status };

      const blocked = response.status === 403 || response.status === 429 || response.status >= 500;
      if (!blocked || attempt > retries) {
        throw new Error(
          `HTTP ${response.status} for ${url}: ${truncate(
            html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
            200,
          )}`,
        );
      }
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
      if (attempt > retries) throw error;
    }

    await randomDelay(1000 * attempt, 2500 * attempt);
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/** Short description of an unexpected page: enough to tell a bot-check from a layout change. */
function pageSignature(html: string, status: number): string {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.replace(/\s+/g, ' ').trim() ?? '—';
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `HTTP ${status}, ${Math.round(html.length / 1024)} KB, title «${truncate(title, 80)}», text: ${truncate(text, 160)}`;
}

/** Fetches one listing page and returns its server-rendered state. */
export async function fetchListingPage(
  url: URL,
  page: number,
  retries = 2,
): Promise<SsrListing & { ads: SsrAd[] }> {
  let lastError: Error | undefined;

  // OLX occasionally serves a 200 page without the SSR blob (bot-check or a bad
  // deploy). One extra attempt turns most of those blips into a silent success.
  for (let attempt = 1; attempt <= 2; attempt++) {
    const { html, status } = await fetchPage(withPage(url, page), retries);

    try {
      const state = extractPrerenderedState(html);
      const listing = state.listing?.listing;
      if (!listing || !Array.isArray(listing.ads)) {
        throw new Error(`no listing.ads in page state`);
      }
      return listing as SsrListing & { ads: SsrAd[] };
    } catch (error) {
      lastError = new Error(
        `Unexpected page on page ${page}: ${(error as Error).message} [${pageSignature(html, status)}]`,
      );
      if (attempt < 2) await randomDelay(1500, 3000);
    }
  }

  throw lastError ?? new Error(`Unexpected page on page ${page}`);
}

/**
 * Scrapes a listing page without a browser: OLX server-renders the first page of
 * results together with a JSON state blob that contains the full offer objects.
 * Pagination is done with the public `page` query parameter.
 *
 * For incremental polling use {@link fetchListingPage} instead.
 */
export async function scrapeViaHttp(
  rawUrl: URL,
  options: HttpScrapeOptions,
): Promise<HttpScrapeResult> {
  const target = normalizeSearchUrl(rawUrl);
  const retries = options.retries ?? 2;
  const seen = new Map<number, SsrAd>();
  const pages: SsrListing[] = [];
  let totalFound = 0;
  let totalPages = Number.POSITIVE_INFINITY;

  for (let page = 1; page <= totalPages && pages.length < options.maxPages; page++) {
    if (page > 1) await randomDelay(options.delay[0], options.delay[1]);

    const listing = await fetchListingPage(target, page, retries);

    pages.push(listing);
    totalFound = listing.totalElements ?? totalFound;
    totalPages = listing.totalPages ?? page;

    let added = 0;
    for (const ad of listing.ads) {
      if (seen.has(ad.id)) continue;
      seen.set(ad.id, ad);
      added += 1;
      if (options.maxItems && seen.size >= options.maxItems) break;
    }

    log(
      `Page ${page}/${Number.isFinite(totalPages) ? totalPages : '?'}: +${added} new ` +
        `(collected ${seen.size}${totalFound ? ` of ${totalFound}` : ''}).`,
    );

    if (options.maxItems && seen.size >= options.maxItems) break;
    if (listing.ads.length === 0) break;
  }

  if (pages.length === 0) {
    warn('No pages were fetched.');
  }

  const ads = [...seen.values()];
  if (options.maxItems && ads.length > options.maxItems) ads.length = options.maxItems;

  const params: Record<string, string | string[]> = {};
  for (const [key, value] of target.searchParams) {
    const existing = params[key];
    if (existing === undefined) params[key] = value;
    else if (Array.isArray(existing)) existing.push(value);
    else params[key] = [existing, value];
  }

  return {
    url: rawUrl.toString(),
    locale: localeOf(rawUrl),
    params,
    totalFound,
    pagesFetched: pages.length,
    ads,
  };
}
