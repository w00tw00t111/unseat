# Unseat container image. The same image runs in docker compose and on
# Azure Container Apps. Settings live in the database (Rule 3), so one image
# serves any install; secrets come from environment variables (Rule 4).

# ---- 1. Install dependencies ----
FROM node:25-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci

# ---- 2. Build the Next.js standalone server ----
FROM node:25-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# ---- 3. Small runtime image ----
FROM node:25-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0

# Run as a non-root user.
RUN addgroup -S unseat && adduser -S unseat -G unseat

COPY --from=build --chown=unseat:unseat /app/.next/standalone ./
COPY --from=build --chown=unseat:unseat /app/.next/static ./.next/static
COPY --from=build --chown=unseat:unseat /app/public ./public
# The migrate script and its SQL files run at container start.
COPY --from=build --chown=unseat:unseat /app/db ./db
COPY --from=deps --chown=unseat:unseat /app/node_modules/postgres ./node_modules/postgres

# Local blob storage and captured outbound email (mount a volume here).
RUN mkdir -p /app/.data && chown unseat:unseat /app/.data

USER unseat
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# Apply pending migrations (safe to run on every start), then serve.
CMD ["sh", "-c", "node db/migrate.mjs && node server.js"]
