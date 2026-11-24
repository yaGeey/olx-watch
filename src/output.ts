import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Lot } from './olx/normalize.js';
import type { SearchParams } from './olx/api.js';

export interface Report {
  scrapedAt: string;
  source: {
    url: string;
    locale: string;
    params: SearchParams;
    totalFound: number;
    pagesFetched: number;
  };
  count: number;
  lots: Lot[];
}

export type OutputFormat = 'json' | 'jsonl' | 'csv';

export function buildReport(result: {
  url: string;
  locale: string;
  params: SearchParams;
  totalFound: number;
  pagesFetched: number;
  lots: Lot[];
}): Report {
  return {
    scrapedAt: new Date().toISOString(),
    source: {
      url: result.url,
      locale: result.locale,
      params: result.params,
      totalFound: result.totalFound,
      pagesFetched: result.pagesFetched,
    },
    count: result.lots.length,
    lots: result.lots,
  };
}

export function toJsonl(lots: Lot[]): string {
  return lots.map((lot) => JSON.stringify(lot)).join('\n') + (lots.length ? '\n' : '');
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = String(value).replace(/\r?\n/g, ' ').trim();
  return /[",;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const CSV_COLUMNS = [
  'id',
  'url',
  'title',
  'price',
  'currency',
  'priceType',
  'negotiable',
  'priceLabel',
  'state',
  'attributes',
  'categoryId',
  'city',
  'district',
  'region',
  'latitude',
  'longitude',
  'photoCount',
  'photo',
  'business',
  'sellerType',
  'sellerName',
  'companyName',
  'isOnline',
  'memberSince',
  'postedAt',
  'refreshedAt',
  'expiresAt',
  'promotion',
  'deliveryAvailable',
  'description',
] as const;

export function toCsv(lots: Lot[]): string {
  const rows = lots.map((lot) => {
    const state = lot.attributes.find((attribute) => attribute.key === 'state');
    const attributes = lot.attributes
      .filter((attribute) => attribute.key !== 'state')
      .map((attribute) => `${attribute.name}=${attribute.label ?? attribute.value ?? ''}`)
      .join('; ');

    return [
      lot.id,
      lot.url,
      lot.title,
      lot.price.amount ?? '',
      lot.price.currency ?? '',
      lot.price.type ?? '',
      lot.price.negotiable,
      lot.price.label ?? '',
      state?.label ?? state?.value ?? '',
      attributes,
      lot.categoryId ?? '',
      lot.city ?? '',
      lot.district ?? '',
      lot.region ?? '',
      lot.latitude ?? '',
      lot.longitude ?? '',
      lot.photoCount,
      lot.photos[0]?.url ?? '',
      lot.business,
      lot.seller.sellerType ?? '',
      lot.seller.name ?? '',
      lot.seller.companyName ?? '',
      lot.seller.isOnline,
      lot.seller.memberSince ?? '',
      lot.postedAt ?? '',
      lot.refreshedAt ?? '',
      lot.expiresAt ?? '',
      lot.promotion.join('|'),
      lot.deliveryAvailable,
      lot.description,
    ].map(csvCell);
  });

  return [CSV_COLUMNS.join(','), ...rows.map((row) => row.join(','))].join('\n') + '\n';
}

export function serialize(report: Report, format: OutputFormat): string {
  switch (format) {
    case 'jsonl':
      return toJsonl(report.lots);
    case 'csv':
      return toCsv(report.lots);
    case 'json':
      return JSON.stringify(report, null, 2) + '\n';
    default: {
      const exhaustive: never = format;
      throw new Error(`Unsupported format: ${String(exhaustive)}`);
    }
  }
}

export async function writeOutput(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, 'utf8');
}
