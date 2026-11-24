import { log, sleep, truncate, warn } from '../util.js';

export interface TelegramOptions {
  token: string;
  chatId: string;
  dryRun?: boolean;
}

interface TelegramResponse {
  ok: boolean;
  description?: string;
  result?: { username?: string };
  parameters?: { retry_after?: number };
}

async function callApi(options: TelegramOptions, method: string, payload: unknown): Promise<TelegramResponse> {
  const response = await fetch(`https://api.telegram.org/bot${options.token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const text = await response.text();
  let parsed: TelegramResponse;
  try {
    parsed = JSON.parse(text) as TelegramResponse;
  } catch {
    throw new Error(`Telegram ${method}: non-JSON response (HTTP ${response.status}): ${truncate(text, 200)}`);
  }

  if (!parsed.ok) {
    const retryAfter = parsed.parameters?.retry_after;
    const error = new Error(`Telegram ${method}: ${parsed.description ?? `HTTP ${response.status}`}`);
    (error as Error & { retryAfter?: number }).retryAfter = retryAfter;
    throw error;
  }
  return parsed;
}

/** Validates the token and returns the bot username. */
export async function getBotUsername(options: TelegramOptions): Promise<string | null> {
  const result = await callApi({ ...options, dryRun: true }, 'getMe', {});
  return result.result?.username ?? null;
}

/**
 * Sends one HTML message. Retries on network errors and 429 (respecting retry_after).
 */
export async function sendMessage(options: TelegramOptions, html: string, attempts = 3): Promise<void> {
  if (options.dryRun) {
    log(`[dry-run] Telegram message:\n${html}\n---`);
    return;
  }

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      await callApi(options, 'sendMessage', {
        chat_id: options.chatId,
        text: html,
        parse_mode: 'HTML',
        disable_web_page_preview: false,
      });
      return;
    } catch (error) {
      const retryAfter = (error as Error & { retryAfter?: number }).retryAfter;
      if (attempt === attempts) {
        warn(`Telegram send failed after ${attempts} attempts: ${(error as Error).message}`);
        throw error;
      }
      const delay = retryAfter ? retryAfter * 1000 : 1500 * attempt;
      warn(`Telegram send failed (${(error as Error).message}), retrying in ${Math.round(delay / 1000)}s…`);
      await sleep(delay);
    }
  }
}

export function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
