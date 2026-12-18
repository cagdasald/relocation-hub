// Data access shared by the REST API and the MCP endpoint.
import { and, asc, count, eq, max, sql } from "drizzle-orm";
import { z } from "zod";
import { ensureTracked, isRetiredCountry, mergeCatalogue, RETIRED_NOTE, resolveRouteId, successorsOf, userDataCounts } from "./catalogue";
import { db, schema } from "./db/client";
import { JOB_FITS, JOB_STATUSES, PROFILE_FIELDS } from "./db/schema";

const { countries, routes, assessments, userCountries, jobs, tasks, profiles } = schema;

export class HttpError extends Error {
  constructor(
    public status: 400 | 403 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

export const today = () => new Date().toLocaleDateString("sv-SE"); // YYYY-MM-DD in server time zone
const nowSec = () => Math.floor(Date.now() / 1000);

// ---------- Input schemas ----------

const slug = z.string().regex(/^[a-z0-9-]{1,64}$/, "küçük harf, rakam ve tire");
const shortText = (max = 300) => z.string().trim().max(max);
const url = z
  .string()
  .trim()
  .max(2000)
  .refine((v) => v === "" || /^https?:\/\//.test(v), "http(s) ile başlamalı");
const date = z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/, "YYYY-MM-DD");
const link = z.object({ t: shortText(200), u: url });
const list = z.array(shortText(500)).max(50);
const tags = z.array(shortText(40).min(1)).max(10);

// Admin edit of a catalogue country. `name` is only needed when the country is new.
export const countryInput = z.object({
  name: shortText(120).min(1).optional(),
  region: shortText(60).optional(),
  tags: tags.optional(),
  sort: z.number().int().min(0).max(999).optional(),
  summary: shortText(2000).optional(),
  researched: z.boolean().optional(), // true stamps researchedAt = now
});

// Any user can add a country that is missing from the catalogue.
export const newCountryInput = z.object({ name: shortText(120).min(1), region: shortText(60).optional(), id: slug.optional() });

export const countryNoteInput = z.object({ note: shortText(4000).optional(), links: z.array(link).max(20).optional() });

export const routeInput = z.object({
  countryId: slug,
  name: shortText(200).min(1),
  sub: shortText(120).optional(),
  kind: shortText(200).optional(),
  description: shortText(4000).optional(),
  time: shortText(300).optional(),
  cost: shortText(300).optional(),
  sources: z.array(link).max(20).optional(),
  sort: z.number().int().min(0).max(999).optional(),
});

export const assessmentInput = z.object({
  fit: z.number().int().min(0).max(100).nullable().optional(),
  have: list.optional(),
  missing: list.optional(),
  verdict: shortText(1000).optional(),
});

const jobFields = {
  company: shortText(200).min(1),
  title: shortText(200).min(1),
  city: shortText(200).optional(),
  url: url.optional(),
  salary: shortText(100).optional(),
  edu: shortText(200).optional(),
  exp: shortText(100).optional(),
  deadline: date.optional(),
  fit: z.enum(JOB_FITS).optional(),
  noc: shortText(20).optional(),
  status: z.enum(JOB_STATUSES).optional(),
  appliedAt: date.optional(),
  note: shortText(2000).optional(),
  source: shortText(200).optional(),
  externalId: shortText(200).optional(),
};
export const jobInput = z.object({ countryId: slug, ...jobFields });
export const jobPatch = z.object(jobFields).partial().extend({ countryId: slug.optional() });

export const taskInput = z.object({ countryId: slug, text: shortText(500).min(1), by: z.enum(["user", "claude"]).optional() });
export const taskPatch = z.object({ text: shortText(500).min(1).optional(), done: z.boolean().optional(), sort: z.number().int().optional(), countryId: slug.optional() });

export const profileInput = z.object(Object.fromEntries(PROFILE_FIELDS.map((f) => [f, shortText(8000).optional()])));

export function parse<T extends z.ZodType>(schemaDef: T, input: unknown): z.infer<T> {
  const r = schemaDef.safeParse(input);
  if (!r.success) {
    const first = r.error.issues[0];
    throw new HttpError(400, `${first?.path.join(".") || "girdi"}: ${first?.message ?? "geçersiz"}`);
  }
  return r.data;
}

function mustCountry(id: string) {
  const c = db.select({ id: countries.id }).from(countries).where(eq(countries.id, id)).get();
  if (!c) throw new HttpError(404, `Ülke bulunamadı: ${id}`);
}

const TR_ASCII: Record<string, string> = { ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u" };

/** "Güney Kore" -> "guney-kore". */
export function slugify(name: string) {
  return name
    .toLocaleLowerCase("tr")
    .replace(/[çğıöşü]/g, (ch) => TR_ASCII[ch] ?? ch)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
}

// ---------- Read models ----------

const DONE = ["Başvuruldu", "Cevap geldi", "Görüşme", "Teklif", "Red"];
const LIVE = ["Cevap geldi", "Görüşme", "Teklif"];

/** The countries on the user's panel, with their best fit and job counts, plus headline stats. */
export function overview(userId: number) {
  const cs = db
    .select({ country: countries, note: userCountries.note })
    .from(userCountries)
    .innerJoin(countries, eq(countries.id, userCountries.countryId))
    .where(and(eq(userCountries.userId, userId), eq(userCountries.tracked, true)))
    .orderBy(asc(countries.sort), asc(countries.name))
    .all();
  const best = db
    .select({ countryId: routes.countryId, routeName: routes.name, fit: assessments.fit })
    .from(assessments)
    .innerJoin(routes, eq(routes.id, assessments.routeId))
    .where(and(eq(assessments.userId, userId), sql`${assessments.fit} is not null`))
    .all();
  const js = db.select({ countryId: jobs.countryId, status: jobs.status, deadline: jobs.deadline, company: jobs.company }).from(jobs).where(eq(jobs.userId, userId)).all();

  const t = today();
  const next = js.filter((j) => !DONE.includes(j.status) && j.deadline && j.deadline >= t).sort((a, b) => a.deadline.localeCompare(b.deadline))[0];

  return {
    stats: {
      jobs: js.length,
      applied: js.filter((j) => DONE.includes(j.status)).length,
      active: js.filter((j) => LIVE.includes(j.status)).length,
      next: next ? { deadline: next.deadline, company: next.company } : null,
    },
    countries: cs.map(({ country: c, note }) => {
      const b = best.filter((x) => x.countryId === c.id).sort((a, b2) => (b2.fit ?? 0) - (a.fit ?? 0))[0];
      const cj = js.filter((j) => j.countryId === c.id);
      return {
        ...c,
        note,
        bestFit: b?.fit ?? null,
        bestRoute: b?.routeName ?? null,
        jobCount: cj.length,
        appliedCount: cj.filter((j) => DONE.includes(j.status)).length,
      };
    }),
  };
}

/** The whole shared catalogue, with whether the user follows each country. */
export function catalogue(userId: number) {
  const followed = new Set(
    db
      .select({ id: userCountries.countryId })
      .from(userCountries)
      .where(and(eq(userCountries.userId, userId), eq(userCountries.tracked, true)))
      .all()
      .map((r) => r.id),
  );
  const routeCounts = new Map(
    db
      .select({ id: routes.countryId, n: count() })
      .from(routes)
      .groupBy(routes.countryId)
      .all()
      .map((r) => [r.id, r.n]),
  );
  return db
    .select({ id: countries.id, name: countries.name, region: countries.region, tags: countries.tags, sort: countries.sort, researchedAt: countries.researchedAt, createdBy: countries.createdBy })
    .from(countries)
    .orderBy(asc(countries.region), asc(countries.name))
    .all()
    .map((c) => ({ ...c, tracked: followed.has(c.id), routeCount: routeCounts.get(c.id) ?? 0 }));
}

export function countryDetail(userId: number, countryId: string) {
  const country = db.select().from(countries).where(eq(countries.id, countryId)).get();
  if (!country) throw new HttpError(404, `Ülke bulunamadı: ${countryId}`);
  const uc = db
    .select()
    .from(userCountries)
    .where(and(eq(userCountries.userId, userId), eq(userCountries.countryId, countryId)))
    .get();
  const rs = db
    .select({ route: routes, a: assessments })
    .from(routes)
    .leftJoin(assessments, and(eq(assessments.routeId, routes.id), eq(assessments.userId, userId)))
    .where(eq(routes.countryId, countryId))
    .orderBy(asc(routes.sort))
    .all()
    .map(({ route, a }) => ({ ...route, fit: a?.fit ?? null, have: a?.have ?? [], missing: a?.missing ?? [], verdict: a?.verdict ?? "", assessedAt: a?.updatedAt ?? null }));
  return {
    country: { ...country, tracked: uc?.tracked ?? false, note: uc?.note ?? "", links: uc?.links ?? [] },
    routes: rs,
    tasks: db
      .select()
      .from(tasks)
      .where(and(eq(tasks.userId, userId), eq(tasks.countryId, countryId)))
      .orderBy(asc(tasks.done), asc(tasks.sort), asc(tasks.id))
      .all(),
    jobs: listJobs(userId, { country: countryId }),
  };
}

// ---------- Countries ----------

/** Admin: create or edit a catalogue country. */
export function upsertCountry(id: string, input: unknown) {
  parse(slug, id);
  const v = parse(countryInput, input);
  const exists = db.select({ id: countries.id }).from(countries).where(eq(countries.id, id)).get();
  if (!exists && !v.name) throw new HttpError(400, "name: yeni ülke için ad gerekli");
  const values = {
    ...(v.name && { name: v.name }),
    ...(v.region !== undefined && { region: v.region }),
    ...(v.tags && { tags: v.tags }),
    ...(v.sort !== undefined && { sort: v.sort }),
    ...(v.summary !== undefined && { summary: v.summary }),
    ...(v.researched !== undefined && { researchedAt: v.researched ? nowSec() : null }),
    updatedAt: nowSec(),
  };
  db.insert(countries)
    .values({ id, name: v.name ?? id, ...values })
    .onConflictDoUpdate({ target: countries.id, set: values })
    .run();
  return db.select().from(countries).where(eq(countries.id, id)).get();
}

/**
 * Any user: add a country to their panel by name. If it is already in the catalogue (same id or
 * same name), that one is followed instead of creating a duplicate.
 */
export function createCountry(userId: number, input: unknown) {
  const v = parse(newCountryInput, input);
  const id = v.id ?? slugify(v.name);
  if (!id) throw new HttpError(400, "name: ülke adından bir kimlik üretilemedi");
  const same =
    db.select().from(countries).where(eq(countries.id, id)).get() ??
    db
      .select()
      .from(countries)
      .all()
      .find((c) => c.name.toLocaleLowerCase("tr") === v.name.toLocaleLowerCase("tr"));
  if (same) {
    ensureTracked(userId, same.id);
    return { country: same, created: false };
  }
  if (isRetiredCountry(id)) throw new HttpError(409, `"${id}" eski bir bölge kartıydı; ülkeleri tek tek ekle: ${successorsOf(id).join(", ")}`);
  const country = db
    .insert(countries)
    .values({ id, name: v.name, region: v.region ?? "", createdBy: userId })
    .returning()
    .get();
  ensureTracked(userId, id);
  return { country, created: true };
}

/** Shows or hides a country on the user's panel. Their jobs, tasks and notes stay either way. */
export function trackCountry(userId: number, countryId: string, tracked: boolean) {
  mustCountry(countryId);
  db.insert(userCountries)
    .values({ userId, countryId, tracked })
    .onConflictDoUpdate({ target: [userCountries.userId, userCountries.countryId], set: { tracked } })
    .run();
  return { ok: true, tracked };
}

/** Admin: delete a catalogue country, only while nobody has stored anything against it. */
export function deleteCountry(id: string) {
  mustCountry(id);
  const n = userDataCounts(id);
  const used = n.jobs + n.tasks + n.notes + n.assessments;
  if (used) throw new HttpError(409, `Bu ülkede kullanıcı verisi var (${n.jobs} ilan, ${n.tasks} görev, ${n.notes} not, ${n.assessments} uyum puanı). Önce taşı ya da sil.`);
  db.delete(countries).where(eq(countries.id, id)).run();
}

// ---------- Routes (admin) ----------

export function upsertRoute(id: string, input: unknown) {
  parse(slug, id);
  const v = parse(routeInput, input);
  mustCountry(v.countryId);
  const values = { ...v, updatedAt: nowSec() };
  db.insert(routes)
    .values({ id, ...values })
    .onConflictDoUpdate({ target: routes.id, set: values })
    .run();
  return db.select().from(routes).where(eq(routes.id, id)).get();
}

export function deleteRoute(id: string) {
  const r = db.delete(routes).where(eq(routes.id, id)).returning({ id: routes.id }).get();
  if (!r) throw new HttpError(404, `Vize yolu bulunamadı: ${id}`);
}

// ---------- Per-user writes (writing to a country also puts it on the user's panel) ----------

export function setCountryNote(userId: number, countryId: string, input: unknown) {
  mustCountry(countryId);
  const v = parse(countryNoteInput, input);
  const values = { ...(v.note !== undefined && { note: v.note }), ...(v.links && { links: v.links }), tracked: true, updatedAt: nowSec() };
  db.insert(userCountries)
    .values({ userId, countryId, ...values })
    .onConflictDoUpdate({ target: [userCountries.userId, userCountries.countryId], set: values })
    .run();
}

export function setAssessment(userId: number, routeId: string, input: unknown) {
  const r = db.select({ id: routes.id, countryId: routes.countryId }).from(routes).where(eq(routes.id, routeId)).get();
  if (!r) throw new HttpError(404, `Vize yolu bulunamadı: ${routeId}`);
  const v = parse(assessmentInput, input);
  const values = { ...v, updatedAt: nowSec() };
  db.insert(assessments)
    .values({ userId, routeId, ...values })
    .onConflictDoUpdate({ target: [assessments.userId, assessments.routeId], set: values })
    .run();
  ensureTracked(userId, r.countryId);
}

export function listJobs(userId: number, f: { country?: string; status?: string } = {}) {
  const where = [eq(jobs.userId, userId)];
  if (f.country) where.push(eq(jobs.countryId, f.country));
  if (f.status) where.push(eq(jobs.status, f.status));
  // Jobs without a deadline go last.
  return db
    .select()
    .from(jobs)
    .where(and(...where))
    .orderBy(sql`${jobs.deadline} = ''`, asc(jobs.deadline), asc(jobs.id))
    .all();
}

function statusStamps(status: string | undefined, current?: { status: string; appliedAt: string }) {
  if (!status || status === current?.status) return {};
  const s: { statusAt: string; appliedAt?: string } = { statusAt: today() };
  if (status === "Başvuruldu" && !current?.appliedAt) s.appliedAt = today();
  return s;
}

// Adds a job, or updates it when the same externalId already exists for this user.
export function addJob(userId: number, input: unknown) {
  const v = parse(jobInput, input);
  mustCountry(v.countryId);
  const { externalId, ...rest } = v;
  if (externalId) {
    const existing = db
      .select()
      .from(jobs)
      .where(and(eq(jobs.userId, userId), eq(jobs.externalId, externalId)))
      .get();
    if (existing) {
      // Keep the user's status unless a new one was given.
      db.update(jobs)
        .set({ ...rest, ...statusStamps(v.status, existing) })
        .where(eq(jobs.id, existing.id))
        .run();
      ensureTracked(userId, v.countryId);
      return { ...db.select().from(jobs).where(eq(jobs.id, existing.id)).get()!, updated: true };
    }
  }
  const row = db
    .insert(jobs)
    .values({ userId, externalId: externalId || null, ...rest, ...statusStamps(v.status) })
    .returning()
    .get();
  ensureTracked(userId, v.countryId);
  return { ...row, updated: false };
}

export function updateJob(userId: number, id: number, input: unknown) {
  const current = db
    .select()
    .from(jobs)
    .where(and(eq(jobs.id, id), eq(jobs.userId, userId)))
    .get();
  if (!current) throw new HttpError(404, "İlan bulunamadı");
  const v = parse(jobPatch, input);
  if (v.countryId) mustCountry(v.countryId);
  const { externalId, ...rest } = v;
  const set = { ...rest, ...(externalId !== undefined && { externalId: externalId || null }), ...statusStamps(v.status, current) };
  if (externalId) {
    const clash = db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.userId, userId), eq(jobs.externalId, externalId)))
      .get();
    if (clash && clash.id !== id) throw new HttpError(409, `Bu externalId başka bir ilanda kullanılıyor (#${clash.id})`);
  }
  if (Object.keys(set).length) db.update(jobs).set(set).where(eq(jobs.id, id)).run();
  if (v.countryId && v.countryId !== current.countryId) ensureTracked(userId, v.countryId);
  return db.select().from(jobs).where(eq(jobs.id, id)).get();
}

