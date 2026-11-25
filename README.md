# OLX.ua listing scraper

Збирає **весь список лотів** зі сторінки пошуку OLX.ua разом з усіма деталями, які OLX віддає без відкриття окремих оголошень: ціна, повний опис, усі фото, параметри (стан, бренд, пам'ять тощо), продавець, контакти, локація з координатами, дати публікації/оновлення, доставка, промо-прапорці.

**Браузер не потрібен.** OLX рендерить сторінку пошуку на сервері й кладе повний JSON-стан у `window.__PRERENDERED_STATE__` — скрапер забирає його звичайним HTTP-запитом і гортає сторінки через `?page=N`.

## Вимоги

- Node.js ≥ 20 (перевірено на 26)
- pnpm

Google Chrome потрібен лише для резервного режиму `--browser`.

## Встановлення

```powershell
cd "D:\Apps\VS Code Projects\scrapers\olx"
pnpm install
```

## Запуск

```powershell
pnpm scrape "<URL сторінки пошуку OLX>"
```

Приклад (PS5, Київ, 15 000–30 000 ₴, сортування за ціною):

```powershell
pnpm scrape "https://www.olx.ua/uk/elektronika/igry-i-igrovye-pristavki/pristavki/kiev/q-playstation-5/?currency=UAH&search%5Border%5D=filter_float_price:asc&search%5Bfilter_float_price%5D%5Bfrom%5D=15000&search%5Bfilter_float_price%5D%5Bto%5D=30000"
```

Результат за замовчуванням: `output/<slug>-<дата>.json`.

### Windows і `&` в URL

`pnpm` на Windows запускає скрипти через `cmd.exe`, який ріже URL по `&`. Два надійні варіанти:

**1. Файл з URL (рекомендовано):**

```powershell
Set-Content output\url.txt 'https://www.olx.ua/uk/.../q-playstation-5/?currency=UAH&search%5Border%5D=filter_float_price:asc'
pnpm scrape --url-file output\url.txt
```

**2. Прямий запуск через node (PowerShell коректно екранує аргументи):**

```powershell
node --import tsx src/index.ts "https://www.olx.ua/uk/.../?currency=UAH&search%5Border%5D=filter_float_price:asc"
```

## Опції

| Опція | Опис | За замовчуванням |
| --- | --- | --- |
| `-u, --url <url>` | URL пошуку (альтернатива позиційному аргументу) | — |
| `--url-file <path>` | Прочитати URL з файлу | — |
| `-o, --out <path>` | Файл результату | `output/<slug>-<дата>.<ext>` |
| `--format <fmt>` | `json` \| `jsonl` \| `csv` | `json` |
| `--max-items <n>` | Зупинитись після N лотів | усі |
| `--max-pages <n>` | Максимум сторінок | `50` |
| `--delay <ms>` | Базова пауза між сторінками (фактична — випадкова 1–1.8×) | `700` |
| `--raw` | Додати в JSON сирий об'єкт OLX | вимкнено |
| `--stdout` | Вивести результат у stdout, не писати файл | вимкнено |
| `--browser` | Резервний режим: реальний Chrome + внутрішній API | вимкнено |
| `--limit <n>` | Оголошень на запит (тільки для `--browser`, макс. 50) | `50` |
| `--headed` | Показати вікно браузера (вмикає `--browser`) | вимкнено |
| `--headless` | Без вікна (тільки для `--browser`) | увімкнено |

Приклади:

```powershell
pnpm scrape --url-file output\url.txt --format csv -o output\ps5.csv
pnpm scrape --url-file output\url.txt --max-items 20 --raw
pnpm scrape --url-file output\url.txt --max-pages 3 --delay 1500
pnpm scrape --url-file output\url.txt --browser   # якщо HTTP-шлях заблоковано
```

## Що саме потрапляє у результат

`json`:

```jsonc
{
  "scrapedAt": "2026-11-19T21:33:21.000Z",
  "source": {
    "url": "https://www.olx.ua/uk/...",   // вхідний URL
    "locale": "uk",
    "params": { "search[filter_float_price:from]": "15000", "search[order]": "filter_float_price:asc" },
    "totalFound": 63,                     // скільки OLX каже всього
    "pagesFetched": 2
  },
  "count": 63,
  "lots": [
    {
      "id": 910121533,
      "url": "https://www.olx.ua/d/uk/obyavlenie/...html",
      "title": "Консоль PlayStation 5 Slim Digital Edition (CFI-2116)",
      "description": "Повний текст опису…",     // очищений від HTML
      "descriptionHtml": "Повний текст з <br />…",

      "price": {
        "amount": 28999,
        "currency": "UAH",
        "type": "price",           // price | exchange | free | budget
        "negotiable": false,
        "arranged": false,
        "budget": false,
        "label": "28 999 грн."
      },

      "attributes": [               // усі параметри, крім ціни
        { "key": "state", "name": "Стан", "type": "select", "value": "used", "label": "Вживане" },
        { "key": "console_manufacturers", "name": "Тип приставки", "type": "select", "value": "2272", "label": "Sony PlayStation" }
      ],

      "categoryId": 101,
      "city": "Київ",
      "district": "Дарницький",
      "region": "Київська область",
      "latitude": 50.40931,
      "longitude": 30.69263,

      "photos": [{ "url": "https://…/image;s=1000x800", "template": "https://…/image;s={width}x{height}", "width": null, "height": null }],
      "photoCount": 8,

      "seller": {
        "id": 15568277,
        "name": "RetroMagaz",
        "companyName": "RetroMagaz",
        "isBusiness": true,
        "isOnline": false,
        "lastSeen": "2026-11-19T16:26:42+02:00",
        "memberSince": "2013-04-01T19:39:30+03:00",
        "accountCreated": "2013-04-01T19:39:30+03:00",
        "shopSubdomain": "retromagaz"
      },
      "contact": { "name": "…", "phoneAvailable": true, "chatAvailable": true, "courierAvailable": true, "negotiation": false, "phoneProtected": false },

      "business": true,
      "status": "active",
      "offerType": null,
      "postedAt": "2025-12-23T16:36:39+02:00",
      "refreshedAt": "2026-11-19T18:23:15+02:00",
      "expiresAt": "2026-12-06T18:23:15+02:00",

      "promotion": ["highlighted", "top_ad", "premium_ad_page", "b2c_ad_page", "bundle_optimum"],
      "isHighlighted": true,
      "isTopAd": true,
      "isUrgent": false,
      "isPremium": true,

      "deliveryAvailable": false,
      "delivery": { "rock": { "active": false, "mode": null, "offer_id": null } },
      "safeDeal": { "weight_grams": 10000 }
    }
  ]
}
```

- `jsonl` — по одному лоту на рядок (зручно для БД/стрімінгу).
- `csv` — плаский набір колонок для Excel/Sheets.

## Як це працює

1. URL сторінки пошуку нормалізується: фільтри-діапазони `search[filter_float_price][from]` переписуються у `search[filter_float_price:from]` — саме цей формат приймає бекенд OLX (сайти OLX на «UI-форматі» падає з «Ой, щось пішло не так…»).
2. `GET` сторінки пошуку звичайним HTTP-клієнтом (без браузера, без JS). OLX віддає ~3.3 МБ HTML, у якому є `window.__PRERENDERED_STATE__` — JSON з усіма оголошеннями сторінки.
3. Стан парситься, оголошення нормалізуються у стабільну схему; дублікати (промо-повтори) відсікаються за `id`.
4. Пагінація — `&page=2`, `&page=3`, … поки не закінчаться сторінки або не спрацює `--max-items` / `--max-pages`.

Резервний режим `--browser` робить те саме через реальний Chrome і внутрішній `/api/v1/offers` (менше байтів на сторінку, але потрібен браузер).

## Обмеження та нюанси

- **Тільки сторінки пошуку/категорій.** Одиночні оголошення (`/d/uk/obyavlenie/...`) не підтримуються.
- **Порядок лотів** — як віддає OLX: спочатку промо-оголошення, далі сортування з URL (`search[order]`). Тому ціни на початку списку можуть виглядати не відсортованими.
- **`totalFound`** — лічильник OLX на момент запиту; через промо-повтори фактично зібраних лотів може бути трохи менше.
- **Трафік:** ~3.3 МБ HTML на сторінку (≈40 оголошень + промо). Для великих вибірок краще `--browser`, там ~0.4 МБ на 50 лотів.
- **HTML-шлях залежить від SSR-контракту OLX.** Якщо `__PRERENDERED_STATE__` зникне — скрапер явно про це скаже; тоді використовуйте `--browser`.
- **CloudFront може віддати 403** при частих запитах. Скрапер робить 2 ретраї з бекофом; далі — збільште `--delay` або перейдіть на `--browser`.
- **Поважайте ресурс:** для ручних повних прогонів CLI 5–15 хв більш ніж достатньо; сервіс сповіщень має власний `FULL_SCAN_MINUTES`.

## Структура проєкту

```
src/
  index.ts            # CLI, вибір режиму (HTTP / browser), запис результату
  output.ts           # серіалізація json / jsonl / csv
  util.ts             # html → текст, логування, затримки
  browser.ts          # запуск Chrome (тільки для --browser)
  olx/
    ssr.ts            # HTTP-режим: сторінка → __PRERENDERED_STATE__, пагінація
    normalize-ssr.ts  # SSR-оголошення → стабільна модель Lot
    api.ts            # browser-режим: friendly-links + /api/v1/offers
    scraper.ts        # browser-режим: пагінація та дедуплікація
    normalize.ts      # API-оголошення → стабільна модель Lot
    types.ts          # типи сирих відповідей (SSR + API)
```

---

# Сервіс сповіщень у Telegram (VPS)

Окремий режим: раз на 30 секунд перевіряє збережений пошук OLX і надсилає в Telegram **лише нові** оголошення.

## Джерела даних

Основний канал — **GraphQL** (`POST https://production-graphql.olx.ua/graphql`, операція `OffersQuery`):

- шукає **всю категорію** (`GQL_CATEGORY_ID` + `GQL_CITY_ID`), без текстового `query`: per-query видача OLX може віддавати застарілий знімок, тому точність добирає AI-фільтр (`MATCH_QUERY`);
- **fast lane** кожні 30 с робить два паралельні запити — production GraphQL і REST `/api/v1/offers` — з `last_seen_id` (курсор на максимальний уже бачений id). Це піднімає нові оголошення нагору незалежно від дати створення чернетки;
- повний скан GQL/SSR раз на `FULL_SCAN_MINUTES` (зараз 2 хв) ловить чернетки, які створили до курсора, а опублікували пізніше. `last_seen_id` — це id-курсор, а не час публікації, тому без повного скану такі лоти можна пропустити;
- сортує `sort_by=created_at:desc`; підняті старі лоти вже є в `state.seen` і не дають повторних алертів;
- віддає `totalCount` (OLX ріже на 1000) і `visibleTotalCount` (реальна кількість збігів);
- `distance` у GraphQL потребує `city_id` і є **м'яким** радіусом (15 км повертає й оголошення за ~25 км), тому відстань усе одно перевіряється на нашій стороні за координатами. Радіус береться з `MAX_DISTANCE_KM`, а якщо він не заданий — з `search[dist]` у `OLX_URL`.

Що OLX реально розуміє в `searchParameters`: `category_id`, `region_id`, `city_id`, `distance` (лише разом із `city_id`), `query` (працює, але ми свідомо не передаємо його — див. вище), `filter_float_price:from`/`:to`, `sort_by`. Ключі `dist`, `order`, `sort` і будь-які невідомі **тихо ігноруються** — саме тому сортування й відстань задаються в коді, а не в env.

Резервні механізми:

- **SSR** — якщо GraphQL віддав помилку, цей цикл автоматично йде через HTML-лістинг, а в Telegram (після `ERROR_AFTER_MINUTES`) прилітає повідомлення «GQL»;
- **періодичний повний SSR-скан** кожні `SSR_SAFETY_MINUTES` — страховка від лотів, яких GraphQL не бачить (легасі-оголошення). Знайдені там нові лоти алертяться як звичайно.

## Тіньове порівняння SSR vs GraphQL

Щоб зрозуміти, яке джерело швидше, увімкни тіньовий режим:

```ini
SHADOW_COMPARE=true
```

Тіньовий режим більше не потрібен для роботи — він лишається як інструмент перевірки:

Кожні `SHADOW_INTERVAL_MINUTES` сервіс робить **два незалежні запити** (SSR-лістинг і GraphQL) і пише результат у `state/shadow.jsonl`:

- `type: "first"` — перше в кожному каналі, коли ми побачили оголошення (id, заголовок, `createdAt`, `lagMin`, ціна, місто, відстань);
- `type: "cycle"` — таймінги й обсяги: `ssr.ms`, `gql.ms`, `gql.bytes`, кількості, перетин множин.

Порівнюються тільки оголошення, опубліковані за останні `SHADOW_MAX_AGE_HOURS` (типово 48), щоб старі лоти не давали шуму. GraphQL-результати фільтруються за відстанню `SHADOW_MAX_DISTANCE_KM` від центру Києва, бо GraphQL `distance` — м'який радіус, а не точна межа.

Звіт:

```bash
node scripts/shadow-report.mjs
```

Він показує: медіанну латентність і обсяг обох каналів, хто першим бачив кожен лот (GQL/SSR/нічия), медіанну перевагу GQL, а також списки «бачив тільки GQL» / «бачив тільки SSR».

## Як визначаються «нові»

Скрапер зберігає **множину id, які вже бачив** у цьому пошуку (`state.seen`, до 20 000), і вважає новим усе, чого там немає. Це важливо, бо OLX підіймає старі оголошення:

> приклад: лот створений у червні (`id 925527603`), але продавець оновив його сьогодні (`lastRefreshTime`) — воно знову з'явилось у видачі. За «водяним знаком» (`id > max`) його б було проігноровано, бо id старий.

Це стійкіше, ніж орієнтуватись на позицію в списку, бо:

- порядок результатів OLX не строго хронологічний (перевірено: `created_at:desc` у SSR не дотримується), тому орієнтуватись на позицію не можна;
- старі лоти, які продавець підняв або перевиставив, теж приходять — один раз, бо id запам'ятовується;
- повторні покази не дублюються.

Стоп-умова: сторінка, де **немає жодного** нового id (але не раніше ніж після `MIN_PAGES` сторінок). Це і є «стоп на першому відомому» на практиці.

## Логи для аналізу

`state/cycles.jsonl` — один JSON-рядок на цикл. Для fast-циклу там є:

- `mode` (`fast`/`full`), `source`, `durationMs`, `watermarkBefore`/`watermarkAfter`;
- `channels`: для GQL і REST — `ok`, `ms`, `bytes`, `count`, `newIndices` і текст помилки, якщо канал упав;
- `merged`, `fresh`, `new[]` з `createdAt`, `lastRefreshTime`, `lagFromRefreshMin`, `lagFromCreatedMin`, `sources` (які канали бачили лот), ціною й містом;
- `sent`, `filteredOut`, `aiError`, `gqlError`.

Це дозволяє порахувати реальний лаг від `lastRefreshTime`, порівняти GQL/REST по байтах і швидкості та побачити, який канал першим приніс лот. Журнал systemd (`journalctl -u olx-notify`) дублює ключові рядки `FAST:` і `New #...`.

## Швидкий старт (локально, без Telegram)

```powershell
$env:TELEGRAM_BOT_TOKEN='123:TEST'
$env:TELEGRAM_CHAT_ID='1'
$env:OLX_URL='https://www.olx.ua/uk/.../q-playstation-5/?currency=UAH&search%5Bfilter_float_price%3Afrom%5D=15000&search%5Bfilter_float_price%3Ato%5D=30000'
$env:STATE_FILE='state/olx-watch.json'
pnpm notify:dry        # один цикл, повідомлення друкуються в консоль
pnpm notify:once       # один цикл з реальною відправкою
pnpm notify            # демон, fast-цикл кожні 30 секунд
```

Перший запуск — **тихий baseline**: скрапер запам'ятовує поточні id і нічого не шле. Далі — тільки новинки.

## Де вписати токен

Токен і chat id живуть у файлі `.env` поруч із застосунком (на VPS — `/opt/olx-watch/.env`):

```ini
TELEGRAM_BOT_TOKEN=123456789:AA...        # від @BotFather
TELEGRAM_CHAT_ID=123456789                # ваш особистий chat id
OLX_URL=https://www.olx.ua/uk/.../q-playstation-5/?currency=UAH&search%5Bfilter_float_price%3Afrom%5D=15000&search%5Bfilter_float_price%3Ato%5D=30000
POLL_INTERVAL_SECONDS=30
FAST_LANE_ENABLED=true
FULL_SCAN_MINUTES=2
REST_ENABLED=true
```

Шаблон — `.env.example`. Файл у `.gitignore`, тому токен у git не потрапить.

### Як дізнатися chat id

1. Створіть бота в @BotFather → отримайте токен.
2. Напишіть боту будь-яке повідомлення (обов'язково — інакше Telegram не дасть йому писати вам).
3. Відкрийте `https://api.telegram.org/bot<ТОКЕН>/getUpdates` і скопіюйте `"chat":{"id":...}`.
4. Для групи id від'ємний (наприклад `-1001234567890`), і бота треба додати в групу.

## Деплой на VPS (Ubuntu/Debian)

```bash
# 1. Node 22 LTS
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
sudo corepack enable

# 2. Код
sudo mkdir -p /opt/olx-watch && sudo chown $USER /opt/olx-watch
# скопіюйте сюди src/, package.json, pnpm-lock.yaml, pnpm-workspace.yaml, tsconfig*.json, .env.example
cd /opt/olx-watch
pnpm install --frozen-lockfile --ignore-scripts
pnpm build                 # tsc → dist/

# 3. Конфіг
cp .env.example .env && nano .env
chmod 600 .env

# 4. Перевірка одним циклом
node dist/notify.js --once

# 5. systemd
sudo cp deploy/olx-notify.service /etc/systemd/system/
sudo useradd -r -s /usr/sbin/nologin olx || true
sudo chown -R olx:olx /opt/olx-watch
sudo systemctl daemon-reload
sudo systemctl enable --now olx-notify
journalctl -u olx-notify -f
```

Юніт уже містить `MemoryMax=200M`, `Restart=always` і `ReadWritePaths=/opt/olx-watch/state`.

Альтернатива без демона — cron кожні 5 хвилин:

```cron
*/5 * * * * cd /opt/olx-watch && /usr/bin/node dist/notify.js --once >> state/cron.log 2>&1
```

## Налаштування

| Змінна | Опис | За замовчуванням |
| --- | --- | --- |
| `OLX_URL` | URL пошуку OLX | обов'язково |
| `OLX_URL_FILE` | …або файл з URL | — |
| `TELEGRAM_BOT_TOKEN` | токен від @BotFather | обов'язково |
| `TELEGRAM_CHAT_ID` | ваш chat id | обов'язково |
| `POLL_INTERVAL_SECONDS` | інтервал fast lane; має приоритет над `POLL_INTERVAL_MINUTES` | `30` |
| `POLL_INTERVAL_MINUTES` | legacy-інтервал, якщо `POLL_INTERVAL_SECONDS` не заданий | `5` |
| `FAST_LANE_ENABLED` | GQL+REST fast lane з `last_seen_id` | `true` |
| `FULL_SCAN_MINUTES` | повний GQL/SSR скан як страховка від пізніх чернеток | `2` |
| `REST_ENABLED` | REST-канал через системний `curl` | `true` |
| `REST_LIMIT` | оголошень на REST-запит (1–50) | `50` |
| `CURL_BIN` | шлях до curl | `curl` (Linux), `curl.exe` (Windows) |
| `CYCLE_LOG_FILE` | JSONL-лог циклів | `state/cycles.jsonl` |
| `MAX_PAGES` | максимум SSR-сторінок за цикл | `3` |
| `MIN_PAGES` | скільки SSR-сторінок сканувати перед стопом | `2` |
| `ALERT_MAX` | максимум окремих повідомлень за цикл; решта — дайджест | `8` |
| `MAX_FRESH` | запобіжник на кількість нових за цикл | `200` |
| `REQUEST_DELAY_MS` | пауза між сторінками | `700` |
| `BOOTSTRAP_PAGES` | SSR-сторінок у тихий baseline (GQL використовує `GQL_MAX_PAGES`) | `1` |
| `SILENT_BOOTSTRAP` | не слати нічого на першому запуску | `true` |
| `STATE_FILE` | файл стану | `state/olx-watch.json` |
| `GOOGLE_API_KEY` | ключ Gemini (Google AI Studio); вмикає AI-фільтр | — |
| `MATCH_QUERY` | що шукаємо, напр. `Ігрова приставка PlayStation 5 будь-яка версія` | — |
| `AI_PROVIDER` | `decision` (Gemini Decision 1) або `gemini` | `decision` |
| `AI_MODEL` | модель | `gemini-decision-1` |
| `AI_THRESHOLD` | поріг ймовірності 0..1 | `0.5` |
| `AI_FAIL_OPEN` | при збої AI: `true` — слати лот, `false` — пропустити | `true` |
| `AI_CONCURRENCY` | паралельних запитів до AI | `4` |
| `ERROR_NOTIFY` | надсилати помилки циклу в Telegram | `true` |
| `ERROR_AFTER_MINUTES` | тихнути, доки збій не триває стільки хвилин | `15` |
| `ERROR_THROTTLE_MINUTES` | мінімальний інтервал між помилками одного типу | `30` |
| `GQL_ENABLED` | основне джерело — GraphQL (`false` — тільки SSR) | `true` |
| `GQL_CATEGORY_ID` | id категорії для GraphQL; має відповідати `OLX_URL` | `101` |
| `GQL_CITY_ID` | id міста для GraphQL (Київ = `268`); потрібен для `distance` | `268` |
| `GQL_DISTANCE_KM` | серверний радіус; порожньо = `search[dist]` з URL; вимикає `distance` | — |
| `MAX_DISTANCE_KM` | клієнтський запобіжник, якщо серверний радіус вимкнено; порожньо = 2× радіус або `30` | — |
| `GQL_MAX_PAGES` | максимум 50-лотових GQL-сторінок за цикл (не плутати з `MAX_PAGES` для SSR) | `4` |
| `SSR_SAFETY_MINUTES` | як часто робити повний SSR-скан як страховку | `30` |
| `SHADOW_COMPARE` | увімкнути тіньове порівняння SSR↔GQL | `false` |
| `SHADOW_INTERVAL_MINUTES` | як часто запускати тіньовий зонд | `10` |

`sort_by=created_at:desc` для GQL зашитий у код і не налаштовується: OLX ігнорує `order`, `sort` і невідомі ключі, тож помилка в env тихо повернула б релевантність. `MAX_PAGES`, `MIN_PAGES`, `BOOTSTRAP_PAGES` діють лише на SSR.

## Зміна `.env` (токен, URL, AI, інтервал)

`EnvironmentFile` читається **лише при старті процесу**, тому після будь-яких правок `.env`:

```bash
sudo nano /opt/olx-watch/.env
sudo systemctl restart olx-notify
systemctl is-active olx-notify            # active
journalctl -u olx-notify -n 15 --no-pager # перевірити, що підхопилось
```

У стартовому лозі видно, що саме застосувалось:

```
  search: https://www.olx.ua/...
  interval: 5 min
  pages/cycle: 3
  ai: decision/gemini-decision-1, threshold 0.5, query "..."
```

Важливо:

- `systemctl restart` достатньо для `.env`. `sudo systemctl daemon-reload` потрібен **лише** якщо змінювали сам файл `olx-notify.service` (юніт).
- Якщо змінили `OLX_URL`, стан автоматично скидається: перший цикл буде тихим baseline (без повідомлень).
- Якщо `ai:` у лозі показує `off` — не задані `GOOGLE_API_KEY` або `MATCH_QUERY`.
- Після рестарту перший цикл виконується одразу (повний скан), далі — кожні `POLL_INTERVAL_SECONDS` (або legacy `POLL_INTERVAL_MINUTES`).

## AI-фільтр релевантності

За замовчуванням нові лоти йдуть у Telegram як є. Якщо задати `MATCH_QUERY` і `GOOGLE_API_KEY`, кожен новий лот спершу перевіряється моделлю.

Використовується **Gemini Decision 1** через `Decisions API` — окремий тип моделі, який не пише текст, а повертає калібровану ймовірність для питання «так/ні»:

```
POST https://generativelanguage.googleapis.com/v1beta/decisions
{ "model": "gemini-decision-1", "input": "<назва + опис + параметри + ціна>",
  "questions": { "is_target": { "type": "noul", "instructions": "...", "criteria": {...} } } }
→ { "answers": { "is_target": { "noul": 0.976, "confidence": 0.976 } } }
```

Лот проходить, якщо `noul >= AI_THRESHOLD`. Приклад на реальних оголошеннях:

| Оголошення | P(це PS5) |
| --- | --- |
| Sony PlayStation 5 Slim Digital | 0.976 |
| Sony PlayStation 5 + 2 геймпади | 0.990 |
| PlayStation 4 Pro | 0.033 |
| PlayStation VR 2 | 0.022 |
| Гра для PS5 (диск) | 0.045 |

Що це дає:

- **Дешево:** оплачуються лише вхідні токени (~290 на лот), `output_tokens` завжди 0.
- **Швидко:** ~0.3–0.6 с на лот, 4 запити паралельно.
- **Передбачувано:** ймовірність калібрована, поріг налаштовується; жодного парсингу тексту.
- **Безпечно:** при збої API спрацьовує `AI_FAIL_OPEN` (за замовчуванням лот все одно надсилається) і автоматичний fallback на `gemini-3.5-flash-lite`.

Відсіяні лоти не зникають безслідно — у логах видно причину та ймовірність:

```
AI skip #941452981 (P(yes)=0.057): продам ігрову приставку ПС 4 про
AI skip #922962038 (P(yes)=0.041): PlayStation VR 2
AI filter: 3 matched, 5 skipped.
```

Вимикається просто: приберіть `MATCH_QUERY` або `GOOGLE_API_KEY`.

## Що саме надсилається в Telegram

Сервіс пише в чат **тільки** ці чотири типи повідомлень:

**1. Нове оголошення, що пройшло AI-фільтр** — окреме повідомлення на лот (до `ALERT_MAX` за цикл):

```
🆕 <a href="…">Playstation 5 slim</a>
💵 20 000 грн.
📍 Київ
👤 Игррь
🕒 20.11, 17:07
```

Якщо OLX віддає номер телефону в розмітці — додається рядок `📞 +380…` (клікабельний `tel:`). На практиці OLX майже завжди віддає лише прапорець «телефон є», а сам номер ховається за кліком у застосунку після входу, тому рядка зазвичай не буде.

**2. Дайджест** — якщо нових більше за `ALERT_MAX` (наприклад, після простою): заголовок «📦 N нових оголошень», 5 останніх із цінами, і посилання на пошук.

**3. Перший запуск** — лише якщо `SILENT_BOOTSTRAP=false`: «✅ Моніторинг OLX запущено, у базі N оголошень». За замовчуванням вимкнено.

**4. Помилки** (лише якщо збій затягнувся):

```
⚠️ OLX watcher — цикл
Unexpected page on page 1: … [HTTP 200, 3312 KB, title «…»]
Триває: 16 хв
🕒 20.11, 18:02
```

```
⚠️ OLX watcher — AI
AI-фільтр недоступний, надіслано всі нові лоти (AI_FAIL_OPEN=true).
Триває: 18 хв
🕒 20.11, 18:02
```

```
✅ OLX watcher — відновлено
Збій «цикл» тривав 21 хв.
🕒 20.11, 18:23
```

Правила для помилок:

- **короткі збої не турбують:** повідомлення йде лише якщо помилка триває `≥ ERROR_AFTER_MINUTES` (15 хв) — блип на 2–6 хвилин проходить тихо;
- якщо збій усе ж повідомили, після відновлення прийде `✅ відновлено` з тривалістю;
- після повідомлення — не частіше ніж раз на `ERROR_THROTTLE_MINUTES` (30 хв) для кожного типу (`цикл`, `AI`);
- усе це зберігається у `state/errors.json`, тому crash-loop після рестарту теж не заспамить чат;
- помилки самого Telegram не надсилаються в Telegram (очевидно) — вони тільки в journal;
- вимикається: `ERROR_NOTIFY=false` + `systemctl restart olx-notify`.

**Чого в Telegram немає:** щоденних «+0 new», статусів запуску, логів AI по кожному відсіяному лоту, сирих стектрейсів. Усе це — тільки в `journalctl -u olx-notify`.

## Ресурси та ліміти InterServer

Офіційний FAQ InterServer: **1 Linux slice = $3/міс, 1 CPU, 2 GB RAM, 40 GB SSD, 2 TB transfer/міс, спільний 10 Gbps порт, 1 public IP**.

| Параметр | Наш сервіс |
| --- | --- |
| Трафік за fast-цикл (30 с) | GQL ~0.12 МБ + REST ~0.1–0.45 МБ ≈ **0.2–0.6 МБ** |
| Трафік на добу (30 с) | **~0.6–1.7 ГБ** |
| Трафік на місяць | **~18–50 ГБ** (1–2.5% від 2 ТБ) |
| RAM | Node ~50–70 МБ (юніт обмежує 200 МБ) |
| CPU | кілька секунд на цикл, idle решту часу |
| Диск | код + стан < 100 МБ |

Тобто ліміт у 2 ТБ не є обмеженням навіть близько: навіть із fast lane це ~18–50 ГБ/міс (1–2.5% від 2 ТБ). Якщо трафік критичний — `REST_ENABLED=false` прибирає найважчу частину, залишаючи GQL fast lane.

## Нюанси

- Перший запуск нічого не шле — це нормально (baseline).
- Якщо з'явилося більше `ALERT_MAX` нових (наприклад, після простою) — прийде один дайджест з останніми 5 і посиланням на пошук.
- Telegram-помилки ретраяться (у т.ч. 429 з `retry_after`); якщо відправка остаточно не вдалася, цикл не падає, але лот позначається як оброблений.
- Стан — атомарний JSON (`tmp` + `rename`), тому перезапуск у будь-який момент безпечний.
- Якщо змінити `OLX_URL`, стан автоматично скидається і новий пошук стартує з baseline.
- `.env` має читатися користувачем сервісу (`olx`): `sudo chown olx:olx /opt/olx-watch/.env` (systemd читає `EnvironmentFile` як root, але ручний `node dist/notify.js` — від `olx`).
