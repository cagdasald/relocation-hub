// End-to-end tests against an in-memory database.
process.env.DATABASE_PATH = ":memory:";
process.env.UPLOAD_DIR = "/tmp/relocation-hub-test-uploads";

import { beforeAll, describe, expect, test } from "bun:test";

const { app } = await import("../src/app");
const { db, schema } = await import("../src/db/client");
const { createApiToken } = await import("../src/auth");
const { syncCatalogue, loadCatalogue } = await import("../src/catalogue");

let cookie = "";
const req = (path: string, init: RequestInit & { json?: unknown } = {}) => {
  const headers = new Headers(init.headers);
  if (cookie && !headers.has("authorization")) headers.set("cookie", cookie);
  if (init.json !== undefined) headers.set("content-type", "application/json");
  return app.request(path, { ...init, headers, body: init.json !== undefined ? JSON.stringify(init.json) : init.body });
};

beforeAll(async () => {
  const r = await req("/api/auth/register", { method: "POST", json: { email: "a@example.com", password: "supersecret1", name: "A" } });
  expect(r.status).toBe(201);
  cookie = (r.headers.get("set-cookie") ?? "").split(";")[0]!;
});

describe("auth", () => {
  test("first user is admin, signup then closes", async () => {
    const me = await (await req("/api/me")).json();
    expect(me.user.role).toBe("admin");
    const s = await (await req("/api/auth/status")).json();
    expect(s.signupOpen).toBe(false);
    const r = await app.request("/api/auth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "b@example.com", password: "supersecret1" }) });
    expect(r.status).toBe(403);
  });

  test("wrong password is rejected, anonymous access is 401", async () => {
    const r = await app.request("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "a@example.com", password: "nope-nope" }) });
    expect(r.status).toBe(401);
    expect((await app.request("/api/overview")).status).toBe(401);
  });
});

describe("panel data", () => {
  test("country, route, assessment, job, task round trip", async () => {
    expect((await req("/api/countries/kanada", { method: "PUT", json: { name: "Kanada", sort: 3, researched: true } })).status).toBe(200);
    expect((await req("/api/routes/kanada-gts", { method: "PUT", json: { countryId: "kanada", name: "GTS", sources: [{ t: "x", u: "https://example.com" }] } })).status).toBe(200);
    expect((await req("/api/assessments/kanada-gts", { method: "PUT", json: { fit: 45, have: ["deneyim"], missing: ["teklif"] } })).status).toBe(200);

    const job = await (await req("/api/jobs", { method: "POST", json: { countryId: "kanada", company: "Acme", title: "Dev", deadline: "2099-01-01", fit: "Yüksek", externalId: "jobbank:1" } })).json();
    expect(job.updated).toBe(false);
    const again = await (await req("/api/jobs", { method: "POST", json: { countryId: "kanada", company: "Acme Inc", title: "Dev", externalId: "jobbank:1" } })).json();
    expect(again.updated).toBe(true);
    expect(again.id).toBe(job.id);

    const patched = await (await req(`/api/jobs/${job.id}`, { method: "PATCH", json: { status: "Başvuruldu" } })).json();
    expect(patched.appliedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const task = await (await req("/api/tasks", { method: "POST", json: { countryId: "kanada", text: "IELTS" } })).json();
    expect((await req(`/api/tasks/${task.id}`, { method: "PATCH", json: { done: true } })).status).toBe(200);

    const ov = await (await req("/api/overview")).json();
    const ca = ov.countries.find((c: { id: string }) => c.id === "kanada");
    expect(ca.bestFit).toBe(45);
    expect(ov.stats.applied).toBe(1);

    const detail = await (await req("/api/countries/kanada")).json();
    expect(detail.routes[0].missing).toEqual(["teklif"]);
    expect(detail.tasks[0].done).toBe(true);
  });

  test("validation errors are 400 with a message", async () => {
    const r = await req("/api/jobs", { method: "POST", json: { countryId: "kanada", company: "", title: "x" } });
    expect(r.status).toBe(400);
    expect((await r.json()).error).toContain("company");
  });

  test("profile merge and export", async () => {
    await req("/api/profile", { method: "PUT", json: { name: "Ç", title: "Frontend" } });
    const p = await (await req("/api/profile", { method: "PUT", json: { loc: "İstanbul" } })).json();
    expect(p.data).toMatchObject({ name: "Ç", title: "Frontend", loc: "İstanbul" });
    const ex = await (await req("/api/export")).json();
    expect(ex.jobs.length).toBe(1);
  });

  test("CV upload accepts PDF only", async () => {
    const fd = new FormData();
    fd.append("file", new File(["%PDF-1.4"], "cv.pdf", { type: "application/pdf" }));
    const r = await req("/api/profile/cv", { method: "POST", body: fd, headers: { origin: "http://localhost" } });
    expect(r.status).toBe(200);
    const bad = new FormData();
    bad.append("file", new File(["x"], "cv.exe", { type: "application/octet-stream" }));
    expect((await req("/api/profile/cv", { method: "POST", body: bad, headers: { origin: "http://localhost" } })).status).toBe(415);
    // A declared PDF whose bytes are not a PDF is refused too.
    const fake = new FormData();
    fake.append("file", new File(["<html>"], "cv.pdf", { type: "application/pdf" }));
    expect((await req("/api/profile/cv", { method: "POST", body: fake, headers: { origin: "http://localhost" } })).status).toBe(415);
  });

  test("tasks keep the order they were added in; an empty patch is not an error", async () => {
    for (const text of ["bir", "iki", "üç"]) await req("/api/tasks", { method: "POST", json: { countryId: "kanada", text } });
    const d = await (await req("/api/countries/kanada")).json();
    const open = d.tasks.filter((t: { done: boolean }) => !t.done).map((t: { text: string }) => t.text);
    expect(open.slice(-3)).toEqual(["bir", "iki", "üç"]);
    const r = await req(`/api/tasks/${d.tasks[0].id}`, { method: "PATCH", json: {} });
    expect(r.status).toBe(200);
  });

  test("importing the same backup twice adds nothing the second time", async () => {
    const backup = await (await req("/api/export")).json();
    const before = backup.jobs.length;
    const n = await (await req("/api/import", { method: "POST", json: backup })).json();
    expect(n.jobs).toBe(0);
    expect(n.tasks).toBe(0);
    expect(n.existing).toBeGreaterThan(0);
    expect((await (await req("/api/export")).json()).jobs.length).toBe(before);
  });
});

describe("countries on the panel", () => {
  test("any user can add a missing country; adding it again follows the existing one", async () => {
    const r = await req("/api/countries", { method: "POST", json: { name: "Güney Kore", region: "Asya" } });
    expect(r.status).toBe(201);
    const made = await r.json();
    expect(made.country.id).toBe("guney-kore");
    const again = await req("/api/countries", { method: "POST", json: { name: "güney kore" } });
    expect(again.status).toBe(200);
    expect((await again.json()).created).toBe(false);
    const ov = await (await req("/api/overview")).json();
    expect(ov.countries.map((c: { id: string }) => c.id)).toContain("guney-kore");
  });

  test("a regional card cannot be added as a country", async () => {
    const r = await req("/api/countries", { method: "POST", json: { name: "Schengen" } });
    expect(r.status).toBe(409);
  });

  test("hiding a country keeps its jobs", async () => {
    await req("/api/jobs", { method: "POST", json: { countryId: "guney-kore", company: "Kakao", title: "Dev" } });
    expect((await req("/api/countries/guney-kore/track", { method: "PUT", json: { tracked: false } })).status).toBe(200);
    const ov = await (await req("/api/overview")).json();
    expect(ov.countries.map((c: { id: string }) => c.id)).not.toContain("guney-kore");
    const jobs = await (await req("/api/jobs?country=guney-kore")).json();
    expect(jobs.length).toBe(1);
    const cat = await (await req("/api/countries")).json();
    expect(cat.find((c: { id: string }) => c.id === "guney-kore").tracked).toBe(false);
  });

  test("admin cannot delete a country that holds user data, but can delete an empty one", async () => {
    const sameSite = { origin: "http://localhost" };
    // Without an Origin header a cookie request is refused as possible CSRF, with a JSON error.
    const csrf = await req("/api/countries/guney-kore", { method: "DELETE" });
    expect(csrf.status).toBe(403);
    expect((await csrf.json()).error).toBeTruthy();
    expect((await req("/api/countries/guney-kore", { method: "DELETE", headers: sameSite })).status).toBe(409);
    await req("/api/countries", { method: "POST", json: { name: "Deneme Ülkesi" } });
    expect((await req("/api/countries/deneme-ulkesi", { method: "DELETE", headers: sameSite })).status).toBe(200);
  });

  test("a non-admin user can add countries but not edit the catalogue", async () => {
    const u = db.insert(schema.users).values({ email: "u@example.com", passwordHash: "x", role: "user" }).returning().get();
    const auth = { authorization: `Bearer ${createApiToken(u.id, "t")}` };
    expect((await app.request("/api/countries/kanada", { method: "PUT", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ name: "X" }) })).status).toBe(403);
    expect((await app.request("/api/countries", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ name: "Polonya" }) })).status).toBe(201);
    // Their panel holds only what they chose.
    const ov = await (await app.request("/api/overview", { headers: auth })).json();
    expect(ov.countries.map((c: { id: string }) => c.id)).toEqual(["polonya"]);
  });
});

