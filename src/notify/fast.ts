import type { SsrAd } from '../olx/types.js';
import { warn } from '../util.js';
import type { WatchConfig } from './config.js';
import { fetchGqlAds } from './gql.js';
import { fetchRestAds, type RestConfig } from './rest.js';

/** Kyiv city centre, used for the same client-side guard as the GQL path. */
const KYIV = { lat: 50.4501, lon: 30.5234 };

export interface FastConfig {
  enabled: boolean;
  /** How often to run a full GQL/SSR safety scan while the fast lane runs. */
  fullScanMs: number;
  /** JSONL log with per-cycle channel stats and first-sight events. */
  logFile: string;
  rest: RestConfig;
}

export interface FastChannelStats {
  channel: 'gql' | 'rest';
  ok: boolean;
  ms: number;
  bytes: number;
  count: number;
  newIndices: number | null;
  /** REST ads dropped by the client-side distance guard. */
  filteredByDistance?: number;
  error?: string;
}

export interface FastResult {
  ads: SsrAd[];
  channels: FastChannelStats[];
  /** Which channels returned each ad id in this cycle. */
  sources: Map<number, string[]>;
  merged: number;
}

interface JobOk {
  channel: 'gql' | 'rest';
  ads: SsrAd[];
  ms: number;
  bytes: number;
  newIndices: number | null;
}

function publicationMs(ad: SsrAd): number {
  const iso = ad.lastRefreshTime ?? ad.createdTime;
  if (!iso) return 0;
  const ms = new Date(iso).getTime();
  return Number.isNaN(ms) ? 0 : ms;
}

function haversineKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/**
 * Polls both search channels in parallel with the same `last_seen_id` cursor
 * and merges the results by ad id.
 *
 * The fast lane is deliberately not a replacement for the full scan: OLX ids
 * are assigned when a draft is created, so a draft published later can have an
 * id below the cursor. `FULL_SCAN_MINUTES` is the safety net for those.
 */
export async function fetchFast(config: WatchConfig, lastSeenId: number): Promise<FastResult> {
  if (!config.fast) throw new Error('Fast lane is not configured');

  const jobs: Array<Promise<JobOk>> = [];
  const jobChannels: Array<'gql' | 'rest'> = [];
  if (config.gql) {
    jobs.push(
      fetchGqlAds(config.gql, { lastSeenId, maxPages: 1 }).then((result) => ({
        channel: 'gql' as const,
        ads: result.ads,
        ms: result.ms,
        bytes: result.bytes,
        newIndices: null,
      })),
    );
    jobChannels.push('gql');
  }
  if (config.fast.rest.enabled) {
    jobs.push(
      fetchRestAds(config.fast.rest, lastSeenId).then((result) => ({
        channel: 'rest' as const,
        ads: result.ads,
        ms: result.ms,
        bytes: result.bytes,
        newIndices: result.newIndices.length > 0 ? result.newIndices.length : null,
      })),
    );
    jobChannels.push('rest');
  }

  if (jobs.length === 0) {
    throw new Error('Fast lane has no enabled channels (GQL and REST are both off)');
  }

  const settled = await Promise.allSettled(jobs);
  const channels: FastChannelStats[] = [];
  const merged = new Map<number, SsrAd>();
  const sources = new Map<number, Set<string>>();
  let successful = 0;

  for (let index = 0; index < settled.length; index++) {
    const outcome = settled[index]!;
    const jobChannel = jobChannels[index]!;
    if (outcome.status === 'fulfilled') {
      successful += 1;
      const job = outcome.value;
      let ads = job.ads;
      let filteredByDistance = 0;

      // GQL already applies the guard; REST needs the same filter when the
      // server-side distance is disabled (OLX's REST distance is also soft).
      if (
        job.channel === 'rest' &&
        config.gql &&
        config.gql.distanceKm === null &&
        config.gql.maxDistanceKm !== null
      ) {
        const maxDistanceKm = config.gql.maxDistanceKm;
        ads = ads.filter((ad) => {
          const lat = ad.map?.lat;
          const lon = ad.map?.lon;
          if (typeof lat !== 'number' || typeof lon !== 'number') return true;
          const distance = haversineKm(KYIV, { lat, lon });
          if (distance <= maxDistanceKm) return true;
          filteredByDistance += 1;
          return false;
        });
        if (filteredByDistance > 0) {
          warn(`Fast REST: dropped ${filteredByDistance} ads beyond ${config.gql.maxDistanceKm} km.`);
        }
      }

      channels.push({
        channel: job.channel,
        ok: true,
        ms: job.ms,
        bytes: job.bytes,
        count: job.ads.length,
        newIndices: job.newIndices,
        ...(filteredByDistance > 0 ? { filteredByDistance } : {}),
      });

      for (const ad of ads) {
        const existing = merged.get(ad.id);
        if (!existing || publicationMs(ad) > publicationMs(existing)) merged.set(ad.id, ad);
        const set = sources.get(ad.id) ?? new Set<string>();
        set.add(job.channel);
        sources.set(ad.id, set);
      }
    } else {
      const error = outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
      channels.push({
        channel: jobChannel,
        ok: false,
        ms: 0,
        bytes: 0,
        count: 0,
        newIndices: null,
        error,
      });
    }
  }

  if (successful === 0) {
    throw new Error(
      `Fast lane failed on both channels: ${channels.map((channel) => `${channel.channel}: ${channel.error ?? 'unknown'}`).join('; ')}`,
    );
  }

  return {
    ads: [...merged.values()],
    channels,
    sources: new Map([...sources.entries()].map(([id, set]) => [id, [...set]])),
    merged: merged.size,
  };
}
