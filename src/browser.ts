import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';

export interface BrowserHandle {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  close: () => Promise<void>;
}

export interface BrowserOptions {
  headless: boolean;
  locale?: string;
  timezoneId?: string;
}

const CHROME_CHANNEL_ENV = 'OLX_BROWSER_CHANNEL';

const ANTI_AUTOMATION_ARGS = [
  '--disable-blink-features=AutomationControlled',
  '--disable-features=IsolateOrigins,site-per-process',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-dev-shm-usage',
];

async function launch(options: BrowserOptions, channel: string | undefined): Promise<Browser> {
  return chromium.launch({
    headless: options.headless,
    ...(channel ? { channel } : {}),
    ignoreDefaultArgs: ['--enable-automation'],
    args: ANTI_AUTOMATION_ARGS,
    timeout: 60_000,
  });
}

/**
 * Launches Chromium with automation markers reduced.
 *
 * Uses the locally installed Google Chrome by default (`channel: "chrome"`) because
 * OLX sits behind CloudFront and a stock bundled Chromium may be fingerprinted.
 * Override with OLX_BROWSER_CHANNEL=msedge|chromium, or OLX_BROWSER_CHANNEL= (empty)
 * to force Playwright's bundled build.
 */
export async function launchBrowser(options: BrowserOptions): Promise<BrowserHandle> {
  const envChannel = process.env[CHROME_CHANNEL_ENV];
  const channel = envChannel === undefined ? 'chrome' : envChannel || undefined;

  let browser: Browser;
  try {
    browser = await launch(options, channel);
  } catch (error) {
    if (!channel) throw error;
    process.stderr.write(
      `[olx] Could not launch "${channel}", falling back to Playwright Chromium: ${
        error instanceof Error ? error.message.split('\n')[0] : String(error)
      }\n`,
    );
    browser = await launch(options, undefined);
  }

  const context = await browser.newContext({
    locale: options.locale ?? 'uk-UA',
    timezoneId: options.timezoneId ?? 'Europe/Kyiv',
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    hasTouch: false,
    isMobile: false,
    // Playwright advertises "HeadlessChrome" by default, which CloudFront blocks.
    userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browser.version()} Safari/537.36`,
    extraHTTPHeaders: { 'accept-language': 'uk-UA,uk;q=0.9,ru;q=0.8,en;q=0.7' },
  });

  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    Object.defineProperty(navigator, 'languages', { get: () => ['uk-UA', 'uk', 'ru', 'en'] });
  });

  const page = await context.newPage();
  page.setDefaultTimeout(45_000);
  page.setDefaultNavigationTimeout(60_000);

  return {
    browser,
    context,
    page,
    close: async () => {
      await context.close().catch(() => undefined);
      await browser.close().catch(() => undefined);
    },
  };
}
