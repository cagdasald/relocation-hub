// Runtime configuration read from environment variables.
const env = process.env;

export const config = {
  port: Number(env.PORT ?? 3000),
  // Path of the SQLite file. ":memory:" is useful for tests.
  databasePath: env.DATABASE_PATH ?? "./data/app.db",
  // Where uploaded CV files are stored.
  uploadDir: env.UPLOAD_DIR ?? "./data/uploads",
  // The first account can always sign up; later sign-ups only when this is true.
  allowSignup: env.ALLOW_SIGNUP === "true",
  // Send cookies only over HTTPS. Defaults to true in production.
  secureCookies: env.COOKIE_SECURE ? env.COOKIE_SECURE === "true" : env.NODE_ENV === "production",
  sessionDays: Number(env.SESSION_DAYS ?? 30),
  maxUploadBytes: Number(env.MAX_UPLOAD_MB ?? 10) * 1024 * 1024,
  // Behind a reverse proxy (Caddy, Nginx, Cloudflare Tunnel) the client address comes from the
  // X-Forwarded-For header the proxy adds. Without a proxy that header is set by the client, so it is ignored.
  trustProxy: env.TRUST_PROXY === "true",
  production: env.NODE_ENV === "production",
};
