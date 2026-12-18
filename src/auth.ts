import { and, eq, gt, lt, ne } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { config } from "./config";
import { db, schema } from "./db/client";

export type AuthUser = { id: number; email: string; name: string; role: "admin" | "user" };
export type AppEnv = { Variables: { user: AuthUser; via: "session" | "token" } };

const COOKIE = "sid";
const DAY = 86400;
const nowSec = () => Math.floor(Date.now() / 1000);

// Random URL-safe token.
export function randomToken(bytes = 32): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url");
}

export function sha256(value: string): string {
  return new Bun.CryptoHasher("sha256").update(value).digest("hex");
}

export const hashPassword = (pw: string) => Bun.password.hash(pw, { algorithm: "argon2id" });
export const verifyPassword = (pw: string, hash: string) => Bun.password.verify(pw, hash);

const toAuthUser = (u: typeof schema.users.$inferSelect): AuthUser => ({ id: u.id, email: u.email, name: u.name, role: u.role });

// ---------- Sessions ----------

export function createSession(c: Context, userId: number) {
  const token = randomToken();
  db.insert(schema.sessions).values({ id: sha256(token), userId, expiresAt: nowSec() + config.sessionDays * DAY }).run();
  setCookie(c, COOKIE, token, {
    httpOnly: true,
    sameSite: "Lax",
    secure: config.secureCookies,
    path: "/",
    maxAge: config.sessionDays * DAY,
  });
}

export function destroySession(c: Context) {
  const token = getCookie(c, COOKIE);
  if (token) db.delete(schema.sessions).where(eq(schema.sessions.id, sha256(token))).run();
  deleteCookie(c, COOKIE, { path: "/" });
}

/** Signs the user out everywhere except in this browser, e.g. after a password change. */
export function destroyOtherSessions(c: Context, userId: number) {
  const token = getCookie(c, COOKIE);
  const keep = token ? sha256(token) : "";
  db.delete(schema.sessions)
    .where(and(eq(schema.sessions.userId, userId), ne(schema.sessions.id, keep)))
    .run();
}

function userFromSession(c: Context): AuthUser | null {
  const token = getCookie(c, COOKIE);
  if (!token) return null;
  const id = sha256(token);
  const row = db
    .select({ user: schema.users, expiresAt: schema.sessions.expiresAt })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
    .where(and(eq(schema.sessions.id, id), gt(schema.sessions.expiresAt, nowSec())))
    .get();
  if (!row) return null;
  // Sliding expiry: extend once less than half of the lifetime is left.
  if (row.expiresAt - nowSec() < (config.sessionDays * DAY) / 2) {
    db.update(schema.sessions).set({ expiresAt: nowSec() + config.sessionDays * DAY }).where(eq(schema.sessions.id, id)).run();
    setCookie(c, COOKIE, token, { httpOnly: true, sameSite: "Lax", secure: config.secureCookies, path: "/", maxAge: config.sessionDays * DAY });
  }
  return toAuthUser(row.user);
}

// ---------- API tokens (for scripts, Claude and the MCP endpoint) ----------

export function createApiToken(userId: number, name: string) {
  const token = "fp_" + randomToken(24);
  db.insert(schema.apiTokens).values({ userId, name, tokenHash: sha256(token), prefix: token.slice(0, 7) }).run();
  return token;
}

export function userFromToken(token: string | undefined | null): AuthUser | null {
  if (!token || !token.startsWith("fp_")) return null;
  const hash = sha256(token);
  const row = db
    .select({ user: schema.users, tokenId: schema.apiTokens.id })
    .from(schema.apiTokens)
    .innerJoin(schema.users, eq(schema.users.id, schema.apiTokens.userId))
    .where(eq(schema.apiTokens.tokenHash, hash))
    .get();
  if (!row) return null;
  db.update(schema.apiTokens).set({ lastUsedAt: nowSec() }).where(eq(schema.apiTokens.id, row.tokenId)).run();
  return toAuthUser(row.user);
}

export function bearer(c: Context): string | null {
  const h = c.req.header("authorization");
  return h?.startsWith("Bearer ") ? h.slice(7).trim() : null;
}

// Accepts a session cookie or a bearer API token.
export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = bearer(c);
  const user = token ? userFromToken(token) : userFromSession(c);
  if (!user) return c.json({ error: "Giriş gerekli" }, 401);
  c.set("user", user);
  c.set("via", token ? "token" : "session");
  await next();
};

export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get("user")?.role !== "admin") return c.json({ error: "Bu işlem için yönetici yetkisi gerekli" }, 403);
  await next();
};

export function pruneExpiredSessions() {
  db.delete(schema.sessions).where(lt(schema.sessions.expiresAt, nowSec())).run();
}

// ---------- Client address ----------

/**
 * The caller's IP address. X-Forwarded-For is only trusted with TRUST_PROXY=true, and then the
 * right-most entry is used: that is the one our own proxy added, the others can be forged.
 */
export function clientIp(c: Context): string {
  if (config.trustProxy) {
    const fwd = c.req.header("x-forwarded-for")?.split(",").pop()?.trim();
    return fwd || c.req.header("x-real-ip") || "proxy";
  }
  const server = c.env as { requestIP?: (r: Request) => { address: string } | null } | undefined;
  try {
    return server?.requestIP?.(c.req.raw)?.address ?? "local";
  } catch {
    return "local";
  }
}

// ---------- Tiny in-memory rate limiter for login, sign-up and password changes ----------

const hits = new Map<string, { n: number; reset: number }>();
export function rateLimited(key: string, max = 10, windowMs = 60_000): boolean {
  const now = Date.now();
  // Drop expired entries now and then, so the map cannot grow without bound.
  if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
  const h = hits.get(key);
  if (!h || h.reset < now) {
    hits.set(key, { n: 1, reset: now + windowMs });
    return false;
  }
  h.n++;
  return h.n > max;
}
