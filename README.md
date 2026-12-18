# relocation-hub

A dashboard for tracking jobs and visas abroad. Each user follows the countries they care about; every country has its visa routes with a fit percentage, to-dos, saved job listings, and there is a profile and CV. It connects to Claude over MCP; Claude adds job listings, updates application statuses and fills in visa routes.

- **Server:** [Bun](https://bun.sh) + [Hono](https://hono.dev)
- **Database:** SQLite (WAL) + [Drizzle ORM](https://orm.drizzle.team), a single file, no separate service
- **Frontend:** plain HTML, CSS and ES modules; no build step
- **Dependencies:** 3 runtime packages (`hono`, `drizzle-orm`, `zod`)

> The interface is in Turkish and titled "Fırsat paneli" (opportunity panel). UI labels below are given as they appear on screen, with an English gloss in brackets.

## Quick start

```bash
bun install
cp .env.example .env
bun run dev            # http://localhost:3000
```

1. Create the first account on the page that opens. The first account automatically becomes the **admin**.
2. The country and visa route catalogue is loaded from `seed/catalogue.json` on first start.
3. Pick your countries with **Ülke ekle** (Add country) on the countries page.
4. Import your personal data (job listings, tasks, profile, fit scores) via **Ayarlar → Yedek yükle** (Settings → Upload backup).

> Do not commit personal backup files to the repo. `.gitignore` already excludes them (`relocation-hub-*.json`, and `firsat-paneli-*.json` and `*verim*.json` from older versions).

## Countries

- **One card per country.** Groups such as Schengen, the EU or the Nordics are never cards; they are tags on each country (`AB`, `Schengen`), and countries are grouped by region (Europe, North America, Asia and so on).
- The catalogue ships with 46 countries: every Schengen and EU country (except Cyprus), the UK, the US, Canada, Australia, New Zealand, the UAE, Qatar, Saudi Arabia, Singapore, Japan, South Korea, Malaysia, Georgia, Serbia and Montenegro. EU countries come with an EU Blue Card route.
- **Each user chooses their own countries.** **Ülke ekle** (Add country) opens a searchable picker; search by name, region or tag (for example "Schengen"). Removing a country from your panel keeps its jobs, tasks and notes.
- **Anyone can add a missing country.** If it is not in the picker, add it by name under **Listede yok mu?** (Not in the list?). Adding a name that already exists simply follows that country.
- Writing to a country (a job, a task, a note or a fit score, from the panel or from Claude) puts it back on your panel.
- Only the admin can edit or delete catalogue countries. A country cannot be deleted while anyone has data in it.

### Upgrading from the old regional cards

Earlier versions had "Avrupa (Schengen)", "Kuzey Avrupa" and "Birleşik Krallık ve İrlanda" cards. On the first start after upgrading, the app:

- moves each visa route to its own country and carries every user's fit score with it;
- makes users who followed a regional card follow its countries instead;
- deletes the old card if nobody stored anything in it. If someone did, the card stays, marked "(eski)" (old), until its jobs are moved to the right country (**Düzenle → Ülke**, Edit → Country).

Old backup files import cleanly: old ids are mapped to the new ones.

## Connecting Claude (MCP)

1. Create an API key under **Ayarlar → Claude bağlantısı** (Settings → Claude connection).
2. Add the URL shown (`https://YOUR-DOMAIN/mcp?key=fp_...`) to claude.ai as a custom connector.
3. For Claude to reach the URL, the app must be accessible from the internet over HTTPS. You can deploy it to a server, or run it locally behind a tunnel (e.g. Cloudflare Tunnel).

The URL contains the key, so keep it as safe as a password. You can delete the key from Settings at any time; an `Authorization: Bearer fp_...` header is also accepted.

| Tool | What it does |
|---|---|
| `get_overview` | The countries on the user's panel, best fit, job counts |
| `list_countries` | The whole catalogue with regions, tags and whether the user follows each country |
| `get_country` | A country's visa routes, tasks and job listings |
| `add_country` / `track_country` | Put a country on the panel (adding it to the catalogue if missing), show or hide it |
| `get_profile` / `update_profile` | Read / update the profile |
| `list_jobs` / `add_job` / `update_job` / `delete_job` | List and add job listings (`external_id` prevents duplicates), update status or country, remove |
| `add_task` / `update_task` | Add a task, tick it off |
| `set_country_note` | Personal note and links for a country |
| `set_assessment` | Fit (0-100), criteria met, gaps and verdict for a visa route |
| `upsert_country` / `upsert_route` | (admin) Edit the shared catalogue |

## Features

- **Countries:** grouped by region, or sorted by fit or name; tags for EU and Schengen membership.
- **Job listings:** edit every field in a dialog (**Düzenle**, Edit), move a job to another country, delete it. The applications page has search, country and status filters, and exports the filtered list as CSV (semicolon-separated, opens in Excel with Turkish characters intact).
- **Backups:** importing the same backup twice does not duplicate jobs or tasks.
- **Account:** change your password under **Ayarlar → Şifre** (Settings → Password); this signs out your other devices.

## Deployment (server)

### Docker

```bash
docker build -t relocation-hub .
docker run -d --name relocation-hub -p 3000:3000 -v relocation-hub-data:/app/data \
  -e COOKIE_SECURE=true -e TRUST_PROXY=true relocation-hub
```

The database and CVs live in `/app/data`, i.e. on the volume. To back up, take a copy of that folder or download the JSON backup from Settings. The container runs as the unprivileged `bun` user; a volume created by an older image as root needs `chown -R 1000:1000` once.

### Directly with Bun

```bash
bun install --production
NODE_ENV=production bun src/index.ts
```

Put Caddy or Nginx in front to handle HTTPS, and set `COOKIE_SECURE=true` and `TRUST_PROXY=true`.

## Configuration (`.env`)

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | |
| `DATABASE_PATH` | `./data/app.db` | SQLite file |
| `UPLOAD_DIR` | `./data/uploads` | CV files |
| `ALLOW_SIGNUP` | `false` | Allow new sign-ups after the first account |
| `COOKIE_SECURE` | `true` in production | Only send the cookie over HTTPS |
| `TRUST_PROXY` | `false` | Set `true` behind a reverse proxy or tunnel, so rate limits use the client's address from `X-Forwarded-For`. Leave `false` without a proxy, as clients could then forge that header. |
| `SESSION_DAYS` | `30` | Session length (extended with use) |
| `MAX_UPLOAD_MB` | `10` | CV size limit |

## Multiple users

- Countries and visa routes form a **shared catalogue**; any user can add a missing country, only the admin can edit or delete.
- Which countries appear on the panel, fit scores, job listings, tasks, country notes, profile and CV are **private to each user**.
- Set `ALLOW_SIGNUP=true` to let others register.

## Commands

| Command | |
|---|---|
| `bun run dev` | Development server that restarts on changes |
| `bun run start` | Production |
| `bun test` | End-to-end API tests (in-memory SQLite) |
| `bun run typecheck` | TypeScript check |
| `bun run seed` | Add what is new in `seed/catalogue.json` and fill empty fields; never overwrites or deletes |
| `bun run seed --overwrite` | Replace existing catalogue entries with the file's values (overwrites research Claude added) |
| `bun run seed file.json email` | As well as the catalogue, load a personal backup for a user |
| `bun run db:generate` | Generate a new migration after changing `src/db/schema.ts` |

Migrations live in the `drizzle/` folder and are applied automatically when the app starts. The catalogue file has a `version`; when it is higher than the one last synced, new countries and routes are added on start-up. Countries an admin deleted are not brought back until the next version.

## API

All endpoints are under `/api` and speak JSON. Authentication: session cookie or `Authorization: Bearer fp_...`.

```
POST   /api/auth/register | /login | /logout     GET /api/auth/status
GET    /api/me                                   PUT /api/me/password  (session only)
GET    /api/overview
GET    /api/countries                            POST /api/countries   (add or follow by name)
GET    /api/countries/:id                        PUT /api/countries/:id/note
PUT    /api/countries/:id/track                  PUT|DELETE /api/countries/:id (admin)
PUT|DELETE /api/routes/:id (admin)               PUT /api/assessments/:routeId
GET    /api/jobs?country=&status=                POST /api/jobs
PATCH  /api/jobs/:id                             DELETE /api/jobs/:id
POST   /api/tasks                                PATCH|DELETE /api/tasks/:id
GET    /api/profile                              PUT /api/profile
POST   /api/profile/cv  (multipart "file")       GET /api/profile/cv
GET    /api/tokens                               POST /api/tokens   DELETE /api/tokens/:id
GET    /api/export                               POST /api/import
POST   /mcp                                      (MCP, JSON-RPC)
```

## Security

- Passwords are stored with argon2id; login, registration and password changes are rate-limited per IP.
- The first sign-up is checked and written in one transaction, so two racing sign-ups on a fresh install cannot both become admin.
- The session cookie is `HttpOnly` and `SameSite=Lax`; only its hash (SHA-256) is stored in the database.
- API keys are also stored as hashes and are shown only once, when created.
- Strict CSP (scripts and styles from the app's own origin only), CSRF protection for cookie sessions, input validation (zod).
- CVs are served only to their owner. Only PDF, DOC and DOCX are accepted, checked by the file's first bytes as well as its declared type. Uploading a new CV deletes the old file.
- Static assets are linked with a hash of their contents, so browsers never run a stale `app.js` after an update.

## Project structure

```
src/
  index.ts         server entry point
  app.ts           Hono app, security headers, static files
  auth.ts          passwords, sessions, API keys, auth middleware, client IP
  catalogue.ts     catalogue sync and the mapping of old ids
  services.ts      data access (shared by the API and MCP)
  mcp.ts           MCP endpoint for Claude
  seed.ts          catalogue loading from the command line
  routes/          /api/auth and /api endpoints
  db/schema.ts     Drizzle schema
drizzle/           SQL migrations
public/            frontend (index.html, app.js, style.css)
seed/catalogue.json
test/api.test.ts
```
