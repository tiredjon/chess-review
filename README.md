# Chess Review

Разбор шахматных партий в духе Game Review на Chess.com, но на открытом движке и с честными объяснениями:

- точность игрока за партию и по фазам (формула Lichess и приближение формулы Chess.com), рейтинг партии;
- класс каждого хода — от «блестящего» до «зевка», плюс «упущение»;
- тактические мотивы (вилка, связка, мат по последней горизонтали…) для сыгранного хода, упущенной линии и опровержения;
- объяснения человеческим языком, построенные только на фактах из анализа Stockfish (LLM по желанию; без ключа работают шаблоны);
- импорт партий с Lichess, Chess.com и вставкой PGN;
- статистика по всем партиям и пазлы из собственных ошибок с интервальным повторением;
- сравнение с рейтинговой группой: средняя точность игроков вашего рейтинга и контроля на Chess.com — на плашках партии и в статистике;
- бесплатный режим: анализ движком Stockfish (WASM) прямо в браузере — разбор тот же, что у сервера;
- режим исследования: свои ходы на доске разбора, оценка и лучшая линия любой позиции (движок в браузере или на сервере);
- публичные ссылки на разбор и Telegram-бот: прислал ник — получил разбор последней партии;
- интерфейс и объяснения на русском и английском.

Полное ТЗ, все принятые решения и заметки по окружению — в [SPEC.md](SPEC.md).

## Стек

| Слой | Технологии |
|---|---|
| Backend | Python 3.12, FastAPI, Pydantic v2, SQLAlchemy 2 (async), Alembic |
| Шахматы | python-chess, Stockfish 19 (пул UCI-процессов); в браузере — Stockfish.js 19 lite (WASM, Web Workers) |
| Очередь | ARQ на Redis: анализ и импорт — фоновые задачи |
| БД | PostgreSQL 17 |
| Auth | свой JWT (access в памяти браузера, refresh в httpOnly-cookie с ротацией), пароли — argon2id |
| LLM | Gemini / OpenAI / Anthropic через официальные SDK или без LLM (шаблоны) |
| Frontend | Next.js 16 (App Router, Cache Components), React 19, TypeScript, Tailwind 4, react-chessboard, chess.js, Recharts |
| Тесты | pytest + pytest-asyncio, Playwright (сквозные сценарии) |
| Инфра | Docker Compose: postgres, redis (AOF), migrate, api, worker, web; bot — по профилю; CI — GitHub Actions |

## Быстрый старт

Приложение запускается на своём компьютере; у каждого — свои пользователи и партии.

Нужны: Docker Desktop или OrbStack (Docker Compose 2.24+; дайте ему не меньше 4 ГБ памяти), `git`, `make`. На Windows — всё внутри WSL 2 (Ubuntu): Docker Desktop с интеграцией WSL, репозиторий клонировать в домашнюю папку WSL.

```bash
git clone https://github.com/tiredjon/chess-review.git && cd chess-review
cp .env.example .env
```

В `.env` впишите `JWT_SECRET=` — вывод `openssl rand -base64 32` (иначе после каждого перезапуска API придётся входить заново) и при желании `ENGINE_POOL_SIZE` — процессов Stockfish для анализа (по умолчанию 4; число ядер минус 1–2, на 4-ядерной машине — 2). Затем:

```bash
make app
```

Первая сборка — несколько минут. Откройте http://localhost:3000, зарегистрируйтесь (email и пароль хранятся только у вас) и загрузите партии по нику Lichess / Chess.com или вставкой PGN. Остановить — `make down`, данные остаются в томах Docker; запустить снова — `make app`. Обновиться — `git pull && make app` (миграции применяются сами).

Анализ партии на сервере (воркер со Stockfish, глубина 18) — 40–60 с на 4 ядрах; «В браузере» считает сам браузер.

## Режимы запуска

| Команда | Что поднимает | Когда |
|---|---|---|
| `make app` | прод-сборки: `next build` + `next start`, uvicorn и воркер без перезагрузок, код внутри образов; сервисы поднимаются сами после перезапуска Docker | пользоваться |
| `make up` | dev-серверы: hot reload web и API, воркер перезапускается при правке кода, код — из папок репозитория | разрабатывать |

Оба режима — одни и те же порты, `.env`, БД и Redis (тома Docker); переключаться можно в любую сторону, `make down` останавливает любой. В `make app` правки кода подхватываются только пересборкой (`make app`). Остановка воркера в `make app` ждёт идущий анализ до 2 минут, недоделанный продолжается после запуска; очередь задач в Redis сохраняется на диск (AOF).

