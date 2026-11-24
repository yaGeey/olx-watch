import { htmlToText } from '../util.js';
import type { Lot, LotAttribute, LotPhoto, LotPrice, LotSeller } from './normalize.js';
import type { SsrAd } from './types.js';

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

const SIZED = /;s=\d+x\d+(?:x\d+)?$/;

function normalizePhoto(template: string): LotPhoto {
  const sized = SIZED.test(template) ? template.replace(SIZED, ';s=1000x800') : template;
  return {
    url: sized,
    template: SIZED.test(template) ? template.replace(SIZED, ';s={width}x{height}') : template,
    width: null,
    height: null,
  };
}

function normalizePrice(ad: SsrAd): LotPrice {
  const price = ad.price;
  const label = str(price?.displayValue);
  const type = price?.exchange
    ? 'exchange'
    : price?.free
      ? 'free'
      : price?.budget
        ? 'budget'
        : 'price';

  return {
    amount: num(price?.regularPrice?.value),
    currency: str(price?.regularPrice?.currencyCode),
    type,
    negotiable: Boolean(price?.regularPrice?.negotiable),
    arranged: Boolean(label && /договірна|договорная|торг/i.test(label)),
    budget: Boolean(price?.budget),
    label,
    convertedAmount: null,
    convertedCurrency: null,
    previousAmount: null,
    previousLabel: null,
  };
}

function normalizeAttributes(ad: SsrAd): LotAttribute[] {
  return (ad.params ?? []).map((param) => ({
    key: param.key,
    name: param.name ?? param.key,
    type: param.type ?? null,
    value: str(param.normalizedValue),
    label: str(param.value),
  }));
}

function normalizeSeller(ad: SsrAd): LotSeller {
  const user = ad.user;
  return {
    id: num(user?.id),
    uuid: str(user?.uuid),
    name: str(user?.name),
    companyName: str(user?.company_name),
    isBusiness: Boolean(ad.isBusiness),
    hasBusinessPage: Boolean(user?.b2c_business_page),
    isOnline: Boolean(user?.isOnline),
    lastSeen: str(user?.lastSeen),
    memberSince: str(user?.memberSince),
    accountCreated: str(user?.created),
    sellerType: str(user?.sellerType),
    verificationStatus: str(user?.verification?.status),
    otherAdsEnabled: user?.otherAdsEnabled ?? null,
    logo: str(user?.logo),
    photo: str(user?.photo),
    shopSubdomain: str(ad.shop?.subdomain),
  };
}

function promotionFlags(ad: SsrAd): string[] {
  const promotion = ad.promotion;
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
  for (const option of options) if (!result.includes(option)) result.push(option);
  return result;
}

function deliveryActive(ad: SsrAd): boolean {
  const delivery = asRecord(ad.delivery);
  const rock = asRecord(delivery?.['rock']);
  if (rock && 'active' in rock) return Boolean(rock['active']);
  return Boolean(delivery && Object.keys(delivery).length > 0);
}

export function normalizeSsrAd(ad: SsrAd, options: { includeRaw?: boolean } = {}): Lot {
  const photos = (ad.photos ?? []).map(normalizePhoto);

  const lot: Lot = {
    id: ad.id,
    url: ad.url,
    title: ad.title?.trim() ?? '',
    description: htmlToText(ad.description),
    descriptionHtml: ad.description ?? '',

    price: normalizePrice(ad),
    attributes: normalizeAttributes(ad),

    categoryId: num(ad.category?.id),
    categoryType: str(ad.category?.type),

    city: str(ad.location?.cityName),
    district: str(ad.location?.districtName),
    region: str(ad.location?.regionName),
    latitude: num(ad.map?.lat),
    longitude: num(ad.map?.lon),

    photos,
    photoCount: photos.length,

    seller: normalizeSeller(ad),
    contact: {
      name: str(ad.contact?.name),
      phoneAvailable: Boolean(ad.contact?.phone),
      phone: typeof ad.contact?.phone === 'string' ? ad.contact.phone : null,
      chatAvailable: Boolean(ad.contact?.chat),
      courierAvailable: Boolean(ad.contact?.courier),
      negotiation: Boolean(ad.contact?.negotiation),
      phoneProtected: Boolean(ad.protectPhone),
    },

    business: Boolean(ad.isBusiness),
    status: str(ad.status),
    offerType: null,
    externalUrl: str(ad.externalUrl),

    postedAt: str(ad.createdTime),
    refreshedAt: str(ad.lastRefreshTime),
    expiresAt: str(ad.validToTime),
    bumpedAt: str(ad.pushupTime),

    promotion: promotionFlags(ad),
    isHighlighted: Boolean(ad.promotion?.highlighted ?? ad.isHighlighted),
    isTopAd: Boolean(ad.promotion?.top_ad),
    isUrgent: Boolean(ad.promotion?.urgent),
    isPremium: Boolean(ad.promotion?.premium_ad_page),

    deliveryAvailable: deliveryActive(ad),
    delivery: asRecord(ad.delivery),
    safeDeal: asRecord(ad.safedeal),
  };

  if (options.includeRaw) lot.raw = ad;
  return lot;
}
