#!/usr/bin/env node
import { loadConfig, loadDotEnv, type WatchConfig } from './notify/config.js';
import { loadState, type WatcherState } from './notify/state.js';
import { runCycle } from './notify/poller.js';
import { createErrorReporter } from './notify/error-reporter.js';
import { runShadow } from './notify/shadow.js';
import { getBotUsername } from './notify/telegram.js';
import { fail, log, warn } from './util.js';

const HELP = `
OLX watcher — polls a saved OLX search and sends new listings to Telegram.

Usage:
  node dist/notify.js [--once] [--dry-run]

Flags:
  --once       Run a single polling cycle and exit (for cron)
  --dry-run    Print messages instead of sending them (no Telegram calls)
  -h, --help   Show this help

Environment (.env next to the process):
  OLX_URL                 OLX search URL (required)
  OLX_URL_FILE            …or a file containing the URL
  TELEGRAM_BOT_TOKEN      Token from @BotFather (required)
  TELEGRAM_CHAT_ID        Your chat id (required)
  POLL_INTERVAL_SECONDS   Fast-lane poll interval, default 30 (or POLL_INTERVAL_MINUTES)
  FAST_LANE_ENABLED       true|false, default true
  FULL_SCAN_MINUTES       Full GQL/SSR safety scan interval, default 15
  REST_ENABLED            true|false, REST fast lane via curl, default true
  MAX_PAGES               Pages per cycle when catching up, default 3
  MIN_PAGES               Always scan this many pages before stopping, default 2
  ALERT_MAX               Max separate messages per cycle, default 8
  MAX_FRESH               Safety cap of new ads per cycle, default 200
  STATE_FILE              State path, default state/olx-watch.json
  BOOTSTRAP_PAGES         Pages recorded on first run, default 1
  SILENT_BOOTSTRAP        true|false, default true
  REQUEST_DELAY_MS        Pause between pages, default 700

  AI relevance filter (optional):
  GOOGLE_API_KEY          Gemini API key (from Google AI Studio)
  MATCH_QUERY             What to look for, enables the filter
  AI_PROVIDER             decision | gemini, default decision
  AI_MODEL                default gemini-decision-1
  AI_THRESHOLD            0..1, default 0.5
  ERROR_NOTIFY            true|false, default true
  ERROR_AFTER_MINUTES     report only if the failure lasts this long, default 15
  ERROR_THROTTLE_MINUTES  min gap between same-kind error messages, default 30
`.trim();

interface Flags {
  once: boolean;
  dryRun: boolean;
  help: boolean;
}

function parseFlags(argv: string[]): Flags {
  return {
    once: argv.includes('--once'),
    dryRun: argv.includes('--dry-run'),
    help: argv.includes('--help') || argv.includes('-h'),
  };
}

