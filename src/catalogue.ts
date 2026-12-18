// The shared country and visa-route catalogue: syncing it from seed/catalogue.json and
// upgrading ids from older catalogue versions (e.g. the old "schengen" card, now one card per country).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { and, count, eq, ne, or, sql } from "drizzle-orm";
import { db, schema } from "./db/client";
import type { Link } from "./db/schema";

const { countries, routes, assessments, userCountries, jobs, tasks, meta } = schema;

export const CATALOGUE_FILE = join(import.meta.dir, "../seed/catalogue.json");

type SeedCountry = { id: string; name: string; region?: string; tags?: string[]; sort?: number; summary?: string; researchedAt?: number | null };
type SeedRoute = { id: string; countryId: string; name: string; sub?: string; kind?: string; description?: string; time?: string; cost?: string; sources?: Link[]; sort?: number };
type Legacy = {
  routes?: Record<string, string>; // old route id -> new route id
  countries?: Record<string, string[]>; // old country id -> countries that replace it (listing itself = kept)
  previous?: Record<string, Partial<Record<"name" | "summary", string>>>; // older seed values
};
export type Catalogue = { version: number; countries?: SeedCountry[]; routes?: SeedRoute[]; legacy?: Legacy };

export const RETIRED_NOTE = "Bu eski bölge kartı ülkelere bölündü. İlanlarını ve görevlerini ilgili ülkeye taşı; kart boşalınca yönetici silebilir.";

let cached: Catalogue | null = null;
export function loadCatalogue(file = CATALOGUE_FILE): Catalogue {
  if (file !== CATALOGUE_FILE) return JSON.parse(readFileSync(file, "utf8"));
  return (cached ??= JSON.parse(readFileSync(file, "utf8")) as Catalogue);
}

const legacy = () => loadCatalogue().legacy ?? {};

/** Maps a route id from an older catalogue to its current id. */
export const resolveRouteId = (id: string) => legacy().routes?.[id] ?? id;

/** True for old regional cards that no longer exist as a country (e.g. "schengen"). */
export function isRetiredCountry(id: string) {
  const next = legacy().countries?.[id];
  return !!next && !next.includes(id);
}

/** The countries that replace an old regional card, or [] when the id is not an old card. */
export const successorsOf = (id: string) => (legacy().countries?.[id] ?? []).filter((s) => s !== id);

const trLower = (s: unknown) => String(s ?? "").trim().toLocaleLowerCase("tr");
const nowSec = () => Math.floor(Date.now() / 1000);
const stamp = (v: unknown) => (typeof v === "number" && v > 1e9 ? v : v ? nowSec() : null); // seed files use 1 as "researched"
const countryRow = (id: string) => db.select().from(countries).where(eq(countries.id, id)).get();
const routeRow = (id: string) => db.select().from(routes).where(eq(routes.id, id)).get();
const SLUG = /^[a-z0-9-]{1,64}$/;

export function getMeta(key: string) {
  return db.select().from(meta).where(eq(meta.key, key)).get()?.value ?? null;
}
function setMeta(key: string, value: string) {
  db.insert(meta).values({ key, value }).onConflictDoUpdate({ target: meta.key, set: { value } }).run();
}

/** Follows a country on a user's panel. */
export function ensureTracked(userId: number, countryId: string) {
  db.insert(userCountries)
    .values({ userId, countryId, tracked: true })
    .onConflictDoUpdate({ target: [userCountries.userId, userCountries.countryId], set: { tracked: true } })
    .run();
}

/**
 * Adds catalogue entries that are missing. Existing entries are left alone, except that empty fields
 * are filled in, unless `overwrite` is set. Old ids are mapped to current ones and old regional
 * cards are skipped. Call inside a transaction.
 */
