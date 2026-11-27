import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fetchListingPage } from '../olx/ssr.js';
import type { SsrAd } from '../olx/types.js';
import { log, warn } from '../util.js';
import { NEWEST_FIRST } from './gql.js';

/** Kyiv city centre, used to enforce the distance radius client-side. */
const KYIV = { lat: 50.4501, lon: 30.5234 };

export interface ShadowConfig {
  /** JSONL log with first-sight events and per-cycle stats. */
  file: string;
  /** Bookkeeping of ids already recorded per channel. */
  stateFile: string;
  /** How often the shadow probe runs (it is heavier than a normal cycle). */
  intervalMs: number;
  /** Only compare ads published within this window. */
  maxAgeHours: number;
  /** Optional guard: drop GQL ads farther than this from the city centre. */
  maxDistanceKm: number | null;
  categoryId: string;
  /** OLX city id; required for the server-side `distance` filter (Kyiv = 268). */
  cityId: string;
  /** Server-side radius (`distance`); null = rely on the client-side guard. */
  distanceKm: number | null;
  priceFrom: string | null;
  priceTo: string | null;
  /** SSR pages fetched by the shadow probe. */
  ssrPages: number;
  gqlUrl: string;
}

interface GqlAd {
  id: number;
  title: string;
  url: string;
  createdAt: string;
  lat: number | null;
  lon: number | null;
  price: string | null;
  city: string | null;
}

interface ShadowState {
  /** False until the first run has seeded the sets without emitting events. */
  bootstrapped?: boolean;
  ssr: number[];
  gql: number[];
}

interface FirstSight {
  type: 'first';
  ts: string;
  channel: 'ssr' | 'gql';
  id: number;
  createdAt: string;
  /** Minutes between publication and our observation. */
  lagMin: number;
  title: string;
  url: string;
  price: string | null;
  city: string | null;
  distanceKm: number | null;
}

const GQL_QUERY = `query OffersQuery($searchParameters: [SearchParameter!]!, $limit: Int!, $offset: Int!) {
  offers(searchParameters: $searchParameters, limit: $limit, offset: $offset) {
    totalCount
    nodes {
      __typename
      ... on GoodsOffer {
        id
        title
        url
        createdAt
        price { __typename ... on OfferPriceWithValue { values { currency amount label } } }
        location { city { name } }
        map { lat lon }
      }
    }
  }
}`;

function haversineKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

async function fetchGql(config: ShadowConfig): Promise<{ ads: GqlAd[]; ms: number; bytes: number; total: number }> {
  const started = Date.now();
  let bytes = 0;
  let total = 0;
  const ads = new Map<number, GqlAd>();
  const params: Array<{ key: string; value: string }> = [
    { key: 'category_id', value: config.categoryId },
  ];
  if (config.cityId) {
    params.push({ key: 'city_id', value: config.cityId });
  }
  params.push({ key: 'sort_by', value: NEWEST_FIRST });
  if (config.distanceKm !== null) {
    params.push({ key: 'distance', value: String(config.distanceKm) });
  }
  if (config.priceFrom) params.push({ key: 'filter_float_price:from', value: config.priceFrom });
  if (config.priceTo) params.push({ key: 'filter_float_price:to', value: config.priceTo });

  for (let offset = 0; offset < 500; offset += 50) {
    const response = await fetch(config.gqlUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        origin: 'https://www.olx.ua',
        referer: 'https://www.olx.ua/',
        'user-agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
      },
      body: JSON.stringify({
        query: GQL_QUERY,
        variables: { searchParameters: params, limit: 50, offset },
        operationName: 'OffersQuery',
      }),
    });
    const text = await response.text();
    bytes += text.length;
    if (!response.ok) throw new Error(`GQL HTTP ${response.status}: ${text.slice(0, 200)}`);

    const json = JSON.parse(text) as {
      errors?: Array<{ message?: string }>;
      data?: { offers?: { totalCount?: number; nodes?: Array<Record<string, unknown> | null> } };
    };
    if (json.errors?.length) throw new Error(`GQL error: ${json.errors[0]?.message ?? 'unknown'}`);

    const offers = json.data?.offers;
    total = offers?.totalCount ?? total;
    const nodes = (offers?.nodes ?? []).filter((node): node is Record<string, unknown> => Boolean(node));
    if (nodes.length === 0) break;

    for (const node of nodes) {
      const id = Number(node.id);
      if (!Number.isFinite(id)) continue;
      const values = ((node.price as { values?: Array<{ currency?: string; label?: string }> })?.values ?? []);
      const uah = values.find((v) => v.currency === 'UAH') ?? values[0];
      ads.set(id, {
        id,
        title: String(node.title ?? ''),
        url: String(node.url ?? ''),
        createdAt: String(node.createdAt ?? ''),
        lat: Number((node.map as { lat?: number })?.lat ?? NaN) || null,
        lon: Number((node.map as { lon?: number })?.lon ?? NaN) || null,
        price: uah?.label ?? null,
        city: (node.location as { city?: { name?: string } })?.city?.name ?? null,
      });
    }

    if (total && offset + 50 >= total) break;
  }

  return { ads: [...ads.values()], ms: Date.now() - started, bytes, total };
}

