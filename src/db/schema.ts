import { sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

// Unix time in seconds, filled in by SQLite.
const createdAt = () => integer("created_at").notNull().default(sql`(unixepoch())`);
const updatedAt = () => integer("updated_at").notNull().default(sql`(unixepoch())`);

export type Link = { t: string; u: string };

// ---------- Accounts ----------

export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  email: text("email").notNull().unique(),
  name: text("name").notNull().default(""),
  passwordHash: text("password_hash").notNull(),
  role: text("role", { enum: ["admin", "user"] }).notNull().default("user"),
  createdAt: createdAt(),
});

export const sessions = sqliteTable(
  "sessions",
  {
    // SHA-256 of the cookie token; the raw token is never stored.
    id: text("id").primaryKey(),
    userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    expiresAt: integer("expires_at").notNull(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const apiTokens = sqliteTable(
  "api_tokens",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    // SHA-256 of the token; only the prefix is kept readable for display.
    tokenHash: text("token_hash").notNull().unique(),
    prefix: text("prefix").notNull(),
    createdAt: createdAt(),
    lastUsedAt: integer("last_used_at"),
  },
  (t) => [index("api_tokens_user_idx").on(t.userId)],
);

// ---------- Shared catalogue (edited by admins; any user can add a missing country) ----------

// Small key/value store, e.g. the catalogue version that was last synced.
export const meta = sqliteTable("meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

// One row per country. Regions such as "Schengen" are tags, never countries.
export const countries = sqliteTable("countries", {
  id: text("id").primaryKey(), // URL-safe slug, e.g. "kanada"
  name: text("name").notNull(),
  region: text("region").notNull().default(""), // e.g. "Avrupa", used to group the picker
  tags: text("tags", { mode: "json" }).$type<string[]>().notNull().default(sql`'[]'`), // e.g. ["AB", "Schengen"]
  sort: integer("sort").notNull().default(99),
  summary: text("summary").notNull().default(""),
  researchedAt: integer("researched_at"), // null = visa routes not researched yet
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }), // null = from the seed catalogue
  updatedAt: updatedAt(),
});

export const routes = sqliteTable(
  "routes",
  {
    id: text("id").primaryKey(), // slug, e.g. "kanada-gts"
    countryId: text("country_id").notNull().references(() => countries.id, { onDelete: "cascade" }),
    sub: text("sub").notNull().default(""), // sub-country inside a region, e.g. "Hollanda"
    name: text("name").notNull(),
    kind: text("kind").notNull().default(""),
    description: text("description").notNull().default(""),
    time: text("time").notNull().default(""),
    cost: text("cost").notNull().default(""),
    sources: text("sources", { mode: "json" }).$type<Link[]>().notNull().default(sql`'[]'`),
    sort: integer("sort").notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [index("routes_country_idx").on(t.countryId)],
);

// ---------- Per-user data ----------

// How well one user fits one visa route.
export const assessments = sqliteTable(
  "assessments",
  {
    userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    routeId: text("route_id").notNull().references(() => routes.id, { onDelete: "cascade" }),
    fit: integer("fit"), // 0-100, null = not assessed
    have: text("have", { mode: "json" }).$type<string[]>().notNull().default(sql`'[]'`),
    missing: text("missing", { mode: "json" }).$type<string[]>().notNull().default(sql`'[]'`),
    verdict: text("verdict").notNull().default(""),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.routeId] })],
);

// The countries a user follows on their panel, with their own notes and links.
export const userCountries = sqliteTable(
  "user_countries",
  {
    userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    countryId: text("country_id").notNull().references(() => countries.id, { onDelete: "cascade" }),
    tracked: integer("tracked", { mode: "boolean" }).notNull().default(true), // shown on the user's panel
    note: text("note").notNull().default(""),
    links: text("links", { mode: "json" }).$type<Link[]>().notNull().default(sql`'[]'`),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.countryId] })],
);

export const JOB_STATUSES = ["Bulundu", "Başvurulacak", "Başvuruldu", "Cevap geldi", "Görüşme", "Teklif", "Red"] as const;
export const JOB_FITS = ["Yüksek", "Orta", "Düşük", "Diğer", ""] as const;

export const jobs = sqliteTable(
  "jobs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    countryId: text("country_id").notNull().references(() => countries.id, { onDelete: "cascade" }),
    externalId: text("external_id"), // e.g. "jobbank:50662505", used to avoid duplicates
    company: text("company").notNull(),
    title: text("title").notNull(),
    city: text("city").notNull().default(""),
    url: text("url").notNull().default(""),
    salary: text("salary").notNull().default(""),
    edu: text("edu").notNull().default(""),
    exp: text("exp").notNull().default(""),
    deadline: text("deadline").notNull().default(""), // YYYY-MM-DD
    fit: text("fit").notNull().default(""),
    noc: text("noc").notNull().default(""),
    status: text("status").notNull().default("Bulundu"),
    statusAt: text("status_at").notNull().default(""),
    appliedAt: text("applied_at").notNull().default(""),
    note: text("note").notNull().default(""),
    source: text("source").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [
    index("jobs_user_country_idx").on(t.userId, t.countryId),
    uniqueIndex("jobs_user_external_idx").on(t.userId, t.externalId),
  ],
);

export const tasks = sqliteTable(
  "tasks",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    countryId: text("country_id").notNull().references(() => countries.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    done: integer("done", { mode: "boolean" }).notNull().default(false),
    sort: integer("sort").notNull().default(0),
    by: text("by").notNull().default("user"), // "user" or "claude"
    createdAt: createdAt(),
  },
  (t) => [index("tasks_user_country_idx").on(t.userId, t.countryId)],
);

export const PROFILE_FIELDS = ["name", "title", "loc", "birth", "exp", "edu", "lang", "tech", "links", "goal", "notes"] as const;
export type ProfileData = Partial<Record<(typeof PROFILE_FIELDS)[number], string>>;

export const profiles = sqliteTable("profiles", {
  userId: integer("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  data: text("data", { mode: "json" }).$type<ProfileData>().notNull().default(sql`'{}'`),
  cvFile: text("cv_file"), // file name inside UPLOAD_DIR
  cvName: text("cv_name"), // original file name
  cvAt: integer("cv_at"),
  updatedAt: updatedAt(),
});