export function mergeCatalogue(data: { countries?: unknown[]; routes?: unknown[] }, opts: { overwrite?: boolean } = {}) {
  const n = { countries: 0, routes: 0 };
  for (const raw of data.countries ?? []) {
    const c = raw as SeedCountry;
    if (!c || !SLUG.test(String(c.id)) || !String(c.name ?? "").trim() || isRetiredCountry(c.id)) continue;
    const fields = {
      name: String(c.name).trim().slice(0, 120),
      region: String(c.region ?? "").slice(0, 60),
      tags: Array.isArray(c.tags) ? c.tags.map(String).slice(0, 10) : [],
      sort: Number.isInteger(c.sort) ? Number(c.sort) : 99,
      summary: String(c.summary ?? "").slice(0, 2000),
      researchedAt: stamp(c.researchedAt),
    };
    const cur = countryRow(c.id);
    if (!cur) {
      db.insert(countries).values({ id: c.id, ...fields }).run();
      n.countries++;
    } else if (opts.overwrite) {
      db.update(countries).set({ ...fields, researchedAt: fields.researchedAt ?? cur.researchedAt, updatedAt: nowSec() }).where(eq(countries.id, c.id)).run();
      n.countries++;
    } else {
      const fill = {
        ...(!cur.region && fields.region && { region: fields.region }),
        ...(!cur.tags.length && fields.tags.length && { tags: fields.tags }),
        ...(!cur.summary && fields.summary && { summary: fields.summary }),
      };
      if (Object.keys(fill).length) db.update(countries).set(fill).where(eq(countries.id, c.id)).run();
    }
  }

  for (const raw of data.routes ?? []) {
    const r = raw as SeedRoute;
    if (!r || !SLUG.test(String(r.id)) || !String(r.name ?? "").trim()) continue;
    const id = resolveRouteId(r.id);
    const cur = routeRow(id);
    let countryId = cur?.countryId ?? String(r.countryId ?? "");
    // A route of an old regional card belongs to the country named in its "sub" field.
    if (isRetiredCountry(countryId)) countryId = successorsOf(countryId).find((s) => trLower(countryRow(s)?.name) === trLower(r.sub)) ?? "";
    if (!countryRow(countryId)) continue;
    const fields = {
      countryId,
      name: String(r.name).trim().slice(0, 200),
      sub: id !== r.id ? "" : String(r.sub ?? "").slice(0, 120),
      kind: String(r.kind ?? "").slice(0, 200),
      description: String(r.description ?? "").slice(0, 4000),
      time: String(r.time ?? "").slice(0, 300),
      cost: String(r.cost ?? "").slice(0, 300),
      sources: Array.isArray(r.sources) ? r.sources.slice(0, 20) : [],
      sort: Number.isInteger(r.sort) ? Number(r.sort) : 0,
    };
    if (!cur) {
      db.insert(routes).values({ id, ...fields }).run();
      n.routes++;
    } else if (opts.overwrite) {
      db.update(routes).set({ ...fields, updatedAt: nowSec() }).where(eq(routes.id, id)).run();
      n.routes++;
    } else {
      db.update(routes).set(fillEmpty(cur, fields)).where(eq(routes.id, id)).run();
    }
  }
  return n;
}

// Text fields and sources that are empty in `cur` but set in `src`.
function fillEmpty(cur: typeof routes.$inferSelect, src: Partial<typeof routes.$inferSelect>) {
  const set: Partial<typeof routes.$inferSelect> = {};
  for (const k of ["kind", "description", "time", "cost"] as const) if (!cur[k] && src[k]) set[k] = src[k];
  if (!cur.sources.length && src.sources?.length) set.sources = src.sources;
  return Object.keys(set).length ? set : { updatedAt: cur.updatedAt };
}

