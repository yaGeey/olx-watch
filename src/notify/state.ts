import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export interface WatcherState {
  version: 1;
  url: string;
  bootstrapped: boolean;
  /** Highest ad id ever seen; kept for stats only, membership uses `seen`. */
  watermark: number;
  /** Ids already observed in this search (source of truth for "new"). */
  seen: number[];
  updatedAt: string;
}

const MAX_SEEN = 20_000;

export function emptyState(url: string): WatcherState {
  return {
    version: 1,
    url,
    bootstrapped: false,
    watermark: 0,
    seen: [],
    updatedAt: new Date().toISOString(),
  };
}

export async function loadState(path: string, url: string): Promise<WatcherState> {
  try {
    const raw = await readFile(path, 'utf8');
    const parsed = JSON.parse(raw) as Partial<WatcherState>;
    if (parsed.url !== url) {
      // Different search — start from a clean baseline.
      return emptyState(url);
    }
    return {
      version: 1,
      url,
      bootstrapped: Boolean(parsed.bootstrapped),
      watermark: typeof parsed.watermark === 'number' ? parsed.watermark : 0,
      seen: Array.isArray(parsed.seen) ? parsed.seen.filter((id): id is number => typeof id === 'number') : [],
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return emptyState(url);
  }
}

export async function saveState(path: string, state: WatcherState): Promise<void> {
  state.updatedAt = new Date().toISOString();
  if (state.seen.length > MAX_SEEN) state.seen = state.seen.slice(-MAX_SEEN);

  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, JSON.stringify(state), 'utf8');
  await rename(tmp, path);
}
