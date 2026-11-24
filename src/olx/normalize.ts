import { htmlToText } from '../util.js';
import type { RawLocation, RawOffer, RawParam, RawPriceValue, RawUser } from './types.js';

export interface LotPrice {
  /** Numeric amount, `null` for "Обмін"/"Договірна"/free listings. */
  amount: number | null;
  currency: string | null;
  /** `price` | `exchange` | `free` | `arranged` | ... */
  type: string | null;
  negotiable: boolean;
  arranged: boolean;
  budget: boolean;
  /** Ready-to-show label from OLX, e.g. "29 000 грн." */
  label: string | null;
  convertedAmount: number | null;
  convertedCurrency: string | null;
  previousAmount: number | null;
  previousLabel: string | null;
}

export interface LotAttribute {
  key: string;
  name: string;
  type: string | null;
  /** Machine value (`used`, `2272`, ...). */
  value: string | null;
  /** Human readable value (`Вживане`, `Sony PlayStation`, ...). */
  label: string | null;
}

export interface LotPhoto {
  /** Ready-to-use image URL (1000×800 crop). */
  url: string;
  /** Original OLX template with `{width}`/`{height}` placeholders. */
  template: string;
  width: number | null;
  height: number | null;
}

export interface LotSeller {
  id: number | null;
  uuid: string | null;
  name: string | null;
  companyName: string | null;
  /** `business` listings (shop / company). */
  isBusiness: boolean;
  hasBusinessPage: boolean;
  isOnline: boolean;
  lastSeen: string | null;
  memberSince: string | null;
  accountCreated: string | null;
  sellerType: string | null;
  verificationStatus: string | null;
  otherAdsEnabled: boolean | null;
  logo: string | null;
  photo: string | null;
  shopSubdomain: string | null;
}

export interface LotContact {
  name: string | null;
  phoneAvailable: boolean;
  /** Actual number, when OLX exposes it in markup (usually it is only a flag). */
  phone: string | null;
  chatAvailable: boolean;
  courierAvailable: boolean;
  negotiation: boolean;
  phoneProtected: boolean;
}

export interface Lot {
  id: number;
  url: string;
  title: string;
  /** Plain text description (line breaks preserved). */
  description: string;
  /** Original description markup as returned by OLX. */
  descriptionHtml: string;

  price: LotPrice;
  /** All non-price parameters (state, brand, etc.). */
  attributes: LotAttribute[];

  categoryId: number | null;
  categoryType: string | null;

  city: string | null;
  district: string | null;
  region: string | null;
  /** Map pin, when the seller provided a location. */
  latitude: number | null;
  longitude: number | null;

  photos: LotPhoto[];
  photoCount: number;

  seller: LotSeller;
  contact: LotContact;

  business: boolean;
  status: string | null;
  offerType: string | null;
  externalUrl: string | null;

  /** ISO timestamps straight from OLX. */
  postedAt: string | null;
  refreshedAt: string | null;
  expiresAt: string | null;
  bumpedAt: string | null;

  promotion: string[];
  isHighlighted: boolean;
  isTopAd: boolean;
  isUrgent: boolean;
  isPremium: boolean;

  deliveryAvailable: boolean;
  delivery: Record<string, unknown> | null;
  safeDeal: Record<string, unknown> | null;

