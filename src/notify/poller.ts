import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fetchListingPage } from '../olx/ssr.js';
import { normalizeSsrAd } from '../olx/normalize-ssr.js';
import type { Lot } from '../olx/normalize.js';
import type { SsrAd } from '../olx/types.js';
import { log, sleep, truncate, warn } from '../util.js';
import type { WatchConfig } from './config.js';
import { saveState, type WatcherState } from './state.js';
import { escapeHtml, sendMessage } from './telegram.js';
import { classifyAds } from './ai.js';
import { fetchFast, type FastChannelStats, type FastResult } from './fast.js';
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
  source: 'fast' | 'gql' | 'ssr';
  /** Per-channel stats when the cycle used the fast lane. */
  channels?: FastChannelStats[];
  /** Ads returned by the fast lane before the seen filter. */
  merged?: number;
}

export interface CycleOptions {
  /** Skip GraphQL for this cycle (periodic SSR safety scan). */
  forceSsr?: boolean;
  /** `fast` uses GQL+REST with `last_seen_id`; `full` is the safety scan. */
  mode?: 'fast' | 'full';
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
  // `postedAt` is the draft creation time; `refreshedAt` is what OLX shows as
  // the publication time. Prefer the latter so the alert and the lag metric
  // describe the same event.
  const published = postedText(lot.refreshedAt ?? lot.postedAt);
  if (published) lines.push(`🕒 ${published}`);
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
  source: 'fast' | 'gql' | 'ssr';
  gqlError?: string;
  bytes?: number;
  ms?: number;
  fast?: FastResult;
}

async function collectSsr(config: WatchConfig, known: Set<number>): Promise<Collected> {
  const started = Date.now();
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

  return { ads: [...ads.values()], scannedPages, source: 'ssr', ms: Date.now() - started };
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
    bytes: result.bytes,
    ms: result.ms,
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

function publicationMs(ad: SsrAd): number {
  const iso = ad.lastRefreshTime ?? ad.createdTime;
  if (!iso) return 0;
  const ms = new Date(iso).getTime();
  return Number.isNaN(ms) ? 0 : ms;
}

function publicationLag(ad: SsrAd): { refresh: number | null; created: number | null } {
  const now = Date.now();
  const refreshMs = ad.lastRefreshTime ? new Date(ad.lastRefreshTime).getTime() : Number.NaN;
  const createdMs = ad.createdTime ? new Date(ad.createdTime).getTime() : Number.NaN;
  return {
    refresh: Number.isNaN(refreshMs) ? null : Math.round((now - refreshMs) / 60_000),
    created: Number.isNaN(createdMs) ? null : Math.round((now - createdMs) / 60_000),
  };
}

async function appendCycleLog(path: string, row: Record<string, unknown>): Promise<void> {
  try {
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, JSON.stringify(row) + '\n', 'utf8');
  } catch (error) {
    warn(`Cannot append cycle log: ${(error as Error).message}`);
  }
}

/**
 * One polling cycle.
 *
 * "New" means an id that was never seen in this search (persisted `seen` set).
 * The fast lane polls GQL+REST with `last_seen_id`; a full GQL/SSR scan runs
 * periodically as a safety net for drafts published with an older id.
 */