export function deleteJob(userId: number, id: number) {
  const r = db
    .delete(jobs)
    .where(and(eq(jobs.id, id), eq(jobs.userId, userId)))
    .returning({ id: jobs.id })
    .get();
  if (!r) throw new HttpError(404, "İlan bulunamadı");
}

export function addTask(userId: number, input: unknown) {
  const v = parse(taskInput, input);
  mustCountry(v.countryId);
  // New tasks go to the bottom of the country's list.
  const last =
    db
      .select({ n: max(tasks.sort) })
      .from(tasks)
      .where(and(eq(tasks.userId, userId), eq(tasks.countryId, v.countryId)))
      .get()?.n ?? 0;
  const row = db
    .insert(tasks)
    .values({ userId, countryId: v.countryId, text: v.text, by: v.by ?? "user", sort: last + 1 })
    .returning()
    .get();
  ensureTracked(userId, v.countryId);
  return row;
}

export function updateTask(userId: number, id: number, input: unknown) {
  const v = parse(taskPatch, input);
  const where = and(eq(tasks.id, id), eq(tasks.userId, userId));
  if (v.countryId) mustCountry(v.countryId);
  const r = Object.keys(v).length ? db.update(tasks).set(v).where(where).returning().get() : db.select().from(tasks).where(where).get();
  if (!r) throw new HttpError(404, "Görev bulunamadı");
  if (v.countryId) ensureTracked(userId, v.countryId);
  return r;
}

