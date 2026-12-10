# syntax=docker/dockerfile:1
#
# Rexo webmail. Build with this directory as the context:
#   docker build -t rexo-webmail apps/webmail
#
# The image holds no secrets and no configuration. Everything the app needs
# (REXO_SECRET_KEY, REDIS_URL, mail hosts) is given as environment at run time.

FROM node:22-alpine AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    NEXT_TELEMETRY_DISABLED=1
# The pnpm version is pinned so a rebuild next year resolves the same way.
RUN corepack enable && corepack prepare pnpm@10.33.2 --activate

# --- Dependencies: exactly what pnpm-lock.yaml in this directory says ---------
FROM base AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

# --- Build ---------------------------------------------------------------------
FROM base AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN pnpm build

# --- Run: only the traced server, its static files, and Node -------------------
FROM node:22-alpine AS run
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3001 \
    HOSTNAME=0.0.0.0 \
    WEBMAIL_UPLOAD_DIR=/var/lib/rexo-webmail/uploads

# An unprivileged user; the only place it can write is the upload area.
RUN addgroup -S -g 1001 rexo \
 && adduser -S -u 1001 -G rexo -H -s /sbin/nologin rexo \
 && mkdir -p /var/lib/rexo-webmail/uploads \
 && chown -R rexo:rexo /var/lib/rexo-webmail \
 && chmod 700 /var/lib/rexo-webmail/uploads

COPY --from=build --chown=rexo:rexo /app/.next/standalone ./
COPY --from=build --chown=rexo:rexo /app/.next/static ./.next/static

USER rexo
EXPOSE 3001

# Answers 200 when the server is up and can reach Redis.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:3001/mailapi/health || exit 1

CMD ["node", "server.js"]
