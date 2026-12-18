import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { config } from "../config";
import * as schema from "./schema";

if (config.databasePath !== ":memory:") mkdirSync(dirname(config.databasePath), { recursive: true });

export const sqlite = new Database(config.databasePath, { create: true, strict: true });
// WAL gives fast concurrent reads; NORMAL sync is safe with WAL and much faster.
sqlite.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");

export const db = drizzle(sqlite, { schema });

// Apply pending migrations on start-up.
migrate(db, { migrationsFolder: join(import.meta.dir, "../../drizzle") });

export { schema };