function formatInterval(ms: number): string {
  return ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`;
}

function describe(config: WatchConfig): string {
  return [
    `search: ${config.url.toString()}`,
    `interval: ${formatInterval(config.intervalMs)}`,
    `pages/cycle: ${config.maxPages}`,
    config.fast
      ? `fast: ${[config.gql ? 'gql' : null, config.fast.rest.enabled ? 'rest' : null].filter(Boolean).join('+') || 'none'}, full scan every ${formatInterval(config.fast.fullScanMs)}`
      : 'fast: off',
    config.ai
      ? `ai: ${config.ai.provider}/${config.ai.model}, threshold ${config.ai.threshold}, query "${config.ai.query}"`
      : 'ai: off (set GOOGLE_API_KEY and MATCH_QUERY)',
    `state: ${config.stateFile}`,
  ].join('\n  ');
}

async function main(): Promise<void> {
  const flags = parseFlags(process.argv.slice(2));
  if (flags.help) {
    process.stdout.write(`${HELP}\n`);
    return;
  }

  loadDotEnv();
  const config = loadConfig({ dryRun: flags.dryRun });

  log(`OLX watcher starting${flags.dryRun ? ' (dry run)' : ''}\n  ${describe(config)}`);

  if (!flags.dryRun) {
    try {
      const username = await getBotUsername({ token: config.token, chatId: config.chatId });
      log(`Telegram bot: @${username ?? 'unknown'}`);
    } catch (error) {
      fail(`Telegram token check failed: ${(error as Error).message}`);
    }
  }

  const state: WatcherState = await loadState(config.stateFile, config.url.toString());

  const errorReporter = config.errorNotify
    ? createErrorReporter({
        token: config.token,
        chatId: config.chatId,
        dryRun: config.dryRun,
        graceMs: config.errorGraceMs,
        throttleMs: config.errorThrottleMs,
        file: config.errorStateFile,
      })
    : null;

  if (flags.once) {
    try {
      const result = await runCycle(config, state);
      log(
        `Cycle done: +${result.newAds} new, ${result.sent} alerts, ${result.scannedPages} pages [${result.source}]` +
          `${result.filteredOut ? `, ${result.filteredOut} filtered by AI` : ''}` +
          `${result.bootstrapped ? ' (baseline)' : ''}.`,
      );
      if (result.aiError) await errorReporter?.reportFailure('AI', result.aiError);
      else await errorReporter?.reportSuccess('AI');
      if (result.gqlError) await errorReporter?.reportFailure('GQL', result.gqlError);
      else if (config.gql) await errorReporter?.reportSuccess('GQL');
      await errorReporter?.reportSuccess('цикл');
      if (config.shadow) {
        try {
          await runShadow(config.shadow, config.url);
        } catch (error) {
          warn(`Shadow comparison failed: ${(error as Error).message}`);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await errorReporter?.reportFailure('цикл', message);
      throw error;
    }
    return;
  }

  let stopping = false;
  let wakeSleep: (() => void) | null = null;
  let cycleIndex = 0;
  let lastShadowAt = 0;
  /** Every Nth cycle skip GraphQL and do a full SSR scan as a safety net. */
  const safetyEvery = config.gql
    ? Math.max(1, Math.round(config.ssrSafetyMs / Math.max(1, config.intervalMs)))
    : 0;
  /** Every Nth cycle use the full GQL/SSR scan instead of the fast lane. */
  const fullEvery = config.fast?.enabled
    ? Math.max(1, Math.round(config.fast.fullScanMs / Math.max(1, config.intervalMs)))
    : 1;

  /** setTimeout that can be cut short by a signal, so restart doesn't wait 2 minutes. */
  const waitNextCycle = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => {
        wakeSleep = null;
        resolve();
      }, ms);
      wakeSleep = () => {
        clearTimeout(timer);
        wakeSleep = null;
        resolve();
      };
    });

  const stop = (signal: string): void => {
    if (stopping) process.exit(0);
    stopping = true;
    log(`${signal} received — finishing the current cycle…`);
    wakeSleep?.();
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));

  while (!stopping) {
    const started = Date.now();
    cycleIndex += 1;
    // First cycle and every `safetyEvery`-th one: full SSR scan.
    const forceSsr = safetyEvery > 0 && cycleIndex > 1 && cycleIndex % safetyEvery === 0;
    const mode: 'fast' | 'full' =
      forceSsr || cycleIndex === 1 || cycleIndex % fullEvery === 0 ? 'full' : 'fast';
    try {
      const result = await runCycle(config, state, { forceSsr, mode });
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      const rss = Math.round(process.memoryUsage().rss / 1024 / 1024);
      log(
        `Cycle: +${result.newAds} new, ${result.sent} alerts, ${result.scannedPages} pages [${result.source}], ` +
          `${seconds}s, rss ${rss} MB` +
          `${result.filteredOut ? `, ${result.filteredOut} filtered by AI` : ''}` +
          `${result.bootstrapped ? ' (baseline)' : ''}.`,
      );
      if (result.aiError) await errorReporter?.reportFailure('AI', result.aiError);
      else await errorReporter?.reportSuccess('AI');
      if (result.gqlError) await errorReporter?.reportFailure('GQL', result.gqlError);
      else if (config.gql) await errorReporter?.reportSuccess('GQL');
      await errorReporter?.reportSuccess('цикл');
      if (config.shadow && Date.now() - lastShadowAt >= config.shadow.intervalMs) {
        lastShadowAt = Date.now();
        try {
          await runShadow(config.shadow, config.url);
        } catch (error) {
          warn(`Shadow comparison failed: ${(error as Error).message}`);
        }
      }
    } catch (error) {
      warn(`Cycle failed: ${(error as Error).message}`);
      await errorReporter?.reportFailure('цикл', (error as Error).message);
    }

    if (stopping) break;
    const elapsed = Date.now() - started;
    await waitNextCycle(Math.max(1_000, config.intervalMs - elapsed));
  }

  log('Stopped.');
}

main().catch((error: unknown) => {
  fail(error instanceof Error ? error.message : String(error));
});
