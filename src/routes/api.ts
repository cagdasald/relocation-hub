import { mkdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { and, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { type AppEnv, clientIp, createApiToken, destroyOtherSessions, hashPassword, rateLimited, requireAdmin, requireUser, verifyPassword } from "../auth";
import { config } from "../config";
import { db, schema } from "../db/client";
import * as svc from "../services";
import { password } from "./auth";

const id = (v: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new svc.HttpError(400, "geçersiz id");
  return n;
};
const body = (c: { req: { json: () => Promise<unknown> } }) => c.req.json().catch(() => ({}));

// Accepted CV types, checked against the file's first bytes as well as the declared type.
const CV_TYPES: Record<string, { ext: string; magic: number[] }> = {
  "application/pdf": { ext: "pdf", magic: [0x25, 0x50, 0x44, 0x46] }, // %PDF
  "application/msword": { ext: "doc", magic: [0xd0, 0xcf, 0x11, 0xe0] }, // OLE2
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": { ext: "docx", magic: [0x50, 0x4b, 0x03, 0x04] }, // zip
};

const passwordChange = z.object({ current: z.string().max(200), next: password });

export const apiRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .get("/me", (c) => c.json({ user: c.get("user") }))
  .put("/me/password", async (c) => {
    if (c.get("via") !== "session") return c.json({ error: "Şifre sadece panelden değiştirilir" }, 403);
    if (rateLimited("pw:" + clientIp(c), 5)) return c.json({ error: "Çok fazla deneme, biraz bekle" }, 429);
    const v = svc.parse(passwordChange, await body(c));
    const u = db.select().from(schema.users).where(eq(schema.users.id, c.get("user").id)).get();
    if (!u || !(await verifyPassword(v.current, u.passwordHash))) return c.json({ error: "Mevcut şifre hatalı" }, 400);
    db.update(schema.users)
      .set({ passwordHash: await hashPassword(v.next) })
      .where(eq(schema.users.id, u.id))
      .run();
    destroyOtherSessions(c, u.id);
    return c.json({ ok: true });
  })

  // ----- Overview and countries -----
  .get("/overview", (c) => c.json(svc.overview(c.get("user").id)))
  .get("/countries", (c) => c.json(svc.catalogue(c.get("user").id)))
  .post("/countries", async (c) => {
    const r = svc.createCountry(c.get("user").id, await body(c));
    return c.json(r, r.created ? 201 : 200);
  })
  .get("/countries/:id", (c) => c.json(svc.countryDetail(c.get("user").id, c.req.param("id"))))
  .put("/countries/:id/note", async (c) => {
    svc.setCountryNote(c.get("user").id, c.req.param("id"), await body(c));
    return c.json({ ok: true });
  })
  .put("/countries/:id/track", async (c) => {
    const { tracked } = svc.parse(z.object({ tracked: z.boolean() }), await body(c));
    return c.json(svc.trackCountry(c.get("user").id, c.req.param("id"), tracked));
  })
  .put("/countries/:id", requireAdmin, async (c) => c.json(svc.upsertCountry(c.req.param("id"), await body(c))))
  .delete("/countries/:id", requireAdmin, (c) => {
    svc.deleteCountry(c.req.param("id"));
    return c.json({ ok: true });
  })
  .put("/routes/:id", requireAdmin, async (c) => c.json(svc.upsertRoute(c.req.param("id"), await body(c))))
  .delete("/routes/:id", requireAdmin, (c) => {
    svc.deleteRoute(c.req.param("id"));
    return c.json({ ok: true });
  })
  .put("/assessments/:routeId", async (c) => {
    svc.setAssessment(c.get("user").id, c.req.param("routeId"), await body(c));
    return c.json({ ok: true });
  })

  // ----- Jobs -----
  .get("/jobs", (c) => c.json(svc.listJobs(c.get("user").id, { country: c.req.query("country"), status: c.req.query("status") })))
  .post("/jobs", async (c) => c.json(svc.addJob(c.get("user").id, await body(c)), 201))
  .patch("/jobs/:id", async (c) => c.json(svc.updateJob(c.get("user").id, id(c.req.param("id")), await body(c))))
  .delete("/jobs/:id", (c) => {
    svc.deleteJob(c.get("user").id, id(c.req.param("id")));
    return c.json({ ok: true });
  })

  // ----- Tasks -----
  .post("/tasks", async (c) => c.json(svc.addTask(c.get("user").id, await body(c)), 201))
  .patch("/tasks/:id", async (c) => c.json(svc.updateTask(c.get("user").id, id(c.req.param("id")), await body(c))))
  .delete("/tasks/:id", (c) => {
    svc.deleteTask(c.get("user").id, id(c.req.param("id")));
    return c.json({ ok: true });
  })

  // ----- Profile and CV -----
  .get("/profile", (c) => c.json(svc.getProfile(c.get("user").id)))
  .put("/profile", async (c) => c.json(svc.saveProfile(c.get("user").id, await body(c))))
  .post("/profile/cv", async (c) => {
    const form = await c.req.parseBody();
    const file = form.file;
    if (!(file instanceof File)) return c.json({ error: "Dosya gerekli" }, 400);
    if (file.size > config.maxUploadBytes) return c.json({ error: "Dosya çok büyük" }, 413);
    const type = CV_TYPES[file.type];
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    if (!type || !type.magic.every((b, i) => head[i] === b)) return c.json({ error: "Sadece PDF, DOC ya da DOCX" }, 415);
    const userId = c.get("user").id;
    mkdirSync(config.uploadDir, { recursive: true });
    const name = `cv-${userId}-${Date.now()}.${type.ext}`;
    await Bun.write(join(config.uploadDir, name), file);
    const previous = svc.setCv(userId, name, file.name.slice(0, 200));
    if (previous && previous !== name) rmSync(join(config.uploadDir, basename(previous)), { force: true });
    return c.json(svc.getProfile(userId));
  })
  .get("/profile/cv", async (c) => {
    const cv = svc.cvFile(c.get("user").id);
    const f = cv && Bun.file(join(config.uploadDir, basename(cv.file)));
    if (!cv || !f || !(await f.exists())) return c.json({ error: "CV yok" }, 404);
    return new Response(f, {
      headers: {
        "content-type": f.type,
        "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(cv.name)}`,
        "cache-control": "private, no-store",
      },
    });
  })

  // ----- API tokens -----
  .get("/tokens", (c) =>
    c.json(
      db
        .select({ id: schema.apiTokens.id, name: schema.apiTokens.name, prefix: schema.apiTokens.prefix, createdAt: schema.apiTokens.createdAt, lastUsedAt: schema.apiTokens.lastUsedAt })
        .from(schema.apiTokens)
        .where(eq(schema.apiTokens.userId, c.get("user").id))
        .orderBy(desc(schema.apiTokens.id))
        .all(),
    ),
  )
  .post("/tokens", async (c) => {
    // Tokens can only be created from a browser session, not with another token.
    if (c.get("via") !== "session") return c.json({ error: "Anahtar sadece panelden oluşturulur" }, 403);
    const { name } = svc.parse(z.object({ name: z.string().trim().min(1).max(60) }), await body(c));
    return c.json({ token: createApiToken(c.get("user").id, name) }, 201);
  })
  .delete("/tokens/:id", (c) => {
    db.delete(schema.apiTokens)
      .where(and(eq(schema.apiTokens.id, id(c.req.param("id"))), eq(schema.apiTokens.userId, c.get("user").id)))
      .run();
    return c.json({ ok: true });
  })

  // ----- Backup -----
  .get("/export", (c) => {
    c.header("content-disposition", `attachment; filename="relocation-hub-${svc.today()}.json"`);
    return c.json(svc.exportAll(c.get("user").id));
  })
  .post("/import", async (c) => {
    const u = c.get("user");
    return c.json(svc.importData(u.id, (await body(c)) as Parameters<typeof svc.importData>[1], u.role === "admin"));
  });
