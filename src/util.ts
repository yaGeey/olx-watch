export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export const randomDelay = (minMs: number, maxMs: number): Promise<void> =>
  sleep(minMs + Math.floor(Math.random() * Math.max(1, maxMs - minMs)));

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  laquo: '«',
  raquo: '»',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  copy: '©',
  deg: '°',
  sup2: '²',
  sup3: '³',
  grn: '₴',
};

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[entity.toLowerCase()] ?? match;
  });
}

/** Turn an OLX description (HTML-ish) into readable plain text. */
export function htmlToText(input: string | null | undefined): string {
  if (!input) return '';
  const withBreaks = input
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\s*\/\s*(p|div|li|tr|h[1-6])\s*>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '• ');
  const text = withBreaks.replace(/<[^>]+>/g, '');
  return decodeHtmlEntities(text)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function truncate(input: string, max: number): string {
  return input.length <= max ? input : `${input.slice(0, max)}…`;
}

const pad = (value: number): string => String(value).padStart(2, '0');

/** Local time, e.g. 2026-11-19 09:05:31 */
export function timestamp(date = new Date()): string {
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

export function log(message: string): void {
  process.stderr.write(`[${timestamp()}] ${message}\n`);
}

export function warn(message: string): void {
  process.stderr.write(`[${timestamp()}] WARN ${message}\n`);
}

export function fail(message: string): never {
  process.stderr.write(`[${timestamp()}] ERROR ${message}\n`);
  process.exit(1);
}

export function slugify(input: string, max = 60): string {
  return (
    input
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, max) || 'olx'
  );
}