async function fetchSsr(config: ShadowConfig, url: URL): Promise<{ ads: SsrAd[]; ms: number; pages: number }> {
  const started = Date.now();
  const ads = new Map<number, SsrAd>();
  let pages = 0;

  for (let page = 1; page <= config.ssrPages; page++) {
    const listing = await fetchListingPage(url, page);
    pages += 1;
    for (const ad of listing.ads) ads.set(ad.id, ad);
    if (!listing.totalPages || page >= listing.totalPages) break;
  }

  return { ads: [...ads.values()], ms: Date.now() - started, pages };
}

function inWindow(createdAt: string, maxAgeHours: number): boolean {
  const time = new Date(createdAt).getTime();
  if (Number.isNaN(time)) return false;
  const age = Date.now() - time;
  return age >= 0 && age <= maxAgeHours * 3_600_000;
}

async function loadShadowState(path: string): Promise<ShadowState> {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as Partial<ShadowState>;
    return {
      bootstrapped: Boolean(parsed.bootstrapped),
      ssr: Array.isArray(parsed.ssr) ? parsed.ssr.filter((id): id is number => typeof id === 'number') : [],
      gql: Array.isArray(parsed.gql) ? parsed.gql.filter((id): id is number => typeof id === 'number') : [],
    };
  } catch {
    return { bootstrapped: false, ssr: [], gql: [] };
  }
}

async function saveShadowState(path: string, state: ShadowState): Promise<void> {
  const cap = 20_000;
  if (state.ssr.length > cap) state.ssr = state.ssr.slice(-cap);
  if (state.gql.length > cap) state.gql = state.gql.slice(-cap);
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, JSON.stringify(state), 'utf8');
  await rename(tmp, path);
}

async function appendJsonl(path: string, rows: unknown[]): Promise<void> {
  if (rows.length === 0) return;
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, rows.map((row) => JSON.stringify(row)).join('\n') + '\n', 'utf8');
}

/**
 * Shadow comparison: fetches the same search via SSR and via OLX's GraphQL
 * gateway, then records the first time each channel saw every recent ad.
 * Never alerts; only logs to `file` (JSONL) and the journal.
 */