После старта: интерфейс — http://localhost:3000, API — http://localhost:8000 (`/docs` — OpenAPI). Порты меняются в `.env` (`WEB_PORT`, `API_PORT`, …); при смене `WEB_PORT` добавьте новый origin в `CORS_ORIGINS`.

Первый зарегистрированный пользователь получает запись dev-пользователя из начальной миграции — вместе с партиями, анализами и пазлами, которые были загружены до появления входа (отключается `AUTH_CLAIM_DEV_USER=false`). На новой установке эта запись пустая.

## Бэкапы

```bash
make backup          # backups/chess_review-<дата>.dump + .counts (число строк в таблицах)
make restore-check   # восстановить последний бэкап в отдельную БД, сверить, удалить её
make restore FILE=backups/chess_review-<дата>.dump   # вернуть рабочую БД к бэкапу
```

Хранятся последние 14 бэкапов (`BACKUP_KEEP`). `make restore` сначала снимает бэкап текущего состояния, на время восстановления останавливает api / worker / web / bot и восстанавливает в одной транзакции: при ошибке БД остаётся как была. Папка `backups/` в git не идёт; храните копии ещё где-нибудь (облако, другой диск). Ежедневно — например, через `crontab -e`: `0 21 * * * cd /путь/к/chess-review && PATH=/usr/local/bin:/opt/homebrew/bin:$PATH make backup >> backups/cron.log 2>&1` (Docker должен быть запущен).

Полезные команды (`make help` — все):

| Команда | Что делает |
|---|---|
| `make app` | поднять весь стек в быстром режиме (прод-сборки) |
| `make up` / `make down` | поднять весь стек в dev-режиме / остановить любой |
| `make logs` | логи всех сервисов |
| `make services` | только postgres и redis (для локальной разработки и тестов) |
| `make install` | зависимости backend (`uv sync`) и web (`npm ci`) |
| `make migrate` | миграции к локальной БД |
| `make test` | линтеры, mypy, tsc и все тесты backend |
| `make test-docker` | тесты backend в Docker-образе (там есть Stockfish) |
| `make e2e` | Playwright по поднятому стеку: smoke и движок в браузере |
| `make bot` | Telegram-бот (см. ниже) |
| `make backup` / `make restore-check` / `make restore FILE=…` | бэкап БД, проверка восстановления, восстановление |

Локально без Docker: `make services`, затем `cd backend && uv run alembic upgrade head && uv run uvicorn app.main:create_app --factory --reload`, воркер — `uv run arq app.workers.settings.WorkerSettings`, web — `cd web && NEXT_PUBLIC_API_URL=http://localhost:8000 npm run dev`. Для анализа нужен Stockfish в `PATH` (`brew install stockfish`).

## Переменные окружения

Все — в [.env.example](.env.example) с комментариями. Главные:

| Переменная | По умолчанию | Назначение |
|---|---|---|
| `APP_ENV` | `dev` | `dev` / `test` / `prod`; в `prod` обязателен `JWT_SECRET` |
| `API_PORT`, `WEB_PORT`, `POSTGRES_PORT`, `REDIS_PORT` | 8000, 3000, 5432, 6379 | порты на хосте |
| `CORS_ORIGINS` | `["http://localhost:3000"]` | origin фронтенда (запросы идут из браузера с cookie) |
| `DATABASE_URL`, `REDIS_URL` | localhost | для запуска вне Docker (в compose переопределяются) |
| `JWT_SECRET` | — | ключ подписи токенов; `openssl rand -base64 32`. Без него в dev ключ случайный на каждый запуск API |
| `ACCESS_TOKEN_TTL_S`, `REFRESH_TOKEN_TTL_DAYS` | 900, 30 | срок access- и refresh-токенов |
| `COOKIE_SECURE`, `COOKIE_SAMESITE` | `false`, `lax` | cookie refresh-токена: `true` за HTTPS; `none` — если web и API на разных сайтах |
| `AUTH_CLAIM_DEV_USER` | `true` | первый зарегистрированный получает данные dev-пользователя |
| `RATE_LIMIT_ENABLED` | `true` | лимиты запросов (Redis) |
| `RATE_LIMIT_IMPORT`, `RATE_LIMIT_ANALYZE`, `RATE_LIMIT_LLM` | 30/hour, 100/hour, 300/hour | на пользователя; LLM не считается при `LLM_PROVIDER=none` |
| `RATE_LIMIT_LOGIN`, `RATE_LIMIT_REGISTER` | 10/minute, 10/hour | на IP (`TRUST_FORWARDED_FOR=true` — IP из `X-Forwarded-For` за своим прокси) |
| `STOCKFISH_PATH`, `ENGINE_POOL_SIZE`, `ENGINE_THREADS`, `ENGINE_HASH_MB` | `stockfish`, 4, 1, 128 | движок и пул процессов |
| `ANALYSIS_DEPTH`, `ANALYSIS_MULTIPV` | 18, 3 | глубина анализа и число линий |
| `WORKER_MAX_JOBS`, `ANALYSIS_JOB_TIMEOUT_S` | 2, 1800 | партий одновременно в воркере и таймаут одной |
| `IMPORT_USER_AGENT`, `LICHESS_TOKEN` | — | User-Agent обязателен для Lichess; токен необязателен (быстрее выгрузка) |
| `LLM_PROVIDER` | `none` | `none` / `gemini` / `openai` / `anthropic`; ключ — `GEMINI_API_KEY` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` |
| `LLM_MODEL` | — | своя модель вместо модели по умолчанию провайдера |
| `EXPLORE_DEPTH`, `EXPLORE_POOL_SIZE` | 18, 1 | режим исследования через API: глубина и процессы Stockfish в API (запускаются при первом запросе) |
| `BROWSER_MIN_DEPTH` | 10 | меньшая глубина анализа из браузера не сохраняется |
| `RATE_LIMIT_BROWSER`, `RATE_LIMIT_EXPLORE` | 300/hour, 600/hour | сохранение анализов из браузера и оценки позиций движком API — на пользователя |
| `TELEGRAM_BOT_TOKEN`, `PUBLIC_WEB_URL` | —, `http://localhost:3000` | Telegram-бот и адрес для ссылок на разбор |
| `BOT_MAX_CONCURRENCY`, `BOT_ANALYSIS_TIMEOUT_S`, `RATE_LIMIT_BOT` | 4, 600, 20/hour | разборов одновременно, ожидание анализа, лимит на чат |

