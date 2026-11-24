import type { SsrAd } from '../olx/types.js';
import { htmlToText, log, sleep, truncate, warn } from '../util.js';

export type AiProvider = 'decision' | 'gemini';

export interface AiConfig {
  apiKey: string;
  provider: AiProvider;
  /** `gemini-decision-1` for the Decisions API, or a generative model. */
  model: string;
  /** Generative fallback when the Decisions API fails (null = disabled). */
  fallbackModel: string | null;
  /** What the user is looking for. */
  query: string;
  /** Probability threshold for the yes/no question (0..1). */
  threshold: number;
  /** Parallel requests. */
  concurrency: number;
  /** If everything fails: true → send the lot anyway, false → skip it. */
  failOpen: boolean;
  /** Ads per request for the generative fallback. */
  batchSize: number;
}

export interface Verdict {
  match: boolean;
  /** Calibrated probability for "yes" (Decision 1) or model confidence. */
  confidence: number | null;
  reason: string;
}

const DECISIONS_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/decisions';
const GENERATE_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';

const SYSTEM_PROMPT = `Ти — строгий класифікатор оголошень OLX.ua.
Визнач, чи оголошення продає САМЕ той товар, який шукає користувач.
Правила:
- Дивись на суть товару, а не на згадки в описі.
- Ігри, диски, геймпади, аксесуари, підписки, ремонт, оренда, послуги — не товар.
- Інша модель або покоління (PS4, PS4 Pro, PS3, PSP, PS Vita, Xbox, VR-шолом) — не товар.
- Комплект, де шуканий товар є головним (консоль + ігри/геймпад у комплекті), — товар.
- Якщо не впевнений — match=false.
Відповідай лише JSON-масивом у заданій схемі, без пояснень поза ним.`;

const RESPONSE_SCHEMA = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: {
      id: { type: 'NUMBER' },
      match: { type: 'BOOLEAN' },
      confidence: { type: 'NUMBER' },
      reason: { type: 'STRING' },
    },
    required: ['id', 'match', 'reason'],
  },
} as const;

interface AiItem {
  id: number;
  match: boolean;
  confidence?: number;
  reason?: string;
}

function adPrompt(ad: SsrAd): string {
  const description = truncate(htmlToText(ad.description).replace(/\s+/g, ' '), 500);
  const params = (ad.params ?? [])
    .slice(0, 6)
    .map((param) => `${param.name ?? param.key}: ${param.value ?? param.normalizedValue ?? ''}`)
    .join('; ');

  return [
    `#${ad.id}`,
    `Назва: ${ad.title ?? ''}`,
    `Опис: ${description}`,
    params ? `Параметри: ${params}` : null,
    `Ціна: ${ad.price?.displayValue ?? 'не вказана'}`,
  ]
    .filter(Boolean)
    .join('\n');
}

function question(config: AiConfig): {
  instructions: string;
  criteria: { true_description: string; false_description: string };
} {
  return {
    instructions: `Чи продає це оголошення саме той товар, який шукає користувач: «${config.query}»?`,
    criteria: {
      true_description:
        `Головний товар оголошення — це «${config.query}» (або комплект, де саме він є головним).`,
      false_description:
        'Інша модель або покоління, аксесуар, гра чи диск, послуга, ремонт, оренда, підписка, ' +
        'або з оголошення незрозуміло, що продається.',
    },
  };
}

/** One ad → one yes/no question via the Decisions API (calibrated probability, no output tokens). */
async function decideOne(ad: SsrAd, config: AiConfig): Promise<Verdict> {
  const { instructions, criteria } = question(config);
  const response = await fetch(DECISIONS_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': config.apiKey },
    body: JSON.stringify({
      model: config.model,
      input: adPrompt(ad),
      questions: { is_target: { type: 'noul', instructions, criteria } },
    }),
    signal: AbortSignal.timeout(25_000),
  });

  const text = await response.text();
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${truncate(text, 200)}`);

  const payload = JSON.parse(text) as {
    answers?: { is_target?: { noul?: number; confidence?: number } };
  };
  const answer = payload.answers?.is_target;
  const probability = typeof answer?.noul === 'number' ? answer.noul : null;
  if (probability === null) throw new Error('Decisions API returned no probability');

  return {
    match: probability >= config.threshold,
    confidence: typeof answer?.confidence === 'number' ? answer.confidence : probability,
    reason: `P(yes)=${probability.toFixed(3)}`,
  };
}

/** Generative batch fallback (Gemini Flash-Lite etc.). */
async function generateBatch(ads: SsrAd[], config: AiConfig): Promise<Map<number, Verdict>> {
  const body = {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: [
      {
        role: 'user',
        parts: [
          {
            text:
              `Що шукає користувач: ${config.query}\n\n` +
              `Оголошення:\n\n${ads.map(adPrompt).join('\n\n')}`,
          },
        ],
      },
    ],
    generationConfig: {
      temperature: 0,
      responseMimeType: 'application/json',
      responseSchema: RESPONSE_SCHEMA,
    },
  };

  const response = await fetch(`${GENERATE_ENDPOINT}/${config.model}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': config.apiKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });

  const text = await response.text();
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${truncate(text, 200)}`);

  const payload = JSON.parse(text) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const raw = payload.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!raw) throw new Error('empty generative response');

  const items = JSON.parse(raw) as AiItem[];
  const verdicts = new Map<number, Verdict>();
  for (const item of items) {
    if (typeof item?.id !== 'number' || typeof item.match !== 'boolean') continue;
    verdicts.set(item.id, {
      match: item.match,
      confidence: typeof item.confidence === 'number' ? item.confidence : null,
      reason: item.reason ?? '',
    });
  }
  return verdicts;
}

async function withRetry<T>(fn: () => Promise<T>, attempts = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await sleep(1_200);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/** Runs `fn` over items with a small concurrency limit. */
async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;

  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await fn(items[index]!);
    }
  });

  await Promise.all(workers);
  return results;
}

/**
 * Classifies new ads against the user's query.
 * Returns `null` when every attempt failed.
 */
export async function classifyAds(
  ads: SsrAd[],
  config: AiConfig,
): Promise<Map<number, Verdict> | null> {
  if (ads.length === 0) return new Map();

  const verdicts = new Map<number, Verdict>();

  if (config.provider === 'decision') {
    try {
      const results = await pool(ads, config.concurrency, (ad) =>
        withRetry(() => decideOne(ad, config)),
      );
      ads.forEach((ad, index) => verdicts.set(ad.id, results[index]!));
      log(`AI: ${ads.length} ads checked with ${config.model}.`);
      return verdicts;
    } catch (error) {
      warn(`Decisions API failed: ${(error as Error).message}`);
      if (!config.fallbackModel) return null;
      log(`AI: falling back to ${config.fallbackModel}.`);
    }
  }

  try {
    const size = Math.max(1, config.batchSize);
    for (let index = 0; index < ads.length; index += size) {
      const batch = ads.slice(index, index + size);
      const result = await withRetry(() => generateBatch(batch, config));
      for (const [id, verdict] of result) verdicts.set(id, verdict);
    }
    log(`AI: ${ads.length} ads checked with ${config.model}.`);
    return verdicts;
  } catch (error) {
    warn(`AI classification failed: ${(error as Error).message}`);
    return null;
  }
}