export function deleteTask(userId: number, id: number) {
  const r = db
    .delete(tasks)
    .where(and(eq(tasks.id, id), eq(tasks.userId, userId)))
    .returning({ id: tasks.id })
    .get();
  if (!r) throw new HttpError(404, "Görev bulunamadı");
}

export function getProfile(userId: number) {
  const p = db.select().from(profiles).where(eq(profiles.userId, userId)).get();
  return { data: p?.data ?? {}, cv: p?.cvFile ? { name: p.cvName, at: p.cvAt } : null, updatedAt: p?.updatedAt ?? null };
}

// Merges the given fields into the profile.
export function saveProfile(userId: number, input: unknown) {
  const v = parse(profileInput, input);
  const data = { ...getProfile(userId).data, ...v };
  db.insert(profiles)
    .values({ userId, data, updatedAt: nowSec() })
    .onConflictDoUpdate({ target: profiles.userId, set: { data, updatedAt: nowSec() } })
    .run();
  return getProfile(userId);
}

/** Records a new CV and returns the previous file name, so the caller can delete it. */
export function setCv(userId: number, file: string, name: string) {
  const previous = cvFile(userId)?.file ?? null;
  const values = { cvFile: file, cvName: name, cvAt: nowSec() };
  db.insert(profiles)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: profiles.userId, set: values })
    .run();
  return previous;
}