  /** Full original API object (`--raw`). */
  raw?: unknown;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function toNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function toStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function isPriceParam(param: RawParam): boolean {
  return param.key === 'price' || param.type === 'price';
}

function normalizePrice(param: RawParam | undefined): LotPrice {
  const value = asRecord(param?.value) as Partial<RawPriceValue> | null;
  const amount = toNumber(value?.value);
  const type = toStringOrNull(value?.type);

  return {
    amount,
    currency: toStringOrNull(value?.currency),
    type,
    negotiable: Boolean(value?.negotiable),
    arranged: Boolean(value?.arranged) || type === 'arranged',
    budget: Boolean(value?.budget),
    label: toStringOrNull(value?.label),
    convertedAmount: toNumber(value?.converted_value),
    convertedCurrency: toStringOrNull(value?.converted_currency),
    previousAmount: toNumber(value?.previous_value),
    previousLabel: toStringOrNull(value?.previous_label),
  };
}

function normalizeAttribute(param: RawParam): LotAttribute {
  const value = asRecord(param.value);
  const label = toStringOrNull(value?.label);
  const machineValue = toStringOrNull(value?.key) ?? toStringOrNull(value?.value);

  return {
    key: param.key,
    name: param.name ?? param.key,
    type: param.type ?? null,
    value: machineValue,
    label,
  };
}

const PHOTO_TEMPLATE = '{width}x{height}';

function normalizePhoto(photo: NonNullable<RawOffer['photos']>[number]): LotPhoto {
  const template = photo.link;
  return {
    url: template.split(PHOTO_TEMPLATE).join('1000x800'),
    template,
    width: toNumber(photo.width),
    height: toNumber(photo.height),
  };
}

function placeName(place: RawLocation['city'] | null | undefined): string | null {
  return place?.name ? place.name : null;
}

function normalizeSeller(user: RawUser | null | undefined, offer: RawOffer): LotSeller {
  return {
    id: toNumber(user?.id),
    uuid: toStringOrNull(user?.uuid),
    name: toStringOrNull(user?.name),
    companyName: toStringOrNull(user?.company_name),
    isBusiness: Boolean(offer.business),
    hasBusinessPage: Boolean(user?.b2c_business_page),
    isOnline: Boolean(user?.is_online),
    lastSeen: toStringOrNull(user?.last_seen),
    memberSince: toStringOrNull(user?.member_since),
    accountCreated: toStringOrNull(user?.created),
    sellerType: toStringOrNull(user?.seller_type),
    verificationStatus: toStringOrNull(user?.verification?.status),
    otherAdsEnabled: user?.other_ads_enabled ?? null,
    logo: toStringOrNull(user?.logo),
    photo: toStringOrNull(user?.photo),
    shopSubdomain: toStringOrNull(offer.shop?.subdomain),
  };
}

function collectPromotion(offer: RawOffer): string[] {
  const promotion = offer.promotion;
  const flags: Array<[string, unknown]> = [
    ['highlighted', promotion?.highlighted],
    ['top_ad', promotion?.top_ad],
    ['urgent', promotion?.urgent],
    ['premium_ad_page', promotion?.premium_ad_page],
    ['b2c_ad_page', promotion?.b2c_ad_page],
    ['seller_badge_x_years_with_olx', promotion?.seller_badge_x_years_with_olx],
  ];
  const result = flags.filter(([, enabled]) => Boolean(enabled)).map(([name]) => name);
  const options = Array.isArray(promotion?.options) ? promotion.options : [];
  for (const option of options) result.push(option);
  const applied = Array.isArray(offer.promotions_applied) ? offer.promotions_applied : [];
  for (const item of applied) {
    if (!result.includes(item)) result.push(item);
  }
  return result;
}

function deliveryActive(offer: RawOffer): boolean {
  const delivery = asRecord(offer.delivery);
  const rock = asRecord(delivery?.['rock']);
  if (rock && 'active' in rock) return Boolean(rock['active']);
  return Boolean(delivery && Object.keys(delivery).length > 0);
}

export interface NormalizeOptions {
  includeRaw?: boolean;
}

export function normalizeOffer(offer: RawOffer, options: NormalizeOptions = {}): Lot {
  const params = offer.params ?? [];
  const priceParam = params.find(isPriceParam);
  const photos = (offer.photos ?? []).map(normalizePhoto);

  const lot: Lot = {
    id: offer.id,
    url: offer.url,
    title: offer.title?.trim() ?? '',
    description: htmlToText(offer.description),
    descriptionHtml: offer.description ?? '',

    price: normalizePrice(priceParam),
    attributes: params.filter((param) => !isPriceParam(param)).map(normalizeAttribute),

    categoryId: toNumber(offer.category?.id),
    categoryType: toStringOrNull(offer.category?.type),

    city: placeName(offer.location?.city),
    district: placeName(offer.location?.district),
    region: placeName(offer.location?.region),
    latitude: toNumber(offer.map?.lat),
    longitude: toNumber(offer.map?.lon),

    photos,
    photoCount: photos.length,

    seller: normalizeSeller(offer.user, offer),
    contact: {
      name: toStringOrNull(offer.contact?.name),
      phoneAvailable: Boolean(offer.contact?.phone),
      phone: typeof offer.contact?.phone === 'string' ? offer.contact.phone : null,
      chatAvailable: Boolean(offer.contact?.chat),
      courierAvailable: Boolean(offer.contact?.courier),
      negotiation: Boolean(offer.contact?.negotiation),
      phoneProtected: Boolean(offer.protect_phone),
    },

    business: Boolean(offer.business),
    status: toStringOrNull(offer.status),
    offerType: toStringOrNull(offer.offer_type),
    externalUrl: toStringOrNull(offer.external_url),

    postedAt: toStringOrNull(offer.created_time),
    refreshedAt: toStringOrNull(offer.last_refresh_time),
    expiresAt: toStringOrNull(offer.valid_to_time),
    bumpedAt: toStringOrNull(offer.pushup_time),

    promotion: collectPromotion(offer),
    isHighlighted: Boolean(offer.promotion?.highlighted),
    isTopAd: Boolean(offer.promotion?.top_ad),
    isUrgent: Boolean(offer.promotion?.urgent),
    isPremium: Boolean(offer.promotion?.premium_ad_page),

    deliveryAvailable: deliveryActive(offer),
    delivery: asRecord(offer.delivery),
    safeDeal: asRecord(offer.safeDeal ?? offer.safedeal),
  };

  if (options.includeRaw) lot.raw = offer;
  return lot;
}
