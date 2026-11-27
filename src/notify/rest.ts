import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { RawOffer, RawOffersResponse, RawParam, SsrAd, SsrParam, SsrPrice } from '../olx/types.js';

const execFileAsync = promisify(execFile);

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

export interface RestConfig {
  enabled: boolean;
  /** `curl` on Linux, `curl.exe` on Windows. */
  curlBin: string;
  url: string;
  categoryId: string;
  cityId: string;
  distanceKm: number | null;
  priceFrom: string | null;
  priceTo: string | null;
  limit: number;
}

export interface RestResult {
  ads: SsrAd[];
  ms: number;
  bytes: number;
  total: number;
  visibleTotal: number;
  /** Positions in `data` that OLX marks as new for `last_seen_id` (if any). */
  newIndices: number[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function bool(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function toSsrParam(param: RawParam): SsrParam {
  const value = asRecord(param.value);
  const label = str(value?.label);
  const machine =
    str(value?.key) ??
    (typeof value?.value === 'string' ? value.value : null) ??
    (typeof param.value === 'string' ? param.value : null) ??
    (num(value?.value) !== null ? String(num(value?.value)) : null);

  return {
    key: param.key,
    name: param.name ?? null,
    type: param.type ?? null,
    value: label ?? machine,
    normalizedValue: machine,
  };
}

function toSsrPrice(offer: RawOffer): SsrPrice {
  const priceParam = (offer.params ?? []).find((param) => param.key === 'price');
  const raw = asRecord(priceParam?.value);
  const type = str(raw?.type);

  return {
    displayValue: str(raw?.label),
    budget: Boolean(raw?.budget),
    free: type === 'free',
    exchange: type === 'exchange',
    regularPrice: {
      value: num(raw?.value),
      currencyCode: str(raw?.currency),
      currencySymbol: null,
      negotiable: Boolean(raw?.negotiable),
    },
  };
}

/** Maps one REST `/api/v1/offers` item to the same shape the SSR/GQL paths use. */
export function rawOfferToSsrAd(offer: RawOffer): SsrAd {
  const location = offer.location;
  const user = offer.user;
  const promotion = offer.promotion;

  return {
    id: offer.id,
    title: offer.title ?? null,
    description: offer.description ?? null,
    url: offer.url,
    isBusiness: Boolean(offer.business),
    status: offer.status ?? null,
    externalUrl: offer.external_url ?? null,
    createdTime: offer.created_time ?? null,
    lastRefreshTime: offer.last_refresh_time ?? null,
    pushupTime: offer.pushup_time ?? null,
    validToTime: offer.valid_to_time ?? null,
    protectPhone: Boolean(offer.protect_phone),
    isGpsrAvailable: Boolean(offer.isGpsrAvailable),
    category: offer.category
      ? { id: num(offer.category.id), type: str(offer.category.type) }
      : null,
    map: offer.map
      ? {
          lat: num(offer.map.lat),
          lon: num(offer.map.lon),
          radius: num(offer.map.radius),
          zoom: num(offer.map.zoom),
        }
      : null,
    location: location
      ? {
          cityName: str(location.city?.name),
          cityId: num(location.city?.id),
          districtName: str(location.district?.name),
          districtId: num(location.district?.id),
          regionName: str(location.region?.name),
          regionId: num(location.region?.id),
        }
      : null,
    photos: (offer.photos ?? []).map((photo) => photo.link).filter((link): link is string => Boolean(link)),
    params: (offer.params ?? []).map(toSsrParam),
    price: toSsrPrice(offer),
    user: user
      ? {
          id: num(user.id),
          uuid: str(user.uuid),
          name: str(user.name),
          company_name: str(user.company_name),
          isOnline: bool(user.is_online),
          lastSeen: str(user.last_seen),
          memberSince: str(user.member_since) ?? str(user.created),
          created: str(user.created),
          sellerType: str(user.seller_type),
          otherAdsEnabled: bool(user.other_ads_enabled),
          b2c_business_page: bool(user.b2c_business_page),
          verification: user.verification ?? null,
        }
      : null,
    shop: offer.shop ? { subdomain: str(offer.shop.subdomain) } : null,
    contact: offer.contact
      ? {
          name: str(offer.contact.name),
          phone: offer.contact.phone ?? null,
          chat: bool(offer.contact.chat),
          courier: bool(offer.contact.courier),
          negotiation: bool(offer.contact.negotiation),
        }
      : null,
    promotion: promotion
      ? {
          highlighted: bool(promotion.highlighted),
          top_ad: bool(promotion.top_ad),
          urgent: bool(promotion.urgent),
          options: promotion.options ?? null,
          premium_ad_page: bool(promotion.premium_ad_page),
          b2c_ad_page: bool(promotion.b2c_ad_page),
          seller_badge_x_years_with_olx: bool(promotion.seller_badge_x_years_with_olx),
        }
      : null,
    delivery: offer.delivery ?? null,
    safedeal: offer.safedeal ?? offer.safeDeal ?? null,
  };
}

function snippet(body: string, max = 300): string {
  const plain = body.replace(/\s+/g, ' ').trim();
  return plain.length > max ? `${plain.slice(0, max)}…` : plain;
}

function buildUrl(config: RestConfig, lastSeenId: number): string {
  const url = new URL(config.url);
  url.searchParams.set('category_id', config.categoryId);
  if (config.cityId) url.searchParams.set('city_id', config.cityId);
  url.searchParams.set('sort_by', 'created_at:desc');
  url.searchParams.set('limit', String(config.limit));
  url.searchParams.set('offset', '0');
  if (config.distanceKm !== null) url.searchParams.set('distance', String(config.distanceKm));
  if (config.priceFrom) url.searchParams.set('filter_float_price:from', config.priceFrom);
  if (config.priceTo) url.searchParams.set('filter_float_price:to', config.priceTo);
  if (lastSeenId > 0) url.searchParams.set('last_seen_id', String(Math.floor(lastSeenId)));
  return url.toString();
}

/**
 * Fetches one page of OLX's REST search with `last_seen_id`.
 *
 * Node's fetch is blocked by CloudFront (TLS fingerprint), so this uses the
 * system `curl` binary, which passes in both the Windows and Linux environments
 * we deploy to. REST is heavier than GraphQL but has been observed to carry a
 * fresher search snapshot in some batches.
 */
export async function fetchRestAds(config: RestConfig, lastSeenId: number): Promise<RestResult> {
  const started = Date.now();
  const url = buildUrl(config, lastSeenId);
  const args = [
    '-sS',
    '--compressed',
    '--max-time',
    '20',
    '-w',
    '\\n%{http_code}',
    '-H',
    `user-agent: ${USER_AGENT}`,
    '-H',
    'accept: application/json',
    '-H',
    'accept-language: uk',
    '-H',
    'x-client: DESKTOP',
    '-H',
    'referer: https://www.olx.ua/',
    url,
  ];

  let stdout: string;
  try {
    ({ stdout } = await execFileAsync(config.curlBin, args, {
      maxBuffer: 20 * 1024 * 1024,
      windowsHide: true,
    }));
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr ?? '';
    throw new Error(`REST curl failed: ${snippet(stderr || (error as Error).message)}`);
  }

  const text = stdout.trimEnd();
  const marker = text.lastIndexOf('\n');
  const status = marker >= 0 ? Number(text.slice(marker + 1)) : 0;
  const body = marker >= 0 ? text.slice(0, marker) : text;

  if (status !== 200) {
    throw new Error(`REST HTTP ${status}: ${snippet(body)}`);
  }

  let json: RawOffersResponse;
  try {
    json = JSON.parse(body) as RawOffersResponse;
  } catch {
    throw new Error(`REST returned non-JSON: ${snippet(body)}`);
  }
  if (json.error) {
    throw new Error(`REST API error: ${snippet(JSON.stringify(json.error))}`);
  }

  const offers = (json.data ?? []).filter((offer): offer is RawOffer => Boolean(offer) && Number.isFinite(Number(offer.id)));
  const ads = offers.map(rawOfferToSsrAd);
  const newIndices = Array.isArray(json.metadata?.new)
    ? json.metadata.new.filter((index): index is number => typeof index === 'number')
    : [];

  return {
    ads,
    ms: Date.now() - started,
    bytes: Buffer.byteLength(body, 'utf8'),
    total: json.metadata?.total_elements ?? 0,
    visibleTotal: json.metadata?.visible_total_count ?? 0,
    newIndices,
  };
}
