#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchBrowser } from './browser.js';
import { scrapeListing, type ScrapeResult } from './olx/scraper.js';
import { scrapeViaHttp } from './olx/ssr.js';
import { normalizeSsrAd } from './olx/normalize-ssr.js';
import { buildReport, serialize, writeOutput, type OutputFormat } from './output.js';
import { fail, log, slugify, timestamp } from './util.js';

const HELP = `
OLX.ua listing scraper — collects every lot from a search results page
(price, description, photos, attributes, seller, location, dates), without
opening individual listings.

Usage:
  pnpm scrape <olx-search-url> [options]

Options:
  -u, --url <url>         Search URL (alternative to the positional argument)
      --url-file <path>   Read the search URL from a file (best on Windows: URLs
                          with "&" get mangled by pnpm's cmd-based runner)
  -o, --out <path>        Output file (default: output/<slug>-<date>.<ext>)
      --format <fmt>      json | jsonl | csv              (default: json)
      --limit <n>         Offers per request, max 50      (default: 50)
      --max-items <n>     Stop after N lots               (default: all)
      --max-pages <n>     Stop after N API requests       (default: 50)
      --delay <ms>        Base delay between requests     (default: 700)
      --raw               Include the raw OLX API object in JSON output
      --stdout            Print result to stdout instead of writing a file
      --browser           Use a real Chrome + internal API instead of plain HTTP
                          (needed only if the HTML path gets blocked)
      --headed            Show the browser window
      --headless          Run without a window (default)
  -h, --help              Show this help

Examples:
  pnpm scrape "https://www.olx.ua/uk/elektronika/igry-i-igrovye-pristavki/pristavki/kiev/q-playstation-5/?currency=UAH&search%5Border%5D=filter_float_price:asc&search%5Bfilter_float_price%5D%5Bfrom%5D=15000&search%5Bfilter_float_price%5D%5Bto%5D=30000"
  pnpm scrape "<url>" --format csv --max-items 100
`.trim();

interface CliOptions {
  url: URL;
  outPath?: string;
  format: OutputFormat;
  limit: number;
  maxItems?: number;
  maxPages: number;
  delay: number;
  raw: boolean;
  stdout: boolean;
  headless: boolean;
  browser: boolean;
}

function parseNumber(name: string, raw: string | undefined, fallback?: number): number | undefined {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) fail(`--${name} must be a positive number, got "${raw}"`);
  return Math.floor(value);
}

function parseCli(argv: string[]): CliOptions {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        url: { type: 'string', short: 'u' },
        'url-file': { type: 'string' },
        out: { type: 'string', short: 'o' },
        format: { type: 'string' },
        limit: { type: 'string' },
        'max-items': { type: 'string' },
        'max-pages': { type: 'string' },
        delay: { type: 'string' },
        raw: { type: 'boolean' },
        stdout: { type: 'boolean' },
        browser: { type: 'boolean' },
        headed: { type: 'boolean' },
        headless: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }

  const { values, positionals } = parsed;
  if (values.help) {
    process.stdout.write(`${HELP}\n`);
    process.exit(0);
  }

  let rawUrl = positionals[0] ?? (values.url as string | undefined);
  if (!rawUrl && values['url-file']) {
    const file = values['url-file'] as string;
    rawUrl = readFileSync(file, 'utf8').trim();
  }
  if (!rawUrl) {
    process.stderr.write(`${HELP}\n`);
    process.exit(1);
  }

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    fail(`Invalid URL: ${rawUrl}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    fail(`URL must be http(s): ${rawUrl}`);
  }
  if (!/\.olx\.[a-z.]+$/i.test(url.hostname)) {
    fail(`Expected an OLX domain (e.g. www.olx.ua), got "${url.hostname}"`);
  }

  const format = (values.format ?? 'json').toLowerCase();
  if (format !== 'json' && format !== 'jsonl' && format !== 'csv') {
    fail(`--format must be json, jsonl or csv, got "${format}"`);
  }

  const limit = parseNumber('limit', values.limit, 50)!;
  if (limit > 50) fail('--limit cannot exceed 50 (OLX API limit)');

  const maxItems = parseNumber('max-items', values['max-items']);
  const maxPages = parseNumber('max-pages', values['max-pages'], 50)!;
  const delay = parseNumber('delay', values.delay, 700)!;

  const headless = values.headless === true ? true : values.headed === true ? false : true;
  const browser = Boolean(values.browser) || values.headed === true;

  return {
    url,
    outPath: values.out,
    format,
    limit,
    maxItems,
    maxPages,
    delay,
    raw: Boolean(values.raw),
    stdout: Boolean(values.stdout),
    headless,
    browser,
  };
}

function defaultOutPath(url: URL, format: OutputFormat): string {
  const path = decodeURIComponent(url.pathname);
  const search = url.searchParams.get('q') ?? path.split('/').filter(Boolean).pop() ?? 'listing';
  const stamp = timestamp().replace(/[: ]/g, '-');
  return join('output', `${slugify(search)}-${stamp}.${format}`);
}

async function main(): Promise<void> {
  const options = parseCli(process.argv.slice(2));

  log(`Target: ${options.url.toString()}`);
  log(
    options.browser
      ? `Mode: browser (${options.headless ? 'headless' : 'headed'}), limit ${options.limit}/page, max ${options.maxPages} pages`
      : `Mode: plain HTTP (server-rendered state), max ${options.maxPages} pages`,
  );

  const started = Date.now();
  const result = await scrape(options);

  const report = buildReport(result);
  const content = serialize(report, options.format);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);

  if (options.stdout) {
    process.stdout.write(content);
  } else {
    const path = options.outPath ?? defaultOutPath(options.url, options.format);
    await writeOutput(path, content);
    log(`Saved ${report.count} lots to ${path}`);
  }

  log(
    `Done in ${seconds}s — ${report.count} lots` +
      `${report.source.totalFound ? ` (OLX reports ${report.source.totalFound} total)` : ''}.`,
  );
}

async function scrape(options: CliOptions): Promise<ScrapeResult> {
  const delay: [number, number] = [options.delay, Math.round(options.delay * 1.8)];

  if (!options.browser) {
    const result = await scrapeViaHttp(options.url, {
      maxItems: options.maxItems,
      maxPages: options.maxPages,
      delay,
    });
    return {
      url: result.url,
      locale: result.locale,
      params: result.params,
      totalFound: result.totalFound,
      pagesFetched: result.pagesFetched,
      lots: result.ads.map((ad) => normalizeSsrAd(ad, { includeRaw: options.raw })),
    };
  }

  const handle = await launchBrowser({ headless: options.headless });
  try {
    return await scrapeListing(handle.page, options.url, {
      limit: options.limit,
      maxItems: options.maxItems,
      maxPages: options.maxPages,
      delay,
      includeRaw: options.raw,
    });
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  const details = error instanceof Error ? (error.stack ?? error.message) : String(error);
  fail(process.env.OLX_DEBUG ? details : error instanceof Error ? error.message : String(error));
});
