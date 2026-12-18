import { join, normalize } from "node:path";
import { Hono } from "hono";
import { compress } from "hono/compress";
import { csrf } from "hono/csrf";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { bearer, sha256 } from "./auth";
import { config } from "./config";
import { mcpRoutes } from "./mcp";
import { apiRoutes } from "./routes/api";
import { authRoutes } from "./routes/auth";
import { HttpError } from "./services";

const PUBLIC = join(import.meta.dir, "../public");

export const app = new Hono();

app.use(
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", "data:"],
      connectSrc: ["'self'"],
      frameAncestors: ["'none'"],
    },
  }),
);
app.use(compress());
// Blocks cross-site form posts against the cookie session (JSON requests need same-origin anyway).
// Requests with a bearer token do not use the cookie, so scripts and Claude skip this check.
const csrfCheck = csrf();
app.use("/api/*", (c, next) => (bearer(c) ? next() : csrfCheck(c, next)));

app.get("/healthz", (c) => c.json({ ok: true }));
app.route("/api/auth", authRoutes);
app.route("/api", apiRoutes);
app.route("/mcp", mcpRoutes);

app.onError((e, c) => {
  if (e instanceof HttpError) return c.json({ error: e.message }, e.status);
  if (e instanceof HTTPException) return c.json({ error: e.status === 403 ? "İstek reddedildi" : e.message || "Hata" }, e.status);
  console.error(e);
  return c.json({ error: "Sunucu hatası" }, 500);
});

// index.html links its assets as "?v=__V__"; the placeholder becomes a hash of their contents, so the
// long browser cache below never serves a stale app.js or style.css after an update.
let indexCache: string | null = null;
async function indexHtml() {
  if (indexCache) return indexCache;
  const [html, js, css] = await Promise.all(["index.html", "app.js", "style.css"].map((f) => Bun.file(join(PUBLIC, f)).text()));
  const page = html!.replaceAll("__V__", sha256(js! + css!).slice(0, 10));
  if (config.production) indexCache = page; // in development, files change while the server runs
  return page;
}

// Static files with a SPA fallback to index.html.
app.get("*", async (c) => {
  if (c.req.path.startsWith("/api/") || c.req.path.startsWith("/mcp") || c.req.path.startsWith("/.well-known/")) return c.json({ error: "Bulunamadı" }, 404);
  let path: string;
  try {
    path = decodeURIComponent(c.req.path);
  } catch {
    return c.json({ error: "Bulunamadı" }, 404);
  }
  const rel = normalize(path).replace(/^(\.\.[/\\])+/, "");
  const file = Bun.file(join(PUBLIC, rel));
  if (rel === "/" || rel.endsWith("index.html") || !(await file.exists())) {
    return c.html(await indexHtml(), 200, { "cache-control": "no-cache" });
  }
  return new Response(file, {
    headers: {
      "content-type": file.type,
      // Assets are versioned by the hash in index.html, so they can be cached for good.
      "cache-control": c.req.query("v") ? "public, max-age=31536000, immutable" : "no-cache",
    },
  });
});