describe("account", () => {
  test("password change needs the current password and keeps this session", async () => {
    expect((await req("/api/me/password", { method: "PUT", json: { current: "wrong-one", next: "newsecret12" } })).status).toBe(400);
    expect((await req("/api/me/password", { method: "PUT", json: { current: "supersecret1", next: "newsecret12" } })).status).toBe(200);
    expect((await req("/api/me")).status).toBe(200);
    const login = await app.request("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "a@example.com", password: "newsecret12" }) });
    expect(login.status).toBe(200);
  });

  test("index.html links assets by content hash", async () => {
    const html = await (await app.request("/")).text();
    expect(html).toMatch(/\/app\.js\?v=[0-9a-f]{10}"/);
    expect(html).not.toContain("__V__");
  });
});

describe("api tokens and MCP", () => {
  let token = "";
  test("token works for the API", async () => {
    const r = await (await req("/api/tokens", { method: "POST", json: { name: "claude" } })).json();
    token = r.token;
    expect(token.startsWith("fp_")).toBe(true);
    const me = await (await app.request("/api/me", { headers: { authorization: `Bearer ${token}` } })).json();
    expect(me.user.email).toBe("a@example.com");
  });

  const rpc = (body: unknown, auth = true) =>
    app.request(`/mcp${auth ? `?key=${token}` : ""}`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify(body) });

  test("MCP initialize, list and call", async () => {
    expect((await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, false)).status).toBe(401);
    const init = await (await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).json();
    expect(init.result.protocolVersion).toBe("2025-06-18");
    expect((await rpc({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    const list = await (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
    const names = list.result.tools.map((t: { name: string }) => t.name);
    for (const n of ["add_job", "list_countries", "add_country", "track_country", "delete_job"]) expect(names).toContain(n);
    const added = await (await rpc({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "add_country", arguments: { name: "Portekiz", region: "Avrupa" } } })).json();
    expect(JSON.parse(added.result.content[0].text).country.id).toBe("portekiz");
    const call = await (await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "add_task", arguments: { country: "kanada", text: "ECA" } } })).json();
    expect(call.result.isError).toBe(false);
    const bad = await (await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "get_country", arguments: { country: "yok" } } })).json();
    expect(bad.result.isError).toBe(true);
  });
});

