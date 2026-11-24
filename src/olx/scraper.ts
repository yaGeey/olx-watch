import type { Page } from 'playwright';
import { fetchOffersPage, resolveSearchParams, type SearchParams } from './api.js';
import { normalizeOffer, type Lot } from './normalize.js';
import { log, randomDelay, warn } from '../util.js';

export interface ScrapeOptions {
  /** Offers requested per request (server max is effectively 50). */
  limit: number;
  /** Hard stop after N lots. */
  maxItems?: number;
  /** Hard stop after N requests. */
  maxPages: number;
  /** Random delay between requests: [min, max] ms. */
  delay: [number, number];
  includeRaw?: boolean;
}

export interface ScrapeResult {
  url: string;
  locale: string;
  params: SearchParams;
  totalFound: number;
  pagesFetched: number;
  lots: Lot[];
}

const LOCALES = new Set(['uk', 'ru', 'en', 'pl', 'ro', 'bg', 'pt', 'kz', 'uz', 'md']);

function warmupUrl(target: URL): string {
  const first = target.pathname.split('/').filter(Boolean)[0];
  const locale = first && LOCALES.has(first.toLowerCase()) ? first.toLowerCase() : 'uk';
  return new URL(`/${locale}/`, target.origin).toString();
}

/**
 * Opens the OLX homepage to obtain cookies (CloudFront rejects bare HTTP clients),
 * then pulls listing pages through the same-origin offers API.
 */
export async function scrapeListing(
  page: Page,
  target: URL,
  options: ScrapeOptions,
): Promise<ScrapeResult> {
  const warmup = warmupUrl(target);
  log(`Opening ${warmup} (getting session cookies)…`);
  const response = await page.goto(warmup, { waitUntil: 'domcontentloaded' });
  if (!response || response.status() >= 400) {
    warn(`Homepage returned HTTP ${response?.status() ?? 'no response'}; continuing anyway.`);
  }
  // The SPA sets deviceGUID / PHPSESSID right after hydration.
  await page.waitForTimeout(1500);

  const params = await resolveSearchParams(page, target);
  log(`Resolved search params: ${JSON.stringify(params)}`);

  const lots = new Map<number, Lot>();
  let totalFound = 0;
  let pagesFetched = 0;
  let offset = 0;

  while (pagesFetched < options.maxPages) {
    const pageNumber = pagesFetched + 1;
    const payload = await fetchOffersPage(page, params, offset, options.limit);
    pagesFetched += 1;

    totalFound = payload.metadata?.total_elements ?? totalFound;
    const items = payload.data ?? [];

    if (items.length === 0) {
      log(`Page ${pageNumber}: no more offers.`);
      break;
    }

    let added = 0;
    for (const item of items) {
      if (lots.has(item.id)) continue;
      lots.set(item.id, normalizeOffer(item, { includeRaw: options.includeRaw }));
      added += 1;
      if (options.maxItems && lots.size >= options.maxItems) break;
    }

    log(
      `Page ${pageNumber}: +${added} new (offset ${offset}, collected ${lots.size}` +
        `${totalFound ? ` of ${totalFound}` : ''}).`,
    );

    if (options.maxItems && lots.size >= options.maxItems) break;
    if (totalFound > 0 && offset + options.limit >= totalFound) break;

    offset += options.limit;
    await randomDelay(options.delay[0], options.delay[1]);
  }

  const result = [...lots.values()];
  if (options.maxItems && result.length > options.maxItems) {
    result.length = options.maxItems;
  }

  return {
    url: target.toString(),
    locale: warmupUrl(target).split('/').filter(Boolean).pop() ?? 'uk',
    params,
    totalFound,
    pagesFetched,
    lots: result,
  };
}