export async function runCycle(
  config: WatchConfig,
  state: WatcherState,
  options: CycleOptions = {},
): Promise<CycleResult> {
  const cycleStarted = Date.now();
  const known = new Set(state.seen);
  const telegram = { token: config.token, chatId: config.chatId, dryRun: config.dryRun };
  const watermarkBefore = state.watermark;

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

  let collected: Collected;
  let fastError: string | null = null;
  if (options.mode === 'fast' && config.fast?.enabled) {
    const cursor = state.seen.reduce((max, id) => Math.max(max, id), state.watermark);
    try {
      const fast = await fetchFast(config, cursor);
      collected = { ads: fast.ads, scannedPages: 1, source: 'fast', fast };
      for (const channel of fast.channels) {
        if (!channel.ok) warn(`Fast ${channel.channel} failed: ${channel.error ?? 'unknown error'}`);
      }
      log(
        `FAST: ${fast.channels
          .map((channel) =>
            channel.ok
              ? `${channel.channel} ${channel.count} ads / ${channel.bytes} B / ${channel.ms} ms`
              : `${channel.channel} failed`,
          )
          .join(' | ')}; merged ${fast.merged}.`,
      );
    } catch (error) {
      fastError = (error as Error).message;
      warn(`Fast lane failed (${fastError}) — full scan fallback.`);
      collected = await collect(config, options.forceSsr ?? false, known);
    }
  } else {
    collected = await collect(config, options.forceSsr ?? false, known);
  }

  const fresh = collected.ads
    .filter((ad) => !known.has(ad.id))
    .sort((a, b) => publicationMs(b) - publicationMs(a))
    .slice(0, config.maxFresh);

  const newDetails = fresh.map((ad) => {
    const lag = publicationLag(ad);
    return {
      id: ad.id,
      title: truncate(ad.title ?? '', 120),
      url: ad.url,
      createdAt: ad.createdTime ?? null,
      lastRefreshTime: ad.lastRefreshTime ?? null,
      lagFromRefreshMin: lag.refresh,
      lagFromCreatedMin: lag.created,
      sources: collected.fast?.sources.get(ad.id) ?? [collected.source],
      price: ad.price?.displayValue ?? null,
      city: ad.location?.cityName ?? null,
    };
  });

  // Visibility lag: publication (lastRefreshTime) -> first time we saw it.
  for (const ad of fresh) {
    const lag = publicationLag(ad);
    const main =
      lag.refresh !== null
        ? `${lag.refresh} min after publication`
        : lag.created !== null
          ? `${lag.created} min after creation`
          : 'publication time unknown';
    const extra =
      lag.refresh !== null && lag.created !== null && lag.created !== lag.refresh
        ? ` (${lag.created} min after creation)`
        : '';
    log(`New #${ad.id} · ${main}${extra}: ${truncate(ad.title ?? '', 60)}`);
  }

  const baseLog = {
    type: 'cycle',
    ts: new Date().toISOString(),
    mode: collected.source === 'fast' ? 'fast' : 'full',
    source: collected.source,
    durationMs: Date.now() - cycleStarted,
    watermarkBefore,
    channels: collected.fast?.channels ?? null,
    merged: collected.fast?.merged ?? collected.ads.length,
    fresh: fresh.length,
    fastError,
    new: newDetails,
  };
  const logCycle = async (extra: Record<string, unknown>): Promise<void> => {
    if (!config.fast?.logFile) return;
    await appendCycleLog(config.fast.logFile, {
      ...baseLog,
      ...extra,
      watermarkAfter: state.watermark,
      seen: state.seen.length,
    });
  };

  if (fresh.length === 0) {
    await saveState(config.stateFile, state);
    await logCycle({ sent: 0, filteredOut: 0, aiError: null, gqlError: collected.gqlError ?? null });
    return {
      newAds: 0,
      sent: 0,
      filteredOut: 0,
      scannedPages: collected.scannedPages,
      bootstrapped: false,
      source: collected.source,
      gqlError: collected.gqlError,
      channels: collected.fast?.channels,
      merged: collected.fast?.merged,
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
    await logCycle({
      sent: 0,
      filteredOut,
      aiError: aiError ?? null,
      gqlError: collected.gqlError ?? null,
    });
    return {
      newAds: fresh.length,
      sent: 0,
      filteredOut,
      scannedPages: collected.scannedPages,
      bootstrapped: false,
      source: collected.source,
      aiError,
      gqlError: collected.gqlError,
      channels: collected.fast?.channels,
      merged: collected.fast?.merged,
    };
  }

  // Alert oldest-first so the chat reads chronologically.
  candidates.sort((a, b) => publicationMs(a) - publicationMs(b));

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
  await logCycle({
    sent,
    filteredOut,
    aiError: aiError ?? null,
    gqlError: collected.gqlError ?? null,
  });

  return {
    newAds: fresh.length,
    sent,
    filteredOut,
    scannedPages: collected.scannedPages,
    bootstrapped: false,
    source: collected.source,
    aiError,
    gqlError: collected.gqlError,
    channels: collected.fast?.channels,
    merged: collected.fast?.merged,
  };
}
