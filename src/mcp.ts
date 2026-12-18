// Minimal MCP server (Streamable HTTP, JSON responses, stateless) so Claude can read and update the panel.
// Auth: "Authorization: Bearer fp_..." or "?key=fp_..." in the URL.
import { Hono } from "hono";
import { type AuthUser, bearer, userFromToken } from "./auth";
import { JOB_FITS, JOB_STATUSES, PROFILE_FIELDS } from "./db/schema";
import * as svc from "./services";

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

type Json = Record<string, unknown>;
type Tool = { name: string; description: string; inputSchema: Json; admin?: boolean; annotations?: Json; run: (u: AuthUser, a: Json) => unknown };

const READ = { readOnlyHint: true };
const DESTRUCTIVE = { destructiveHint: true };

const str = (description: string) => ({ type: "string", description });
const strList = (description: string) => ({ type: "array", items: { type: "string" }, description });
const links = { type: "array", items: { type: "object", properties: { t: { type: "string" }, u: { type: "string" } }, required: ["t", "u"] } };
const obj = (properties: Json, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });

const jobProps = {
  city: str("City and province/state, e.g. 'Hamilton, ON'"),
  url: str("Posting URL"),
  salary: str("Salary as shown"),
  edu: str("Education requirement"),
  exp: str("Experience requirement"),
  deadline: str("Application deadline, YYYY-MM-DD"),
  fit: { type: "string", enum: [...JOB_FITS], description: "How well the user fits" },
  noc: str("Occupation code, e.g. NOC 21232"),
  note: str("Short note"),
  status: { type: "string", enum: [...JOB_STATUSES] },
};

const tools: Tool[] = [
  {
    name: "get_overview",
    description: "The countries on the user's panel (the ones they follow) with their best visa-route fit, job counts and headline stats.",
    inputSchema: obj({}),
    annotations: READ,
    run: (u) => svc.overview(u.id),
  },
  {
    name: "list_countries",
    description: "The whole shared catalogue: every country with its id, region, tags (e.g. AB, Schengen) and whether the user follows it. Use it to find a country id.",
    inputSchema: obj({}),
    annotations: READ,
    run: (u) => svc.catalogue(u.id),
  },
  {
    name: "get_country",
    description: "One country: its visa routes with the user's fit, the user's to-do list and tracked jobs.",
    inputSchema: obj({ country: str("Country id, e.g. 'kanada'") }, ["country"]),
    annotations: READ,
    run: (u, a) => svc.countryDetail(u.id, String(a.country)),
  },
  {
    name: "add_country",
    description:
      "Put a country on the user's panel. If it is already in the catalogue it is simply followed; otherwise it is added to the catalogue. Always one real country per card: never a group such as Schengen, the EU or the Nordics.",
    inputSchema: obj({ name: str("Country name in Turkish, e.g. 'Polonya'"), region: str("Region, e.g. 'Avrupa', 'Asya', 'Orta Doğu'") }, ["name"]),
    run: (u, a) => svc.createCountry(u.id, a),
  },
  {
    name: "track_country",
    description: "Show (tracked=true) or hide (tracked=false) a catalogue country on the user's panel. Hiding keeps its jobs, tasks and notes.",
    inputSchema: obj({ country: str("Country id"), tracked: { type: "boolean" } }, ["country", "tracked"]),
    run: (u, a) => svc.trackCountry(u.id, String(a.country), a.tracked !== false),
  },
  {
    name: "get_profile",
    description: "The user's profile (experience, education, languages, goals) and whether a CV is uploaded.",
    inputSchema: obj({}),
    annotations: READ,
    run: (u) => svc.getProfile(u.id),
  },
  {
    name: "update_profile",
    description: "Merge fields into the user's profile. Only change what the user asked for.",
    inputSchema: obj(Object.fromEntries(PROFILE_FIELDS.map((f) => [f, { type: "string" }]))),
    run: (u, a) => svc.saveProfile(u.id, a),
  },
  {
    name: "list_jobs",
    description: "The user's tracked jobs, optionally filtered by country and status.",
    inputSchema: obj({ country: str("Country id"), status: { type: "string", enum: [...JOB_STATUSES] } }),
    annotations: READ,
    run: (u, a) => svc.listJobs(u.id, { country: a.country as string | undefined, status: a.status as string | undefined }),
  },
  {
    name: "add_job",
    description: "Track a job posting. With external_id (e.g. 'jobbank:50662505') an existing entry is updated instead of duplicated. The country also appears on the user's panel.",
    inputSchema: obj({ country: str("Country id"), company: str("Company"), title: str("Job title"), external_id: str("Stable id from the source site"), source: str("Where it was found"), ...jobProps }, ["country", "company", "title"]),
    run: (u, a) => svc.addJob(u.id, { ...rename(a, { country: "countryId", external_id: "externalId" }) }),
  },
  {
    name: "update_job",
    description: "Change a tracked job, e.g. its status after applying or after a reply arrives, or move it to another country.",
    inputSchema: obj({ id: { type: "integer" }, country: str("Move the job to this country id"), applied_at: str("YYYY-MM-DD"), ...jobProps }, ["id"]),
    run: (u, a) => {
      const { id, ...rest } = a;
      return svc.updateJob(u.id, Number(id), rename(rest, { applied_at: "appliedAt", country: "countryId" }));
    },
  },
  {
    name: "delete_job",
    description: "Remove a tracked job, e.g. a duplicate. Only when the user asks for it.",
    inputSchema: obj({ id: { type: "integer" } }, ["id"]),
    annotations: DESTRUCTIVE,
    run: (u, a) => svc.deleteJob(u.id, Number(a.id)) ?? { ok: true },
  },
  {
    name: "add_task",
    description: "Add a to-do item for a country.",
    inputSchema: obj({ country: str("Country id"), text: str("Task") }, ["country", "text"]),
    run: (u, a) => svc.addTask(u.id, { countryId: a.country, text: a.text, by: "claude" }),
  },
  {
    name: "update_task",
    description: "Tick off or edit a to-do item.",
    inputSchema: obj({ id: { type: "integer" }, done: { type: "boolean" }, text: { type: "string" } }, ["id"]),
    run: (u, a) => {
      const { id, ...rest } = a;
      return svc.updateTask(u.id, Number(id), rest);
    },
  },
  {
    name: "set_country_note",
    description: "The user's personal summary and useful links for a country.",
    inputSchema: obj({ country: str("Country id"), note: { type: "string" }, links }, ["country"]),
    run: (u, a) => svc.setCountryNote(u.id, String(a.country), { note: a.note, links: a.links }) ?? { ok: true },
  },
  {
    name: "set_assessment",
    description: "Record how well the user fits a visa route: fit 0-100, what they already meet, what is missing, and a one-line verdict.",
    inputSchema: obj({ route_id: str("Route id"), fit: { type: ["integer", "null"], minimum: 0, maximum: 100 }, have: strList("Requirements met"), missing: strList("Requirements missing"), verdict: { type: "string" } }, ["route_id"]),
    run: (u, a) => {
      const { route_id, ...rest } = a;
      return svc.setAssessment(u.id, String(route_id), rest) ?? { ok: true };
    },
  },
  {
    name: "upsert_country",
    description:
      "Admin: create or update a country in the shared catalogue. One real country per id; groups such as Schengen or the EU go in tags. Set researched=true after researching its visa routes. name is only needed for a new country.",
    admin: true,
    inputSchema: obj(
      { id: str("Slug, e.g. 'kanada'"), name: { type: "string" }, region: str("e.g. 'Avrupa'"), tags: strList("e.g. ['AB', 'Schengen']"), summary: { type: "string" }, sort: { type: "integer" }, researched: { type: "boolean" } },
      ["id"],
    ),
    run: (_u, a) => {
      const { id, ...rest } = a;
      return svc.upsertCountry(String(id), rest);
    },
  },
  {
    name: "upsert_route",
    description: "Admin: create or update a visa route in the shared catalogue. Facts only; per-user fit goes in set_assessment.",
    admin: true,
    inputSchema: obj(
      { id: str("Slug, e.g. 'kanada-gts'"), country: str("Country id"), name: { type: "string" }, sub: str("Optional sub-label, e.g. a stream or province"), kind: { type: "string" }, description: { type: "string" }, time: { type: "string" }, cost: { type: "string" }, sources: links, sort: { type: "integer" } },
      ["id", "country", "name"],
    ),
    run: (_u, a) => {
      const { id, ...rest } = a;
      return svc.upsertRoute(String(id), rename(rest, { country: "countryId" }));
    },
  },
];

