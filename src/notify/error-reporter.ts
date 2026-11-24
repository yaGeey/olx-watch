import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { log, timestamp, truncate, warn } from '../util.js';
import { escapeHtml, sendMessage } from './telegram.js';

export interface ErrorReporterOptions {
  token: string;
  chatId: string;
  dryRun: boolean;
  /** Only notify after a failure has lasted at least this long. */
  graceMs: number;
  /** Minimum gap between two notifications of the same kind. */
  throttleMs: number;
  /** Bookkeeping file (survives restarts). */
  file: string;
}

export interface ErrorReporter {
  /** Records a failure; sends a message only if it persists past the grace period. */
  reportFailure(kind: string, message: string): Promise<void>;
  /** Marks a kind as healthy again; sends a recovery message if the outage was reported. */
  reportSuccess(kind: string): Promise<void>;
}

interface Entry {
  /** Start of the current failure episode. */
  since?: number;
  /** Last time we notified about this kind. */
  sent?: number;
}

function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 90) return `${seconds} с`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${minutes} хв`;
  const hours = (minutes / 60).toFixed(1);
  return `${hours} год`;
}

/**
 * Sends failures to Telegram, but only after they persist for `graceMs`
 * (so a one-off blip stays silent). Recovery is reported only if the outage
 * itself was reported. State survives restarts, so a crash-loop can't spam.
 */
export function createErrorReporter(options: ErrorReporterOptions): ErrorReporter {
  const entries = new Map<string, Entry>();
  let loaded = false;
  let saving = false;

  async function load(): Promise<void> {
    if (loaded) return;
    loaded = true;
    try {
      const raw = await readFile(options.file, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, number | Entry>;
      for (const [kind, value] of Object.entries(parsed)) {
        if (typeof value === 'number') entries.set(kind, { sent: value }); // legacy format
        else if (value && typeof value === 'object') {
          entries.set(kind, {
            ...(typeof value.since === 'number' ? { since: value.since } : {}),
            ...(typeof value.sent === 'number' ? { sent: value.sent } : {}),
          });
        }
      }
    } catch {
      // No file yet.
    }
  }

  async function save(): Promise<void> {
    if (saving) return;
    saving = true;
    try {
      await mkdir(dirname(options.file), { recursive: true });
      const tmp = `${options.file}.tmp`;
      await writeFile(tmp, JSON.stringify(Object.fromEntries(entries)), 'utf8');
      await rename(tmp, options.file);
    } catch (error) {
      warn(`Cannot persist error state: ${(error as Error).message}`);
    } finally {
      saving = false;
    }
  }

  async function send(html: string): Promise<void> {
    await sendMessage(
      { token: options.token, chatId: options.chatId, dryRun: options.dryRun },
      html,
    );
  }

  return {
    async reportFailure(kind, message) {
      try {
        await load();
        const now = Date.now();
        const entry = entries.get(kind) ?? {};
        entries.set(kind, entry);

        if (!entry.since) {
          entry.since = now;
          await save();
        }

        const pending = now - entry.since;
        if (pending < options.graceMs) {
          log(
            `Error "${kind}" held back (${formatDuration(pending)} of ${formatDuration(options.graceMs)}).`,
          );
          return;
        }

        if (entry.sent && now - entry.sent < options.throttleMs) {
          log(`Error "${kind}" suppressed (throttled).`);
          return;
        }

        entry.sent = now;
        await save();

        await send(
          `⚠️ <b>OLX watcher — ${escapeHtml(kind)}</b>\n` +
            `<code>${escapeHtml(truncate(message, 700))}</code>\n` +
            `Триває: ${formatDuration(pending)}\n` +
            `🕒 ${timestamp()}`,
        );
        log(`Error "${kind}" reported to Telegram after ${formatDuration(pending)}.`);
      } catch (error) {
        warn(`Could not report error to Telegram: ${(error as Error).message}`);
      }
    },

    async reportSuccess(kind) {
      try {
        await load();
        const entry = entries.get(kind);
        if (!entry?.since) return;

        const now = Date.now();
        const duration = now - entry.since;
        const wasNotified = entry.sent !== undefined && entry.sent >= entry.since;

        delete entry.since;
        if (entry.sent === undefined) entries.delete(kind);

        if (wasNotified) {
          await send(
            `✅ <b>OLX watcher — відновлено</b>\n` +
              `Збій «${escapeHtml(kind)}» тривав ${formatDuration(duration)}.\n` +
              `🕒 ${timestamp()}`,
          );
          log(`Recovery for "${kind}" reported to Telegram.`);
        } else {
          log(`Error "${kind}" recovered before the grace period.`);
        }

        await save();
      } catch (error) {
        warn(`Could not report recovery: ${(error as Error).message}`);
      }
    },
  };
}
