/** Low-level shapes returned by OLX's internal REST API. */

export interface RawPhoto {
  id?: number;
  filename?: string;
  link: string;
  width?: number | null;
  height?: number | null;
  rotation?: number | null;
}

export interface RawPriceValue {
  value?: number | null;
  currency?: string | null;
  type?: string | null;
  label?: string | null;
  negotiable?: boolean | null;
  arranged?: boolean | null;
  budget?: boolean | null;
  converted_value?: number | null;
  converted_currency?: string | null;
  previous_value?: number | null;
  previous_label?: string | null;
}

export interface RawParam {
  key: string;
  name?: string;
  type?: string;
  value?: RawPriceValue | Record<string, unknown> | null;
}

export interface RawPlace {
  id?: number;
  name?: string;
  normalized_name?: string | null;
}

export interface RawLocation {
  city?: RawPlace | null;
  district?: RawPlace | null;
  region?: RawPlace | null;
}

export interface RawUser {
  id?: number;
  uuid?: string | null;
  name?: string | null;
  company_name?: string | null;
  about?: string | null;
  b2c_business_page?: boolean | null;
  is_online?: boolean | null;
  last_seen?: string | null;
  created?: string | null;
  member_since?: string | null;
  seller_type?: string | null;
  logo?: string | null;
  photo?: string | null;
  other_ads_enabled?: boolean | null;
  verification?: { status?: string | null } | null;
}

export interface RawOffer {
  id: number;
  url: string;
  title?: string | null;
  description?: string | null;
  status?: string | null;
  offer_type?: string | null;
  business?: boolean | null;
  external_url?: string | null;
  created_time?: string | null;
  last_refresh_time?: string | null;
  valid_to_time?: string | null;
  pushup_time?: string | null;
  category?: { id?: number; type?: string | null } | null;
  location?: RawLocation | null;
  map?: { lat?: number | null; lon?: number | null; radius?: number | null; zoom?: number | null } | null;
  photos?: RawPhoto[] | null;
  params?: RawParam[] | null;
  key_params?: RawParam[] | null;
  user?: RawUser | null;
  contact?: {
    name?: string | null;
    phone?: boolean | string | null;
    chat?: boolean | null;
    courier?: boolean | null;
    negotiation?: boolean | null;
  } | null;
  shop?: { subdomain?: string | null } | null;
  delivery?: Record<string, unknown> | null;
  safeDeal?: Record<string, unknown> | null;
  safedeal?: Record<string, unknown> | null;
  promotion?: {
    highlighted?: boolean | null;
    top_ad?: boolean | null;
    urgent?: boolean | null;
    options?: string[] | null;
    premium_ad_page?: boolean | null;
    b2c_ad_page?: boolean | null;
    seller_badge_x_years_with_olx?: boolean | null;
  } | null;
  promotions_applied?: string[] | null;
  protect_phone?: boolean | null;
  isGpsrAvailable?: boolean | null;
  ad_activation_source?: string | null;
}

/** Shapes from `window.__PRERENDERED_STATE__` (server-rendered listing HTML). */

export interface SsrPrice {
  budget?: boolean | null;
  free?: boolean | null;
  exchange?: boolean | null;
  displayValue?: string | null;
  regularPrice?: {
    value?: number | null;
    currencyCode?: string | null;
    currencySymbol?: string | null;
    negotiable?: boolean | null;
  } | null;
}

export interface SsrParam {
  key: string;
  name?: string | null;
  type?: string | null;
  /** Display value, e.g. "Вживане". */
  value?: string | null;
  /** Machine value, e.g. "used". */
  normalizedValue?: string | null;
}

export interface SsrUser {
  id?: number | null;
  uuid?: string | null;
  name?: string | null;
  photo?: string | null;
  logo?: string | null;
  company_name?: string | null;
  about?: string | null;
  isOnline?: boolean | null;
  lastSeen?: string | null;
  created?: string | null;
  memberSince?: string | null;
  sellerType?: string | null;
  otherAdsEnabled?: boolean | null;
  b2c_business_page?: boolean | null;
  socialNetworkAccountType?: string | null;
  verification?: { status?: string | null } | null;
}

export interface SsrAd {
  id: number;
  title?: string | null;
  description?: string | null;
  url: string;
  urlPath?: string | null;
  isBusiness?: boolean | null;
  isHighlighted?: boolean | null;
  isPromoted?: boolean | null;
  externalUrl?: string | null;
  status?: string | null;
  isActive?: boolean | null;
  createdTime?: string | null;
  lastRefreshTime?: string | null;
  pushupTime?: string | null;
  validToTime?: string | null;
  protectPhone?: boolean | null;
  isGpsrAvailable?: boolean | null;
  searchReason?: string | null;
  itemCondition?: string | null;
  originalLanguage?: string | null;
  category?: { id?: number | null; type?: string | null } | null;
  map?: { lat?: number | null; lon?: number | null; radius?: number | null; zoom?: number | null } | null;
  location?: {
    cityName?: string | null;
    cityId?: number | null;
    districtName?: string | null;
    districtId?: number | null;
    regionName?: string | null;
    regionId?: number | null;
    pathName?: string | null;
  } | null;
  price?: SsrPrice | null;
  params?: SsrParam[] | null;
  photos?: string[] | null;
  photosSet?: string[] | null;
  user?: SsrUser | null;
  shop?: { subdomain?: string | null } | null;
  contact?: {
    chat?: boolean | null;
    courier?: boolean | null;
    name?: string | null;
    negotiation?: boolean | null;
    phone?: boolean | string | null;
  } | null;
  delivery?: Record<string, unknown> | null;
  safedeal?: Record<string, unknown> | null;
  payAndShip?: Record<string, unknown> | null;
  promotion?: {
    highlighted?: boolean | null;
    top_ad?: boolean | null;
    urgent?: boolean | null;
    options?: string[] | null;
    premium_ad_page?: boolean | null;
    b2c_ad_page?: boolean | null;
    seller_badge_x_years_with_olx?: boolean | null;
  } | null;
}

export interface SsrListing {
  pageNumber?: number;
  totalElements?: number;
  visibleElements?: number;
  totalPages?: number;
  ads?: SsrAd[];
  links?: { first?: string; next?: string; self?: string } | null;
}

export interface SsrState {
  listing?: { listing?: SsrListing };
  categories?: unknown;
}

export interface RawOffersResponse {
  data?: RawOffer[];
  metadata?: {
    total_elements?: number;
    visible_total_count?: number;
    search_id?: string;
    /** Positions in `data` that OLX marks as new for `last_seen_id`. */
    new?: number[] | null;
    promoted?: unknown[];
    source?: unknown;
    adverts?: unknown;
  };
  links?: {
    self?: { href: string };
    next?: { href: string };
    first?: { href: string };
  };
  error?: {
    code?: number;
    title?: string;
    detail?: string;
    validation?: Array<{ field?: string; title?: string; detail?: string }>;
  };
}
