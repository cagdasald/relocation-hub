FROM oven/bun:1-alpine
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY . .
ENV NODE_ENV=production PORT=3000 DATABASE_PATH=/app/data/app.db UPLOAD_DIR=/app/data/uploads
# Run as the image's unprivileged user; the data folder must be writable by it.
RUN mkdir -p /app/data && chown bun:bun /app/data
USER bun
VOLUME /app/data
EXPOSE 3000
HEALTHCHECK CMD wget -qO- http://localhost:3000/healthz || exit 1
CMD ["bun", "src/index.ts"]
