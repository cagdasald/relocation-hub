import { count, eq } from "drizzle-orm";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import { clientIp, createSession, destroySession, hashPassword, rateLimited, verifyPassword } from "../auth";
import { config } from "../config";
import { db, schema } from "../db/client";
import { HttpError, parse } from "../services";

export const password = z.string().min(8, "şifre en az 8 karakter olmalı").max(200);

const credentials = z.object({
  email: z.string().trim().toLowerCase().max(200).pipe(z.email("geçerli bir e-posta gir")),
  password,
  name: z.string().trim().max(100).optional(),
});

const userCount = () => db.select({ n: count() }).from(schema.users).get()?.n ?? 0;
export const signupOpen = () => config.allowSignup || userCount() === 0;

export const authRoutes = new Hono()
  .get("/status", (c) => c.json({ signupOpen: signupOpen(), firstUser: userCount() === 0 }))
  .post("/register", async (c) => {
    if (rateLimited("reg:" + clientIp(c), 5)) return c.json({ error: "Çok fazla deneme, biraz bekle" }, 429);
    if (!signupOpen()) return c.json({ error: "Yeni kayıt kapalı" }, 403);
    const v = parse(credentials, await c.req.json().catch(() => ({})));
    const passwordHash = await hashPassword(v.password);
    // Check and insert in one synchronous transaction, after the slow hash: two sign-ups racing on a
    // fresh install must not both become admin, and the second must see that sign-up has closed.
    const user = db.transaction(() => {
      if (!signupOpen()) throw new HttpError(403, "Yeni kayıt kapalı");
      if (db.select().from(schema.users).where(eq(schema.users.email, v.email)).get()) throw new HttpError(409, "Bu e-posta zaten kayıtlı");
      return db
        .insert(schema.users)
        .values({ email: v.email, name: v.name ?? "", passwordHash, role: userCount() === 0 ? "admin" : "user" })
        .returning({ id: schema.users.id, email: schema.users.email, name: schema.users.name, role: schema.users.role })
        .get();
    });
    createSession(c, user.id);
    return c.json({ user }, 201);
  })
  .post("/login", async (c) => {
    if (rateLimited("login:" + clientIp(c), 10)) return c.json({ error: "Çok fazla deneme, biraz bekle" }, 429);
    const body = (await c.req.json().catch(() => ({}))) as { email?: unknown; password?: unknown };
    const email = String(body.email ?? "")
      .trim()
      .toLowerCase();
    const u = db.select().from(schema.users).where(eq(schema.users.email, email)).get();
    // Verify against a dummy hash when the user is missing, so timing does not reveal accounts.
    const ok = await verifyPassword(String(body.password ?? ""), u?.passwordHash ?? DUMMY_HASH);
    if (!u || !ok) return c.json({ error: "E-posta ya da şifre hatalı" }, 401);
    if (getCookie(c, "sid")) destroySession(c); // drop the session this browser had before
    createSession(c, u.id);
    return c.json({ user: { id: u.id, email: u.email, name: u.name, role: u.role } });
  })
  .post("/logout", (c) => {
    destroySession(c);
    return c.json({ ok: true });
  });

const DUMMY_HASH = await hashPassword("dummy-password-for-timing");