export function cvFile(userId: number) {
  const p = db.select({ file: profiles.cvFile, name: profiles.cvName }).from(profiles).where(eq(profiles.userId, userId)).get();
  return p?.file ? { file: p.file, name: p.name ?? "cv" } : null;
}

// ---------- Export / import ----------

export function exportAll(userId: number) {
  return {
    version: 2,
    exportedAt: new Date().toISOString(),
    countries: db.select().from(countries).all(),
    routes: db.select().from(routes).all(),
    assessments: db.select().from(assessments).where(eq(assessments.userId, userId)).all(),
    countryNotes: db.select().from(userCountries).where(eq(userCountries.userId, userId)).all(),
    jobs: listJobs(userId),
    tasks: db.select().from(tasks).where(eq(tasks.userId, userId)).all(),
    profile: getProfile(userId).data,
  };
}

type Row = Record<string, unknown>;
type ImportData = { countries?: Row[]; routes?: Row[]; assessments?: Row[]; countryNotes?: Row[]; jobs?: Row[]; tasks?: Row[]; profile?: Row };

const JOB_KEYS = ["countryId", "company", "title", "city", "url", "salary", "edu", "exp", "deadline", "fit", "noc", "status", "appliedAt", "note", "source", "externalId"];

/**
 * Imports a backup (or the personal part of a seed file). Safe to run twice: jobs and tasks that
 * are already there are not added again. Old ids (e.g. the "schengen" card) are mapped to the
 * current catalogue. Only admins write to the shared catalogue, and only to add what is missing.
 */