describe("catalogue: one card per country", () => {
  test("old regional cards are split, routes and assessments move, user data is kept", () => {
    const uid = 1;
    db.insert(schema.countries)
      .values([
        { id: "schengen", name: "Avrupa (Schengen)" },
        { id: "kuzey-avrupa", name: "Kuzey Avrupa" },
        { id: "birlesik-krallik", name: "Birleşik Krallık ve İrlanda", summary: "İngiltere, İskoçya, Galler, Kuzey İrlanda ve İrlanda Cumhuriyeti. İrlanda'nın sistemi ayrı. Henüz taranmadı." },
      ])
      .run();
    db.insert(schema.routes)
      .values([
        { id: "schengen-nl-hsm", countryId: "schengen", sub: "Hollanda", name: "HSM", description: "araştırıldı" },
        { id: "schengen-extra", countryId: "schengen", sub: "Almanya", name: "Sonradan eklenen yol" },
        { id: "ie-csep", countryId: "birlesik-krallik", sub: "İrlanda", name: "CSEP" },
      ])
      .run();
    db.insert(schema.assessments).values({ userId: uid, routeId: "schengen-nl-hsm", fit: 60 }).run();
    for (const c of ["schengen", "kuzey-avrupa", "birlesik-krallik"]) db.insert(schema.userCountries).values({ userId: uid, countryId: c }).onConflictDoNothing().run();
    db.insert(schema.jobs).values({ userId: uid, countryId: "kuzey-avrupa", company: "Spotify", title: "Dev" }).run();

    const r = syncCatalogue(loadCatalogue());
    expect(r?.movedRoutes).toBe(2);
    expect(syncCatalogue(loadCatalogue())).toBeNull(); // already up to date

    const country = (id: string) => db.select().from(schema.countries).all().find((c) => c.id === id);
    const route = (id: string) => db.select().from(schema.routes).all().find((x) => x.id === id);
    expect(country("schengen")).toBeUndefined();
    expect(country("kuzey-avrupa")?.name).toBe("Kuzey Avrupa (eski)"); // still holds a job
    expect(country("birlesik-krallik")?.name).toBe("Birleşik Krallık");
    expect(country("almanya")?.tags).toEqual(["AB", "Schengen"]);
    expect(route("schengen-nl-hsm")).toBeUndefined();
    expect(route("hollanda-hsm")?.description).toBe("araştırıldı");
    expect(route("schengen-extra")?.countryId).toBe("almanya");
    expect(route("irlanda-csep")?.countryId).toBe("irlanda");
    const a = db.select().from(schema.assessments).all().find((x) => x.routeId === "hollanda-hsm");
    expect(a?.fit).toBe(60);
    const followed = db.select().from(schema.userCountries).all().filter((x) => x.userId === uid && x.tracked).map((x) => x.countryId);
    for (const id of ["hollanda", "almanya", "isvec", "norvec", "irlanda", "birlesik-krallik"]) expect(followed).toContain(id);
  });

  test("an old backup is mapped to the new ids", async () => {
    const old = {
      countries: [{ id: "schengen", name: "Avrupa (Schengen)", grp: "listed" }],
      routes: [{ id: "schengen-de-chance", countryId: "schengen", sub: "Almanya", name: "Fırsat Kartı" }],
      assessments: [{ routeId: "schengen-de-chance", fit: 20, have: [], missing: ["dil"] }],
      countryNotes: [{ countryId: "schengen", note: "", links: [] }],
    };
    const n = await (await req("/api/import", { method: "POST", json: old })).json();
    expect(n.assessments).toBe(1);
    expect(n.skipped).toBe(0);
    const d = await (await req("/api/countries/almanya")).json();
    expect(d.routes.find((x: { id: string }) => x.id === "almanya-firsat-karti").fit).toBe(20);
    expect((await req("/api/countries/schengen")).status).toBe(404);
  });
});
