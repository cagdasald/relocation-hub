import { app } from "./app";
import { pruneExpiredSessions } from "./auth";
import { syncCatalogue } from "./catalogue";
import { config } from "./config";

// Adds catalogue countries and routes that are new in seed/catalogue.json and moves data from old
// ids (e.g. the "schengen" card) to the new countries. Does nothing when the catalogue is up to date.
const synced = syncCatalogue();
if (synced) console.log("Katalog güncellendi:", synced);

pruneExpiredSessions();
setInterval(pruneExpiredSessions, 6 * 60 * 60 * 1000);

const server = Bun.serve({
  port: config.port,
  fetch: app.fetch,
  maxRequestBodySize: config.maxUploadBytes + 1024 * 1024,
});

console.log(`relocation-hub çalışıyor: http://localhost:${server.port}`);
