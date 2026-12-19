# Rexo.email admin panel.
#
# Build with this directory as the whole context:
#   docker build -t rexo-admin apps/admin
#
# The image serves the panel on port 3000 under /admin and calls the API on
# its own address at /api/v1 (Caddy routes both; contract section 3).

FROM node:22-alpine AS base
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app

# 1. Dependencies, from the pinned lockfile kept for this standalone build.
#    The workspace lockfile lives at the repository root, outside this context;
#    `pnpm lock:docker` regenerates the copy used here.
FROM base AS deps
RUN corepack enable && corepack prepare pnpm@10.33.2 --activate
COPY package.json pnpm-lock.docker.yaml ./
RUN mv pnpm-lock.docker.yaml pnpm-lock.yaml \
 && pnpm install --frozen-lockfile

# 2. Build. `output: "standalone"` gathers only what the server needs.
FROM deps AS build
COPY . .
RUN pnpm build

# 3. Run as an unprivileged user with nothing but the built output.
FROM node:22-alpine AS run
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/admin/login || exit 1
CMD ["node", "server.js"]
