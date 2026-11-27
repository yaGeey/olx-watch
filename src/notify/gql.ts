import type { SsrAd } from '../olx/types.js';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

/**
 * OLX's `offers` defaults to relevance order, which can bury a brand-new ad
 * hundreds of rows deep. `created_at:desc` is the only sort key the API
 * honours (`order`, `sort` and unknown keys are silently ignored). It ranks by
 * activity (effectively last refresh), so new ads and freshly bumped ads both
 * surface at the top. Bumped old ads are already in `state.seen`.
 */
export const NEWEST_FIRST = 'created_at:desc';

/** Kyiv city centre, used to reproduce OLX's `dist` filter client-side. */
const KYIV = { lat: 50.4501, lon: 30.5234 };

export interface GqlConfig {
  url: string;
  categoryId: string;
  /** OLX city id; required for the server-side `distance` filter (Kyiv = 268). */
  cityId: string;
  priceFrom: string | null;
  priceTo: string | null;
  /**
   * Server-side radius passed as `distance` (kilometres). OLX applies its own
   * notion of distance: `distance=15` still returns Brovary/Irpin/Bucha, exactly
   * like the SSR `search[dist]=15` listing. Null disables it.
   */
  distanceKm: number | null;
  /**
   * Optional client-side guard, used only when `distanceKm` is null and this is
   * explicitly configured. Null means no distance filtering (all Ukraine).
   */
  maxDistanceKm: number | null;
  /** Hard cap on 50-item pages per request. */
  maxPages: number;
}

export interface GqlResult {
  ads: SsrAd[];
  ms: number;
  bytes: number;
  /** `totalCount`; OLX caps it at 1000. */
  total: number;
  /** `visibleTotalCount`: the real number of matches (can exceed 1000). */
  visibleTotal: number;
  pages: number;
  /** Ads dropped by the client-side distance filter. */
  filteredByDistance: number;
}

interface GqlPriceValue {
  currency?: string | null;
  amount?: number | null;
  label?: string | null;
}

interface GqlNode {
  id?: string | number;
  title?: string | null;
  description?: string | null;
  url?: string | null;
  createdAt?: string | null;
  lastRefreshedAt?: string | null;
  expiresAt?: string | null;
  category?: { id?: number | null; type?: string | null } | null;
  location?: {
    city?: { name?: string | null } | null;
    district?: { name?: string | null } | null;
    region?: { name?: string | null } | null;
  } | null;
  map?: { lat?: number | null; lon?: number | null } | null;
  photos?: Array<{ url?: string | null } | null> | null;
  attributes?: Array<{
    key?: string | null;
    name?: string | null;
    type?: string | null;
    value?: { label?: string | null } | null;
  } | null> | null;
  price?: {
    __typename?: string;
    kind?: string | null;
    isNegotiable?: boolean | null;
    values?: GqlPriceValue[] | null;
  } | null;
  contact?: {
    contactPersonName?: string | null;
    phone?: boolean | string | null;
    protectPhone?: boolean | null;
    chat?: boolean | null;
    negotiation?: boolean | null;
    courier?: boolean | null;
  } | null;
  owner?: {
    legacyId?: number | null;
    uuid?: string | null;
    name?: string | null;
    companyName?: string | null;
    isOnline?: boolean | null;
    b2cBusinessPage?: boolean | null;
    shopSubdomain?: string | null;
  } | null;
  legacyPromotion?: {
    b2cAdPage?: boolean | null;
    highlighted?: boolean | null;
    topAd?: boolean | null;
    premiumAdPage?: boolean | null;
    options?: string[] | null;
  } | null;
  legacyDelivery?: { rock?: { active?: boolean | null; mode?: string | null } | null } | null;
  gpsr?: { available?: boolean | null } | null;
}

