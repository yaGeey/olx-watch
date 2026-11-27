import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { normalizeSearchUrl } from '../olx/ssr.js';
import { warn } from '../util.js';
import type { AiConfig, AiProvider } from './ai.js';
import type { FastConfig } from './fast.js';
import { NEWEST_FIRST } from './gql.js';
import type { GqlConfig } from './gql.js';
import type { ShadowConfig } from './shadow.js';

export interface WatchConfig {
  url: URL;
  token: string;
  chatId: string;
  /** Poll interval in milliseconds. */
  intervalMs: number;
  /** Max listing pages to scan per cycle (covers downtime gaps). */
  maxPages: number;
  /** Always scan at least this many pages before stopping on an empty page. */
  minPages: number;
  /** Max individual Telegram messages per cycle; the rest go in one digest. */
  alertMax: number;
  /** Safety cap on new ads processed in one cycle. */
  maxFresh: number;
  /** State file path. */
  stateFile: string;
  /** Pages scanned on the very first run (silent baseline). */
  bootstrapPages: number;
  /** Don't send anything on the first run. */
  silentBootstrap: boolean;
  /** Pause between page requests, ms. */
  requestDelayMs: number;
  /** AI relevance filter (undefined = disabled). */
  ai?: AiConfig;
  /** Send failures to Telegram. */
  errorNotify: boolean;
  /** Only notify after a failure has lasted this long. */
  errorGraceMs: number;
  /** Minimum gap between error messages of the same kind. */
  errorThrottleMs: number;
  /** Where the throttle bookkeeping lives. */
  errorStateFile: string;
  /** Primary listing source (undefined = SSR only). */
  gql?: GqlConfig;
  /** 30-second GQL+REST fast lane with a periodic full-scan safety net. */
  fast?: FastConfig;
  /** Force a full SSR scan this often, as a safety net for GraphQL gaps. */
  ssrSafetyMs: number;
  /** Shadow SSR-vs-GraphQL comparison (undefined = disabled). */
  shadow?: ShadowConfig;
  dryRun: boolean;
}

function readUrl(): URL {
  const raw = process.env.OLX_URL ?? (process.env.OLX_URL_FILE ? readFileSync(process.env.OLX_URL_FILE, 'utf8').trim() : '');
  if (!raw) {
    throw new Error('OLX_URL is not set. Put the OLX search URL into .env (see .env.example).');
  }
  const url = new URL(raw);
  if (!/\.olx\.[a-z.]+$/i.test(url.hostname)) {
    throw new Error(`OLX_URL must point to an OLX domain, got "${url.hostname}".`);
  }
  const normalized = normalizeSearchUrl(url);
  // The SSR path (fallback + safety scan) must be newest-first too, otherwise it
  // samples OLX's relevance order and misses fresh ads.
  if (!normalized.searchParams.get('search[order]')) {
    normalized.searchParams.set('search[order]', NEWEST_FIRST);
  }
  return normalized;
}

function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${name} must be a number between ${min} and ${max}, got "${raw}".`);
  }
  return Math.floor(value);
}

function boolEnv(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  return /^(1|true|yes|on)$/i.test(raw.trim());
}

/** `search[dist]` from the URL, or null when it is not a sensible number. */
function urlDistanceKm(url: URL): number | null {
  const value = Number(url.searchParams.get('search[dist]'));
  return Number.isFinite(value) && value >= 1 && value <= 200 ? value : null;
}

function optionalFloatEnv(name: string, min: number, max: number): number | null {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${name} must be a number between ${min} and ${max}, got "${raw}".`);
  }
  return value;
}

function floatEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${name} must be a number between ${min} and ${max}, got "${raw}".`);
  }
  return value;
}

function loadAiConfig(): AiConfig | undefined {
  const apiKey = (process.env.GOOGLE_API_KEY ?? process.env.GEMINI_API_KEY ?? '').trim();
  const query = (process.env.MATCH_QUERY ?? '').trim();

  if (!apiKey && !query) return undefined;
  if (!apiKey || !query) {
    warn(
      'AI filter is disabled: set both GOOGLE_API_KEY and MATCH_QUERY ' +
        '(e.g. MATCH_QUERY="Ігрова приставка PlayStation 5 будь-яка версія").',
    );
    return undefined;
  }

  const rawProvider = (process.env.AI_PROVIDER ?? 'decision').trim().toLowerCase();
  if (rawProvider !== 'decision' && rawProvider !== 'gemini') {
    throw new Error(`AI_PROVIDER must be "decision" or "gemini", got "${rawProvider}".`);
  }
  const provider = rawProvider as AiProvider;

  const model =
    process.env.AI_MODEL?.trim() || (provider === 'decision' ? 'gemini-decision-1' : 'gemini-3.5-flash-lite');
  const fallbackRaw = process.env.AI_FALLBACK_MODEL;
  const fallbackModel =
    fallbackRaw === undefined
      ? provider === 'decision'
        ? 'gemini-3.5-flash-lite'
        : null
      : fallbackRaw.trim() || null;

  return {
    apiKey,
    provider,
    model,
    fallbackModel,
    query,
    threshold: floatEnv('AI_THRESHOLD', 0.5, 0, 1),
    concurrency: intEnv('AI_CONCURRENCY', 4, 1, 16),
    failOpen: boolEnv('AI_FAIL_OPEN', true),
    batchSize: intEnv('AI_BATCH_SIZE', 10, 1, 50),
  };
}

export function loadConfig(options: { dryRun: boolean }): WatchConfig {
  const token = (process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID ?? '').trim();

  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is not set.');
  if (!chatId) throw new Error('TELEGRAM_CHAT_ID is not set.');

  const stateFile = process.env.STATE_FILE?.trim() || 'state/olx-watch.json';
  const url = readUrl();
  const stateDir = dirname(stateFile);
  const priceFrom = url.searchParams.get('search[filter_float_price:from]');
  const priceTo = url.searchParams.get('search[filter_float_price:to]');
  const urlDistance = urlDistanceKm(url);
  const distanceKm = optionalFloatEnv('GQL_DISTANCE_KM', 1, 200) ?? urlDistance;
  // No city and no radius means an all-Ukraine search. Only apply a client-side
  // guard when MAX_DISTANCE_KM is explicitly set; a default 30 km would silently
  // cut every ad outside Kyiv.
  const guardDistanceKm = optionalFloatEnv('MAX_DISTANCE_KM', 1, 200);

  return {
    url,
    token,
    chatId,
    intervalMs: process.env.POLL_INTERVAL_SECONDS?.trim()
      ? intEnv('POLL_INTERVAL_SECONDS', 30, 5, 3600) * 1000
      : intEnv('POLL_INTERVAL_MINUTES', 5, 1, 1440) * 60_000,
    maxPages: intEnv('MAX_PAGES', 3, 1, 20),
    minPages: intEnv('MIN_PAGES', 2, 1, 20),
    alertMax: intEnv('ALERT_MAX', 8, 1, 50),
    maxFresh: intEnv('MAX_FRESH', 200, 1, 2000),
    stateFile,
    bootstrapPages: intEnv('BOOTSTRAP_PAGES', 1, 1, 10),
    silentBootstrap: boolEnv('SILENT_BOOTSTRAP', true),
    requestDelayMs: intEnv('REQUEST_DELAY_MS', 700, 0, 60_000),
    ai: loadAiConfig(),
    errorNotify: boolEnv('ERROR_NOTIFY', true),
    errorGraceMs: intEnv('ERROR_AFTER_MINUTES', 15, 0, 1440) * 60_000,
    errorThrottleMs: intEnv('ERROR_THROTTLE_MINUTES', 30, 1, 1440) * 60_000,
    errorStateFile:
      process.env.ERROR_STATE_FILE?.trim() || join(dirname(stateFile), 'errors.json'),
    gql: boolEnv('GQL_ENABLED', true)
      ? {
          url: process.env.GQL_URL?.trim() || 'https://production-graphql.olx.ua/graphql',
          categoryId: (process.env.GQL_CATEGORY_ID ?? '101').trim(),
          cityId: (process.env.GQL_CITY_ID ?? '').trim(),
          priceFrom,
          priceTo,
          distanceKm,
          maxDistanceKm: guardDistanceKm,
          maxPages: intEnv('GQL_MAX_PAGES', 10, 1, 10),
        }
      : undefined,
    fast: boolEnv('FAST_LANE_ENABLED', true)
      ? {
          enabled: true,
          fullScanMs: intEnv('FULL_SCAN_MINUTES', 2, 1, 1440) * 60_000,
          logFile: process.env.CYCLE_LOG_FILE?.trim() || join(stateDir, 'cycles.jsonl'),
          rest: {
            enabled: boolEnv('REST_ENABLED', true),
            curlBin: process.env.CURL_BIN?.trim() || (process.platform === 'win32' ? 'curl.exe' : 'curl'),
            url: process.env.REST_URL?.trim() || 'https://www.olx.ua/api/v1/offers',
            categoryId: (process.env.GQL_CATEGORY_ID ?? '101').trim(),
            cityId: (process.env.GQL_CITY_ID ?? '').trim(),
            distanceKm,
            priceFrom,
            priceTo,
            limit: intEnv('REST_LIMIT', 50, 1, 50),
          },
        }
      : undefined,
    ssrSafetyMs: intEnv('SSR_SAFETY_MINUTES', 30, 1, 1440) * 60_000,
    shadow: boolEnv('SHADOW_COMPARE', false)
      ? {
          file: process.env.SHADOW_FILE?.trim() || join(stateDir, 'shadow.jsonl'),
          stateFile: join(stateDir, 'shadow-state.json'),
          intervalMs: intEnv('SHADOW_INTERVAL_MINUTES', 10, 1, 1440) * 60_000,
          maxAgeHours: intEnv('SHADOW_MAX_AGE_HOURS', 48, 1, 720),
          maxDistanceKm:
            optionalFloatEnv('SHADOW_MAX_DISTANCE_KM', 1, 200) ?? guardDistanceKm,
          categoryId: (process.env.SHADOW_CATEGORY_ID ?? '101').trim(),
          cityId: (process.env.GQL_CITY_ID ?? '').trim(),
          distanceKm,
          priceFrom,
          priceTo,
          ssrPages: intEnv('SHADOW_SSR_PAGES', 2, 1, 10),
          gqlUrl:
            process.env.SHADOW_GQL_URL?.trim() || 'https://production-graphql.olx.ua/graphql',
        }
      : undefined,
    dryRun: options.dryRun,
  };
}

/** Loads `.env` next to the process (falls back to a tiny parser on old Node). */
export function loadDotEnv(path = '.env'): void {
  if (!existsSync(path)) return;

  if (typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(path);
    return;
  }

  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (!key || rawValue === undefined) continue;
    const value = rawValue.replace(/^(['"])(.*)\1$/, '$2');
    if (process.env[key] === undefined) process.env[key] = value;
  }
}
