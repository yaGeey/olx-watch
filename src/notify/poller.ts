import { fetchListingPage } from '../olx/ssr.js';
import { normalizeSsrAd } from '../olx/normalize-ssr.js';
import type { Lot } from '../olx/normalize.js';
import type { SsrAd } from '../olx/types.js';
import { log, sleep, truncate, warn } from '../util.js';
import type { WatchConfig } from './config.js';
import { saveState, type WatcherState } from './state.js';
import { escapeHtml, sendMessage } from './telegram.js';
import { classifyAds } from './ai.js';
import { fetchGqlAds } from './gql.js';

export interface CycleResult {
  newAds: number;
  sent: number;
  filteredOut: number;
  scannedPages: number;
  bootstrapped: boolean;
  /** Set when the AI filter was enabled but unavailable this cycle. */
  aiError?: string;
  /** Set when GraphQL failed and the cycle fell back to SSR. */
  gqlError?: string;
  source: 'gql' | 'ssr';
}

export interface CycleOptions {
  /** Skip GraphQL for this cycle (periodic SSR safety scan). */
  forceSsr?: boolean;
}

function priceText(lot: Lot): string {
  if (lot.price.label) return lot.price.label;
  if (lot.price.amount !== null) {
    return `${lot.price.amount.toLocaleString('uk-UA')} ${lot.price.currency ?? ''}`.trim();
  }
  switch (lot.price.type) {
    case 'exchange':
      return 'Обмін';
    case 'free':
      return 'Безкоштовно';
    case 'budget':
      return 'Бюджет';
    default:
      return 'Ціна не вказана';
  }
}

const dateFormatter = new Intl.DateTimeFormat('uk-UA', {
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Europe/Kyiv',
});

function postedText(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return dateFormatter.format(date);
}

function formatLot(ad: SsrAd): string {
  const lot = normalizeSsrAd(ad);
  const place = [lot.city, lot.district].filter(Boolean).join(', ');
  const title = escapeHtml(lot.title || 'Без назви');
  const lines = [
    `🆕 <a href="${escapeHtml(lot.url)}"><b>${title}</b></a>`,
    `💵 ${escapeHtml(priceText(lot))}`,
  ];
  if (place) lines.push(`📍 ${escapeHtml(place)}`);
  if (lot.seller.name) {
    lines.push(`👤 ${escapeHtml(lot.seller.name)}${lot.business ? ' · магазин' : ''}`);
  }
  const posted = postedText(lot.postedAt);
  if (posted) lines.push(`🕒 ${posted}`);
  if (lot.contact.phone) {
    const phone = lot.contact.phone.trim();
    lines.push(`📞 <a href="tel:${escapeHtml(phone.replace(/[^\d+]/g, ''))}">${escapeHtml(phone)}</a>`);
  }
  return lines.join('\n');
}

function formatDigest(ads: SsrAd[], searchUrl: string, total: number): string {
  const shown = ads.slice(0, 5);
  const lines = [`📦 <b>${total} нових оголошень</b>`, ''];
  for (const ad of shown) {
    const lot = normalizeSsrAd(ad);
    const price = escapeHtml(priceText(lot));
    const title = escapeHtml(lot.title || 'Без назви');
    lines.push(`• <a href="${encodeURI(lot.url)}">${title}</a> — ${price}`);
  }
  if (total > shown.length) lines.push(`…і ще ${total - shown.length}`);
  lines.push('', `<a href="${escapeHtml(searchUrl)}">Відкрити пошук на OLX</a>`);
  return lines.join('\n');
}

interface Collected {
  ads: SsrAd[];
  scannedPages: number;
  source: 'gql' | 'ssr';
  gqlError?: string;
}

async function collectSsr(config: WatchConfig, known: Set<number>): Promise<Collected> {
  const ads = new Map<number, SsrAd>();
  let scannedPages = 0;

  for (let page = 1; page <= config.maxPages; page++) {
    const listing = await fetchListingPage(config.url, page);
    scannedPages += 1;

    let pageHasNew = false;
    for (const ad of listing.ads) {
      if (!known.has(ad.id)) pageHasNew = true;
      ads.set(ad.id, ad);
    }

    // OLX's result order is not strictly chronological, so a single known ad is
    // not a reliable boundary. Stop once a whole page yields nothing new.
    if (!pageHasNew && page >= config.minPages) break;
    if (page >= (listing.totalPages ?? page)) break;
    await sleep(config.requestDelayMs);
  }

  return { ads: [...ads.values()], scannedPages, source: 'ssr' };
}

async function collectGql(config: WatchConfig): Promise<Collected> {
  if (!config.gql) throw new Error('GraphQL is not configured');
  const result = await fetchGqlAds(config.gql);

  log(
    `GQL: ${result.ads.length} ads (${result.total} total, ${result.visibleTotal} visible, ${result.pages}p, ` +
      `${result.bytes} B, ${result.ms} ms` +
      `${result.filteredByDistance ? `, ${result.filteredByDistance} beyond ${config.gql.maxDistanceKm} km` : ''}).`,
  );

  return {
    ads: result.ads,
    scannedPages: result.pages,
    source: 'gql',
  };
}

async function collect(
  config: WatchConfig,
  forceSsr: boolean,
  known: Set<number>,
): Promise<Collected> {
  if (config.gql && !forceSsr) {
    try {
      return await collectGql(config);
    } catch (error) {
      const message = (error as Error).message;
      warn(`GQL failed (${message}) — falling back to SSR for this cycle.`);
      const ssr = await collectSsr(config, known);
      return { ...ssr, gqlError: message };
    }
  }

  return collectSsr(config, known);
}