function rename(o: Json, map: Record<string, string>): Json {
  const r: Json = {};
  for (const [k, v] of Object.entries(o)) r[map[k] ?? k] = v;
  return r;
}

const ok = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });
const err = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

function handle(user: AuthUser, msg: Json) {
  const { id, method } = msg;
  const params = (msg.params ?? {}) as Json;
  if (msg.jsonrpc !== "2.0" || typeof method !== "string") return err(id, -32600, "Invalid request");
  const isNotification = id === undefined;

  switch (method) {
    case "initialize": {
      const asked = String(params.protocolVersion ?? "");
      return ok(id, {
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "relocation-hub", version: "1.1.0" },
        instructions:
          "relocation-hub, a job and visa tracker for moving abroad: countries the user follows, visa routes with the user's fit, tracked jobs, to-dos and the user's profile. Every card is one real country; regions such as Schengen or the EU are tags, never cards. Use list_countries to find ids and add_country for a missing one. Read before writing; never invent facts.",
      });
    }
    case "ping":
      return ok(id, {});
    case "tools/list":
      return ok(id, {
        tools: tools.filter((t) => !t.admin || user.role === "admin").map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, ...(annotations && { annotations }) })),
      });
    case "tools/call": {
      const tool = tools.find((t) => t.name === params.name);
      if (!tool || (tool.admin && user.role !== "admin")) return err(id, -32602, `Unknown tool: ${String(params.name)}`);
      try {
        const out = tool.run(user, (params.arguments ?? {}) as Json) ?? { ok: true };
        return ok(id, { content: [{ type: "text", text: JSON.stringify(out) }], isError: false });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return ok(id, { content: [{ type: "text", text: message }], isError: true });
      }
    }
    default:
      if (isNotification) return null;
      return err(id, -32601, `Method not found: ${method}`);
  }
}

export const mcpRoutes = new Hono()
  .post("/", async (c) => {
    const user = userFromToken(bearer(c) ?? c.req.query("key"));
    if (!user) {
      c.header("WWW-Authenticate", 'Bearer realm="relocation-hub"');
      return c.json(err(null, -32001, "Unauthorized: use an API token"), 401);
    }
    let payload: unknown;
    try {
      payload = await c.req.json();
    } catch {
      return c.json(err(null, -32700, "Parse error"), 400);
    }
    const batch = Array.isArray(payload);
    const messages = (batch ? payload : [payload]) as Json[];
    const replies = messages.map((m) => handle(user, m)).filter((r): r is NonNullable<typeof r> => r !== null && r.id !== undefined);
    if (!replies.length) return c.body(null, 202);
    return c.json(batch ? replies : replies[0]);
  })
  // No server-initiated stream and no sessions.
  .get("/", (c) => c.body(null, 405))
  .delete("/", (c) => c.body(null, 405));