const OFFERS_QUERY = `query OffersQuery($searchParameters: [SearchParameter!]!, $limit: Int!, $offset: Int!) {
  offers(searchParameters: $searchParameters, limit: $limit, offset: $offset) {
    totalCount
    visibleTotalCount
    nodes {
      __typename
      ... on GoodsOffer {
        id
        title
        description
        url
        createdAt
        lastRefreshedAt
        expiresAt
        category { id type }
        location { city { name } district { name } region { name } }
        map { lat lon }
        attributes {
          key
          name
          type
          value { __typename ... on OfferAttributeGenericValue { label } }
        }
        price {
          __typename
          ... on OfferPriceWithValue {
            kind
            isNegotiable
            values { currency amount label }
          }
        }
        contact { contactPersonName phone protectPhone chat negotiation courier }
        owner {
          legacyId
          uuid
          name
          companyName
          isOnline
          shopSubdomain
          b2cBusinessPage
        }
        legacyPromotion { b2cAdPage highlighted topAd premiumAdPage options }
        legacyDelivery { rock { active mode } }
        gpsr { available }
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

/** GraphQL goods node → the SSR ad shape, so normalize/alert/AI code is shared. */
function toSsrAd(node: GqlNode): SsrAd {
  const values = node.price?.values ?? [];
  const uah = values.find((value) => value.currency === 'UAH') ?? values[0];
  const kind = (node.price?.kind ?? '').toUpperCase();
  const owner = node.owner ?? null;
  const shopSubdomain = owner?.shopSubdomain ?? null;

  return {
    id: Number(node.id),
    title: node.title ?? null,
    description: node.description ?? null,
    url: node.url ?? '',
    isBusiness: Boolean(shopSubdomain) || Boolean(owner?.b2cBusinessPage),
    status: 'active',
    createdTime: node.createdAt ?? null,
    lastRefreshTime: node.lastRefreshedAt ?? null,
    validToTime: node.expiresAt ?? null,
    protectPhone: Boolean(node.contact?.protectPhone),
    isGpsrAvailable: Boolean(node.gpsr?.available),
    category: node.category
      ? { id: node.category.id ?? null, type: node.category.type ?? null }
      : null,
    map: node.map
      ? { lat: node.map.lat ?? null, lon: node.map.lon ?? null, radius: null, zoom: null }
      : null,
    location: {
      cityName: node.location?.city?.name ?? null,
      districtName: node.location?.district?.name ?? null,
      regionName: node.location?.region?.name ?? null,
    },
    photos: [],
    params: (node.attributes ?? [])
      .filter((attribute): attribute is NonNullable<typeof attribute> => Boolean(attribute?.key))
      .map((attribute) => ({
        key: attribute.key ?? '',
        name: attribute.name ?? null,
        type: attribute.type ?? null,
        value: attribute.value?.label ?? null,
        normalizedValue: null,
      })),
    price: {
      displayValue: uah?.label ?? null,
      budget: kind === 'BUDGET',
      free: kind === 'FREE',
      exchange: kind === 'EXCHANGE',
      regularPrice: {
        value: typeof uah?.amount === 'number' ? uah.amount : null,
        currencyCode: uah?.currency ?? null,
        currencySymbol: null,
        negotiable: Boolean(node.price?.isNegotiable),
      },
    },
    user: owner
      ? {
          id: owner.legacyId ?? null,
          uuid: owner.uuid ?? null,
          name: owner.name ?? null,
          company_name: owner.companyName ?? null,
          isOnline: owner.isOnline ?? null,
          b2c_business_page: owner.b2cBusinessPage ?? null,
        }
      : null,
    shop: shopSubdomain ? { subdomain: shopSubdomain } : null,
    contact: {
      name: node.contact?.contactPersonName ?? null,
      phone: node.contact?.phone ?? null,
      chat: node.contact?.chat ?? null,
      courier: node.contact?.courier ?? null,
      negotiation: node.contact?.negotiation ?? null,
    },
    promotion: {
      highlighted: node.legacyPromotion?.highlighted ?? null,
      top_ad: node.legacyPromotion?.topAd ?? null,
      premium_ad_page: node.legacyPromotion?.premiumAdPage ?? null,
      b2c_ad_page: node.legacyPromotion?.b2cAdPage ?? null,
      options: node.legacyPromotion?.options ?? null,
    },
    delivery: {
      rock: {
        active: node.legacyDelivery?.rock?.active ?? null,
        mode: node.legacyDelivery?.rock?.mode ?? null,
      },
    },
  };
}

export interface GqlFetchOptions {
  /** OLX cursor that puts ads newer than this id first. Used by the fast lane. */
  lastSeenId?: number;
  /** Override the configured page cap (the fast lane fetches one page). */
  maxPages?: number;
}

export async function fetchGqlAds(
  config: GqlConfig,
  options: GqlFetchOptions = {},
): Promise<GqlResult> {
  const started = Date.now();
  let bytes = 0;
  let total = 0;
  let visibleTotal = 0;
  let pages = 0;
  let filteredByDistance = 0;
  const ads = new Map<number, SsrAd>();

  const searchParameters: Array<{ key: string; value: string }> = [
    { key: 'category_id', value: config.categoryId },
  ];
  if (config.cityId) {
    searchParameters.push({ key: 'city_id', value: config.cityId });
  }
  searchParameters.push({ key: 'sort_by', value: NEWEST_FIRST });
  if (config.distanceKm !== null) {
    searchParameters.push({ key: 'distance', value: String(config.distanceKm) });
  }
  if (config.priceFrom) {
    searchParameters.push({ key: 'filter_float_price:from', value: config.priceFrom });
  }
  if (config.priceTo) {
    searchParameters.push({ key: 'filter_float_price:to', value: config.priceTo });
  }
  if (options.lastSeenId !== undefined && Number.isFinite(options.lastSeenId) && options.lastSeenId > 0) {
    searchParameters.push({ key: 'last_seen_id', value: String(Math.floor(options.lastSeenId)) });
  }

  const pageLimit = options.maxPages ?? config.maxPages;
  for (let page = 0; page < pageLimit; page++) {
    const offset = page * 50;
    const response = await fetch(config.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        origin: 'https://www.olx.ua',
        referer: 'https://www.olx.ua/',
        'user-agent': USER_AGENT,
      },
      body: JSON.stringify({
        query: OFFERS_QUERY,
        variables: { searchParameters, limit: 50, offset },
        operationName: 'OffersQuery',
      }),
    });
    const text = await response.text();
    bytes += text.length;
    pages += 1;

    if (!response.ok) {
      throw new Error(`GraphQL HTTP ${response.status}: ${text.slice(0, 200)}`);
    }

    let json: {
      errors?: Array<{ message?: string }>;
      data?: {
        offers?: {
          totalCount?: number;
          visibleTotalCount?: number;
          nodes?: Array<GqlNode | null>;
        };
      };
    };
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`GraphQL returned non-JSON: ${text.slice(0, 200)}`);
    }
    if (json.errors?.length) {
      throw new Error(`GraphQL error: ${json.errors[0]?.message ?? 'unknown'}`);
    }

    const offers = json.data?.offers;
    total = offers?.totalCount ?? total;
    visibleTotal = offers?.visibleTotalCount ?? visibleTotal;
    const nodes = (offers?.nodes ?? []).filter((node): node is GqlNode => Boolean(node?.id));
    if (nodes.length === 0) break;

    for (const node of nodes) {
      const id = Number(node.id);
      if (!Number.isFinite(id)) continue; // promoted slots come back as null
      const lat = node.map?.lat;
      const lon = node.map?.lon;
      const distanceKm =
        typeof lat === 'number' && typeof lon === 'number' ? haversineKm(KYIV, { lat, lon }) : null;
      // When the server-side radius is active, trust OLX's own notion of distance
      // (it is looser than a straight-line circle: suburbs remain included).
      if (
        config.distanceKm === null &&
        config.maxDistanceKm !== null &&
        distanceKm !== null &&
        distanceKm > config.maxDistanceKm
      ) {
        filteredByDistance += 1;
        continue;
      }
      ads.set(id, toSsrAd(node));
    }

    if (total > 0 && offset + 50 >= total) break;
  }

  return {
    ads: [...ads.values()],
    ms: Date.now() - started,
    bytes,
    total,
    visibleTotal: visibleTotal || total,
    pages,
    filteredByDistance,
  };
}