export async function runShadow(config: ShadowConfig, url: URL): Promise<void> {
  const startedAt = new Date().toISOString();
  const state = await loadShadowState(config.stateFile);
  /** First run only seeds the sets: existing ads are not "first sightings". */
  const baseline = !state.bootstrapped;
  const ssrSeen = new Set(state.ssr);
  const gqlSeen = new Set(state.gql);
  const events: unknown[] = [];

  const [ssr, gql] = await Promise.all([
    fetchSsr(config, url),
    fetchGql(config).catch((error: unknown) => {
      warn(`Shadow GQL failed: ${(error as Error).message}`);
      return null;
    }),
  ]);

  const gqlAds = (gql?.ads ?? [])
    .map((ad) => ({
      ...ad,
      distanceKm: ad.lat && ad.lon ? haversineKm(KYIV, { lat: ad.lat, lon: ad.lon }) : null,
    }))
    .filter(
      (ad) =>
        config.maxDistanceKm === null ||
        ad.distanceKm === null ||
        ad.distanceKm <= config.maxDistanceKm,
    );

  const gqlIds = new Set(gqlAds.map((ad) => ad.id));

  for (const ad of ssr.ads) {
    if (ssrSeen.has(ad.id) || !inWindow(ad.createdTime ?? '', config.maxAgeHours)) continue;
    ssrSeen.add(ad.id);
    if (baseline) continue;
    const distanceKm =
      ad.map?.lat && ad.map?.lon ? haversineKm(KYIV, { lat: ad.map.lat, lon: ad.map.lon }) : null;
    const event: FirstSight = {
      type: 'first',
      ts: new Date().toISOString(),
      channel: 'ssr',
      id: ad.id,
      createdAt: ad.createdTime ?? '',
      lagMin: Math.round((Date.now() - new Date(ad.createdTime ?? 0).getTime()) / 60_000),
      title: ad.title ?? '',
      url: ad.url,
      price: ad.price?.displayValue ?? null,
      city: ad.location?.cityName ?? null,
      distanceKm: distanceKm === null ? null : Math.round(distanceKm * 10) / 10,
    };
    events.push(event);
    log(`Shadow first [SSR] #${ad.id} lag ${event.lagMin} min: ${event.title.slice(0, 60)}`);
  }

  for (const ad of gqlAds) {
    if (gqlSeen.has(ad.id) || !inWindow(ad.createdAt, config.maxAgeHours)) continue;
    gqlSeen.add(ad.id);
    if (baseline) continue;
    const event: FirstSight = {
      type: 'first',
      ts: new Date().toISOString(),
      channel: 'gql',
      id: ad.id,
      createdAt: ad.createdAt,
      lagMin: Math.round((Date.now() - new Date(ad.createdAt).getTime()) / 60_000),
      title: ad.title,
      url: ad.url,
      price: ad.price,
      city: ad.city,
      distanceKm: ad.distanceKm === null ? null : Math.round(ad.distanceKm * 10) / 10,
    };
    events.push(event);
    log(`Shadow first [GQL] #${ad.id} lag ${event.lagMin} min: ${event.title.slice(0, 60)}`);
  }

  const ssrIds = new Set(ssr.ads.map((ad) => ad.id));
  const overlap = [...ssrIds].filter((id) => gqlIds.has(id)).length;
  const firstSsr = events.filter((e) => (e as FirstSight).channel === 'ssr').length;
  const firstGql = events.filter((e) => (e as FirstSight).channel === 'gql').length;

  events.push({
    type: 'cycle',
    ts: startedAt,
    baseline,
    ssr: { ms: ssr.ms, count: ssr.ads.length, pages: ssr.pages },
    gql: gql ? { ms: gql.ms, bytes: gql.bytes, count: gqlAds.length, total: gql.total } : null,
    overlap,
    onlySsr: ssrIds.size - overlap,
    onlyGql: gqlIds.size - overlap,
    firstSsr,
    firstGql,
  });

  await appendJsonl(config.file, events);
  state.ssr = [...ssrSeen];
  state.gql = [...gqlSeen];
  state.bootstrapped = true;
  await saveShadowState(config.stateFile, state);

  log(
    `${baseline ? 'Shadow baseline' : 'Shadow'}: SSR ${ssr.ads.length} ads in ${ssr.ms} ms (${ssr.pages}p) | ` +
      `GQL ${gql ? `${gqlAds.length} ads in ${gql.ms} ms (${gql.bytes} B)` : 'failed'} | ` +
      `${baseline ? 'seeded without events' : `overlap ${overlap}, first SSR ${firstSsr}, first GQL ${firstGql}`}.`,
  );
}