## Движок в браузере и режим исследования

На экране разбора перед запуском анализа выберите «Где считать»: «На сервере» (воркер, полный Stockfish 19) или «В браузере» — бесплатно, считает компьютер пользователя: Stockfish.js 19 lite в нескольких Web Workers по той же схеме, что и сервер, затем сервер делает по этим оценкам обычный разбор (классы, точность, мотивы) и сохраняет его. Пазлы из такого анализа тоже досчитывает браузер.

Сделайте на доске разбора свой ход — откроется исследование: оценка, лучшая линия и стрелка лучшего хода для любой позиции, переключатель «Браузер / Сервер».

Файлы движка лежат в `web/public/engine/` (GPL-3.0, без изменений); обновить — `cd web && node scripts/fetch-engine.mjs --version <версия>` (npm-пакет `stockfish`, архив сверяется по контрольной сумме реестра).

## Telegram-бот

Прислали ник Lichess или Chess.com — бот разбирает последнюю партию: точность обеих сторон, рейтинг партии, до трёх ключевых ошибок игрока, итог и публичная ссылка на полный разбор (`/share/{token}`, открывается без входа).

1. В Telegram напишите [@BotFather](https://t.me/BotFather) → `/newbot`, задайте имя и username бота — он пришлёт токен вида `123456:ABC…`.
2. Добавьте в `.env`: `TELEGRAM_BOT_TOKEN=<токен>` и `PUBLIC_WEB_URL=<публичный адрес веб-приложения>` (с `localhost` ссылки из Telegram откроются только на этой машине).
3. При поднятом стеке (`make up`): `make bot`. Логи — `docker compose logs -f bot`.

Команды: `/lichess <ник>`, `/chesscom <ник>`, просто ник — кнопки выбора площадки, `/lang ru|en` — язык ответов, `/help`. Анализ считает тот же воркер, что и для приложения; бот получает обновления long polling'ом (вебхук и открытый порт не нужны). Локально без Docker: `cd backend && uv run python -m app.bot`.

## Тема Chess.com (необязательно)

По умолчанию доска — процедурная «деревянная», фигуры — набор Celtic (MIT, `web/public/pieces/`), звуков нет. Для личного использования можно положить картинки и звуки Chess.com в `web/public/chesscom/` (папка в `.gitignore`, в репозиторий не попадает):

- `pieces/{wk,wq,wr,wb,wn,wp,bk,bq,br,bb,bn,bp}.png` — фигуры, например набор `neo_wood` 300 px: `https://images.chesscomfiles.com/chess-themes/pieces/neo_wood/300/wk.png`;
- `board.png` — доска 8×8 без координат (приложение рисует свои);
- `sounds/*.mp3` — `move-self`, `move-opponent`, `capture`, `castle`, `move-check`, `promote`, `game-start`, `game-end`, `illegal`, `correct`, `incorrect`, `notify` из `https://images.chesscomfiles.com/chess-themes/sounds/_MP3_/default/<имя>.mp3`.

curl и скрипты упираются в проверку Cloudflare, поэтому файлы сохраняются из обычной вкладки браузера: открыть ссылку и сохранить, или выполнить `fetch(...)` в консоли страницы на localhost (CDN отдаёт картинки с CORS). Наличие проверяется по `pieces/wk.png` и `board.png`; файлы подхватываются после перезагрузки страницы. Подробности — «Заметки по окружению» в SPEC.md.

## Тесты

```bash
make test
```

То же запускает CI (GitHub Actions, `.github/workflows/ci.yml`) на каждый push и pull request — со Stockfish 19, поэтому тесты движка там не пропускаются. Линтеры (ruff, mypy strict, eslint, tsc) и все тесты backend: доменная логика на фиксированных позициях, API на тестовой БД `chess_review_test` (пересоздаётся на каждый прогон) и Redis-базе 15, воркер — на фейковом движке. Тесты с настоящим Stockfish пропускаются, если его нет локально; в Docker-образе — обязательны (`make test-docker`). Сетевые тесты против живых Lichess / Chess.com: `cd backend && NETWORK_TESTS=1 uv run pytest tests/test_import_live.py`.

Сквозные сценарии в браузере — по уже поднятому стеку, в `make test` не входят: smoke (регистрация → вход → вставка PGN → анализ по SSE → разбор → статистика → пазл → выход) и движок в браузере (анализ в браузере → пазл → исследование движком браузера и сервера → публичная ссылка без входа и её отзыв):

```bash
make up && make e2e
```

Браузер — установленный Google Chrome; без него — `cd web && npx playwright install chromium` и `E2E_CHANNEL= make e2e`. Другой адрес фронтенда — `E2E_BASE_URL=http://localhost:3001 make e2e`.

## Пазлы для уже разобранных партий

Пазлы создаются воркером сразу после анализа. Для анализов, сделанных раньше (или после изменения правил отбора), — бэкфилл:

```bash
docker compose exec worker python scripts/generate_puzzles.py
```

или локально `cd backend && PYTHONPATH=. uv run python scripts/generate_puzzles.py` (нужен Stockfish). Повторный запуск безопасен: состояние повторения уже существующих пазлов сохраняется.

## Библиотека пазлов Lichess

Кроме пазлов из своих ошибок, во вкладках «По темам» и «На время» есть задачи из открытой базы Lichess (CC0) — с подбором по рейтингу в пазлах. Импорт (нужна утилита `zstd`, файл ~310 МБ, в базу попадает ~200 тыс. задач — до 450 на каждую пару «тема × сотня рейтинга»):

```bash
mkdir -p backend/data/lichess
curl -o backend/data/lichess/lichess_db_puzzle.csv.zst https://database.lichess.org/lichess_db_puzzle.csv.zst
cd backend && PYTHONPATH=. uv run python -m app.puzzles.library_import data/lichess/lichess_db_puzzle.csv.zst
```

Повторный импорт обновляет рейтинги тех же задач и добавляет новые. `backend/data/` в git не идёт.

## Структура репозитория

```
backend/
  app/
    api/        роуты v1 (auth, games, analyses, browser, engine, imports, explain, stats, puzzles, shared), схемы, ошибки с кодами, лимиты
    bot/        Telegram-бот: Bot API (long polling), разбор последней партии по нику, тексты RU/EN
    auth/       пароли (argon2), JWT, refresh-токены с ротацией
    core/       конфиг, логирование, коды ошибок, разбор лимитов
    db/         модели SQLAlchemy, сессии, выбор показываемой точности
    engine/     пул Stockfish, анализатор позиций, кэш оценок, проверка оценок из браузера
    review/     чистая доменная логика: win%, точность, классы, фазы, дебюты, мотивы, pipeline
    explain/    факты для объяснений, шаблоны RU/EN, провайдеры LLM, проверка SAN, кэш
    importers/  Lichess, Chess.com, PGN
    puzzles/    генерация пазлов и интервальное повторение
    stats/      агрегаты статистики в SQL
    workers/    ARQ-задачи: анализ, импорт, прогресс в Redis
  alembic/      миграции
  scripts/      база дебютов, калибровка точности, бэкфилл пазлов
  tests/        pytest
web/
  src/app/      страницы: (auth) — вход и регистрация, (app) — главная, партии, разбор, статистика, пазлы, профиль; share — публичный разбор
  src/components/
  src/lib/      клиент API и сессии, i18n (словари RU/EN), движок в браузере (engine/), шахматные утилиты, тема доски, звуки
  public/engine/ Stockfish.js (WASM), scripts/fetch-engine.mjs
  e2e/          Playwright: smoke и движок в браузере
scripts/         бэкап и восстановление БД
.github/         CI
docker-compose.yml (+ docker-compose.app.yml для make app), Makefile, .env.example, SPEC.md
```