export function importData(userId: number, data: ImportData, isAdmin: boolean) {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new HttpError(400, "Yedek dosyası tanınmadı");
  const n = { countries: 0, routes: 0, assessments: 0, notes: 0, jobs: 0, tasks: 0, existing: 0, skipped: 0 };
  const names = new Map((data.countries ?? []).map((c) => [String(c?.id), String(c?.name ?? c?.id)]));
  const exists = (id: string) => !!db.select({ id: countries.id }).from(countries).where(eq(countries.id, id)).get();

  // A country the panel does not know (or an old regional card) is recreated, so no data is lost.
  const countryFor = (raw: unknown) => {
    const id = String(raw ?? "");
    if (exists(id)) return id;
    if (!/^[a-z0-9-]{1,64}$/.test(id)) return null;
    db.insert(countries)
      .values({ id, name: (names.get(id) ?? id).slice(0, 120), summary: isRetiredCountry(id) ? RETIRED_NOTE : "", createdBy: userId })
      .run();
    n.countries++;
    return id;
  };

  db.transaction(() => {
    if (isAdmin) Object.assign(n, mergeCatalogue({ countries: data.countries, routes: data.routes }));

    for (const a of data.assessments ?? []) {
      const routeId = resolveRouteId(String(a.routeId ?? ""));
      if (!db.select({ id: routes.id }).from(routes).where(eq(routes.id, routeId)).get()) {
        n.skipped++;
        continue;
      }
      setAssessment(userId, routeId, pick(a, ["fit", "have", "missing", "verdict"]));
      n.assessments++;
    }

    for (const c of data.countryNotes ?? []) {
      const raw = String(c.countryId ?? "");
      const hasContent = !!c.note || (Array.isArray(c.links) && c.links.length > 0);
      if (!exists(raw) && !hasContent) {
        // Only "followed" with nothing written: follow the countries that replaced it.
        if (c.tracked !== false) for (const s of successorsOf(raw)) if (exists(s)) ensureTracked(userId, s);
        continue;
      }
      const id = countryFor(raw);
      if (!id) {
        n.skipped++;
        continue;
      }
      setCountryNote(userId, id, pick(c, ["note", "links"]));
      if (c.tracked === false) trackCountry(userId, id, false);
      n.notes++;
    }

    const mine = () => db.select().from(jobs).where(eq(jobs.userId, userId)).all();
    let have = mine();
    for (const j of data.jobs ?? []) {
      const id = countryFor(j.countryId);
      if (!id) {
        n.skipped++;
        continue;
      }
      const v: Row = { ...pick(j, JOB_KEYS), countryId: id };
      const dup = !v.externalId && have.some((h) => h.countryId === id && h.company === String(v.company ?? "").trim() && h.title === String(v.title ?? "").trim() && h.url === String(v.url ?? "").trim());
      if (dup) {
        n.existing++;
        continue;
      }
      const r = addJob(userId, v);
      if (r.updated) n.existing++;
      else n.jobs++;
      have = mine();
    }

    for (const t of data.tasks ?? []) {
      const id = countryFor(t.countryId);
      if (!id) {
        n.skipped++;
        continue;
      }
      const text = String(t.text ?? "").trim();
      const dup = db
        .select({ id: tasks.id })
        .from(tasks)
        .where(and(eq(tasks.userId, userId), eq(tasks.countryId, id), eq(tasks.text, text)))
        .get();
      if (dup) {
        n.existing++;
        continue;
      }
      const row = addTask(userId, { ...pick(t, ["text", "by"]), countryId: id });
      if (t.done) updateTask(userId, row.id, { done: true });
      n.tasks++;
    }

    if (data.profile) saveProfile(userId, pick(data.profile, [...PROFILE_FIELDS]));
  });
  return n;
}

function pick(o: Row, keys: string[]) {
  const r: Row = {};
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) r[k] = o[k];
  return r;
}