/** Moves data from old catalogue ids to current ones. Safe to run more than once. Call inside a transaction. */
export function upgradeLegacyIds(lg: Legacy = legacy()) {
  const n = { movedRoutes: 0, removedCountries: 0, keptCountries: [] as string[] };

  // Renamed routes: carry over research and every user's assessment, then drop the old id.
  for (const [oldId, newId] of Object.entries(lg.routes ?? {})) {
    const old = routeRow(oldId);
    const now = routeRow(newId);
    if (!old || !now) continue;
    db.update(routes).set(fillEmpty(now, old)).where(eq(routes.id, newId)).run();
    for (const a of db.select().from(assessments).where(eq(assessments.routeId, oldId)).all()) {
      db.insert(assessments).values({ ...a, routeId: newId }).onConflictDoNothing().run();
    }
    db.delete(routes).where(eq(routes.id, oldId)).run();
    n.movedRoutes++;
  }

  // Split regional cards: users who followed the region now follow its countries.
  for (const [oldId, next] of Object.entries(lg.countries ?? {})) {
    const old = countryRow(oldId);
    if (!old) continue;
    const successors = next.filter((s) => s !== oldId && countryRow(s));
    const followers = db
      .select({ userId: userCountries.userId })
      .from(userCountries)
      .where(and(eq(userCountries.countryId, oldId), eq(userCountries.tracked, true)))
      .all();
    for (const f of followers) for (const s of successors) ensureTracked(f.userId, s);

    // Routes added to the region later: move them to the country named in "sub".
    for (const r of db.select().from(routes).where(eq(routes.countryId, oldId)).all()) {
      const to = successors.find((s) => trLower(countryRow(s)?.name) === trLower(r.sub));
      if (to) db.update(routes).set({ countryId: to, sub: "" }).where(eq(routes.id, r.id)).run();
    }
    if (next.includes(oldId)) continue; // the card itself stays, e.g. "birlesik-krallik"

    if (hasUserData(oldId)) {
      // Never delete someone's jobs or tasks: keep the card, clearly marked, until they are moved.
      if (!old.name.endsWith("(eski)")) db.update(countries).set({ name: `${old.name} (eski)`, summary: RETIRED_NOTE, updatedAt: nowSec() }).where(eq(countries.id, oldId)).run();
      n.keptCountries.push(oldId);
    } else {
      db.delete(countries).where(eq(countries.id, oldId)).run();
      n.removedCountries++;
    }
  }
  return n;
}

/** Counts what users have stored against a country (tracking alone does not count). */
export function userDataCounts(countryId: string) {
  const one = (q: { n: number } | undefined) => q?.n ?? 0;
  return {
    jobs: one(db.select({ n: count() }).from(jobs).where(eq(jobs.countryId, countryId)).get()),
    tasks: one(db.select({ n: count() }).from(tasks).where(eq(tasks.countryId, countryId)).get()),
    notes: one(
      db
        .select({ n: count() })
        .from(userCountries)
        .where(and(eq(userCountries.countryId, countryId), or(ne(userCountries.note, ""), sql`${userCountries.links} != '[]'`)))
        .get(),
    ),
    assessments: one(
      db
        .select({ n: count() })
        .from(assessments)
        .innerJoin(routes, eq(routes.id, assessments.routeId))
        .where(eq(routes.countryId, countryId))
        .get(),
    ),
    routes: one(db.select({ n: count() }).from(routes).where(eq(routes.countryId, countryId)).get()),
  };
}

function hasUserData(countryId: string) {
  const c = userDataCounts(countryId);
  return c.jobs + c.tasks + c.notes + c.assessments + c.routes > 0;
}

/**
 * Brings the database up to the catalogue file. Runs only when the file's version is newer than the
 * last one synced (so countries an admin deleted do not come back), unless `force` is set.
 * `overwrite` also replaces existing entries with the file's values.
 */
export function syncCatalogue(cat: Catalogue = loadCatalogue(), opts: { overwrite?: boolean; force?: boolean } = {}) {
  const synced = Number(getMeta("catalogue_version") ?? 0);
  if (!opts.force && !opts.overwrite && synced >= cat.version) return null;
  return db.transaction(() => {
    const n = mergeCatalogue(cat, opts);
    // Seed texts that nobody edited are replaced by their new wording.
    for (const [id, prev] of Object.entries(cat.legacy?.previous ?? {})) {
      const cur = countryRow(id);
      const seed = cat.countries?.find((c) => c.id === id);
      if (!cur || !seed) continue;
      const set = {
        ...(prev.name !== undefined && cur.name === prev.name && { name: seed.name }),
        ...(prev.summary !== undefined && cur.summary === prev.summary && { summary: seed.summary ?? "" }),
      };
      if (Object.keys(set).length) db.update(countries).set(set).where(eq(countries.id, id)).run();
    }
    const up = upgradeLegacyIds(cat.legacy);
    setMeta("catalogue_version", String(Math.max(synced, cat.version)));
    return { ...n, ...up, version: cat.version };
  });
}