/**
 * One polling cycle.
 *
 * "New" means an id that was never seen in this search (persisted `seen` set).
 * The primary source is OLX's GraphQL gateway (fresh, ~55 KB); SSR is the
 * fallback and the periodic safety net.
 */
export async function runCycle(
  config: WatchConfig,
  state: WatcherState,
  options: CycleOptions = {},
): Promise<CycleResult> {
  const known = new Set(state.seen);
  const telegram = { token: config.token, chatId: config.chatId, dryRun: config.dryRun };

  if (!state.bootstrapped) {
    const collected = await collect(config, options.forceSsr ?? false, known);
    let watermark = state.watermark;
    for (const ad of collected.ads) if (ad.id > watermark) watermark = ad.id;

    state.watermark = watermark;
    state.seen = collected.ads.map((ad) => ad.id);
    state.bootstrapped = true;
    await saveState(config.stateFile, state);

    log(
      `Baseline: ${state.seen.length} ads recorded, watermark ${watermark} (${collected.source}).`,
    );

    if (!config.silentBootstrap) {
      await sendMessage(
        telegram,
        `✅ Моніторинг OLX запущено.\nПошук: <a href="${escapeHtml(config.url.toString())}">посилання</a>\n` +
          `У базі: ${state.seen.length} оголошень. Далі — лише нові.`,
      );
    }

    return {
      newAds: 0,
      sent: 0,
      filteredOut: 0,
      scannedPages: collected.scannedPages,
      bootstrapped: true,
      source: collected.source,
      gqlError: collected.gqlError,
    };
  }

  const collected = await collect(config, options.forceSsr ?? false, known);
  const fresh = collected.ads
    .filter((ad) => !known.has(ad.id))
    .sort((a, b) => new Date(b.createdTime ?? 0).getTime() - new Date(a.createdTime ?? 0).getTime())
    .slice(0, config.maxFresh);

  // Visibility lag: publication → first time we saw it. The gap is OLX's
  // indexing delay plus at most one poll interval of ours.
  for (const ad of fresh) {
    const created = ad.createdTime ? new Date(ad.createdTime).getTime() : Number.NaN;
    const lag = Number.isNaN(created) ? null : Math.round((Date.now() - created) / 60_000);
    log(
      `New #${ad.id}${lag !== null ? ` · ${lag} min after publication` : ''}: ` +
        truncate(ad.title ?? '', 60),
    );
  }

  if (fresh.length === 0) {
    await saveState(config.stateFile, state);
    return {
      newAds: 0,
      sent: 0,
      filteredOut: 0,
      scannedPages: collected.scannedPages,
      bootstrapped: false,
      source: collected.source,
      gqlError: collected.gqlError,
    };
  }

  // AI relevance filter: drop PS4/VR/accessories before alerting.
  let candidates = fresh;
  let filteredOut = 0;
  let aiError: string | undefined;
  if (config.ai) {
    const verdicts = await classifyAds(fresh, config.ai);
    if (verdicts) {
      candidates = [];
      for (const ad of fresh) {
        const verdict = verdicts.get(ad.id);
        if (verdict && !verdict.match) {
          filteredOut += 1;
          log(`AI skip #${ad.id} (${verdict.reason}): ${truncate(ad.title ?? '', 70)}`);
          continue;
        }
        candidates.push(ad);
      }
      log(`AI filter: ${candidates.length} matched, ${filteredOut} skipped.`);
    } else if (!config.ai.failOpen) {
      warn('AI filter unavailable (AI_FAIL_OPEN=false) — no alerts this cycle.');
      aiError = 'AI-фільтр недоступний, алерти пропущені (AI_FAIL_OPEN=false).';
      candidates = [];
      filteredOut = fresh.length;
    } else {
      warn('AI filter unavailable (AI_FAIL_OPEN=true) — sending all new ads.');
      aiError = 'AI-фільтр недоступний, надіслано всі нові лоти (AI_FAIL_OPEN=true).';
    }
  }

  for (const ad of fresh) {
    if (ad.id > state.watermark) state.watermark = ad.id;
    known.add(ad.id);
  }

  if (candidates.length === 0) {
    state.seen.push(...fresh.map((ad) => ad.id));
    await saveState(config.stateFile, state);
    return {
      newAds: fresh.length,
      sent: 0,
      filteredOut,
      scannedPages: collected.scannedPages,
      bootstrapped: false,
      source: collected.source,
      aiError,
      gqlError: collected.gqlError,
    };
  }

  // Alert oldest-first so the chat reads chronologically.
  candidates.sort((a, b) => new Date(a.createdTime ?? 0).getTime() - new Date(b.createdTime ?? 0).getTime());

  let sent = 0;
  try {
    if (candidates.length <= config.alertMax) {
      for (const ad of candidates) {
        await sendMessage(telegram, formatLot(ad));
        sent += 1;
      }
    } else {
      await sendMessage(
        telegram,
        formatDigest([...candidates].reverse(), config.url.toString(), candidates.length),
      );
      sent = candidates.length;
    }
  } catch (error) {
    warn(`Alert delivery failed: ${(error as Error).message} — continuing.`);
  }

  state.seen.push(...fresh.map((ad) => ad.id));
  await saveState(config.stateFile, state);

  return {
    newAds: fresh.length,
    sent,
    filteredOut,
    scannedPages: collected.scannedPages,
    bootstrapped: false,
    source: collected.source,
    aiError,
    gqlError: collected.gqlError,
  };
}
