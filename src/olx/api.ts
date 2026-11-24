import type { Page } from 'playwright';
import type { RawOffersResponse } from './types.js';

/** Values accepted by OLX search (friendly-links `data` object). */
export type SearchParams = Record<string, string | number | Array<string | number>>;

const LOCALE_SEGMENTS = new Set(['uk', 'ru', 'en', 'pl', 'ro', 'bg', 'pt', 'kz', 'uz', 'md']);

const REQUEST_HEADERS = {
  accept: 'application/json',
  'x-client': 'DESKTOP',
} as const;

export class OlxApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly body?: string,
  ) {
    super(message);
    this.name = 'OlxApiError';
  }
}

function snippet(body: string, max = 300): string {
  const plain = body
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > max ? `${plain.slice(0, max)}…` : plain;
}

/**
 * Converts a public OLX search URL into the slug used by the friendly-links resolver.
 * Example:
 *   https://www.olx.ua/uk/elektronika/.../kiev/q-playstation-5/
 *   -> elektronika,igry-i-igrovye-pristavki,pristavki,kiev,q-playstation-5
 */
export function toFriendlySlug(url: URL): string {
  const segments = url.pathname
    .split('/')
    .filter(Boolean)
    .map((segment) => decodeURIComponent(segment));

  if (segments.length > 1 && LOCALE_SEGMENTS.has(segments[0]!.toLowerCase())) {
    segments.shift();
  }
  if (segments.length === 0) {
    throw new OlxApiError(
      'URL has no category/city/query path. Pass a search results URL, e.g. https://www.olx.ua/uk/elektronika/.../q-playstation-5/',
    );
  }
  return segments.join(',');
}

/** Runs a same-origin request from inside the already loaded olx.ua page. */
async function requestInPage(page: Page, path: string): Promise<{ status: number; text: string }> {
  return page.evaluate(
    async ({ path, headers }) => {
      const response = await fetch(path, { headers, credentials: 'include' });
      return { status: response.status, text: await response.text() };
    },
    { path, headers: REQUEST_HEADERS },
  );
}

function parseJson<T>(text: string, what: string, status: number): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new OlxApiError(
      `${what}: response is not JSON (HTTP ${status}): ${snippet(text)}`,
      status,
      text,
    );
  }
}

/**
 * Resolves a public search URL into concrete API search parameters
 * (query, category_id, city_id, filters, sort_by, ...).
 */
export async function resolveSearchParams(page: Page, url: URL): Promise<SearchParams> {
  const slug = toFriendlySlug(url);
  const path = `/api/v1/friendly-links/query-params/${slug}/${url.search}`;

  const { status, text } = await requestInPage(page, path);
  if (status !== 200) {
    throw new OlxApiError(
      `Could not resolve search URL (HTTP ${status}). ` +
        `Only OLX search-listing URLs are supported. Response: ${snippet(text)}`,
      status,
      text,
    );
  }

  const payload = parseJson<{ data?: SearchParams; error?: unknown }>(text, 'friendly-links', status);
  if (!payload.data || typeof payload.data !== 'object') {
    throw new OlxApiError(`friendly-links returned no data: ${snippet(text)}`, status, text);
  }
  return payload.data;
}

const NUMERIC = /^-?\d+(?:[.,]\d+)?$/;

/**
 * Builds the internal offers endpoint URL.
 *
 * Array filters from friendly-links are ambiguous: a two-value numeric array is a
 * range (`filter_float_price: ["15000","30000"]` -> `filter_float_price:from/to`),
 * anything else is sent as repeated keys.
 */
export function buildOffersPath(params: SearchParams, offset: number, limit: number): string {
  const search = new URLSearchParams();
  search.set('offset', String(offset));
  search.set('limit', String(limit));

  for (const [key, rawValue] of Object.entries(params)) {
    const values = Array.isArray(rawValue) ? rawValue : [rawValue];
    const strings = values.map((value) => String(value)).filter((value) => value.length > 0);

    if (strings.length === 0) continue;

    if (strings.length === 2 && strings.every((value) => NUMERIC.test(value))) {
      search.set(`${key}:from`, strings[0]!);
      search.set(`${key}:to`, strings[1]!);
      continue;
    }
    for (const value of strings) search.append(key, value);
  }

  return `/api/v1/offers?${search.toString()}`;
}

/** Fetches one page of offers (up to `limit` organic results + promoted extras). */
export async function fetchOffersPage(
  page: Page,
  params: SearchParams,
  offset: number,
  limit: number,
): Promise<RawOffersResponse> {
  const path = buildOffersPath(params, offset, limit);
  const { status, text } = await requestInPage(page, path);

  if (status !== 200) {
    throw new OlxApiError(
      `offers request failed (HTTP ${status}): ${snippet(text)}`,
      status,
      text,
    );
  }

  const payload = parseJson<RawOffersResponse & { error?: unknown }>(text, 'offers', status);
  if (payload.error) {
    const message =
      typeof payload.error === 'object' && payload.error !== null
        ? JSON.stringify(payload.error)
        : String(payload.error);
    throw new OlxApiError(`offers API error: ${message}`, status, text);
  }
  return payload;
}
