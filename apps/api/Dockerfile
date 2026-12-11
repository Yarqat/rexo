# syntax=docker/dockerfile:1
#
# Rexo.email control-plane API.
# Build context is this directory only (apps/api); nothing else from the
# workspace is needed. `pnpm-lock.yaml` here is this package's own lockfile
# for exactly that reason; pnpm ignores it during a workspace install.
# After changing a dependency version, refresh it:
#
#   tmp="$(mktemp -d)" && cp apps/api/package.json "$tmp/" \
#     && (cd "$tmp" && pnpm install --lockfile-only) \
#     && cp "$tmp/pnpm-lock.yaml" apps/api/pnpm-lock.yaml && rm -rf "$tmp"
#
# A unit test fails when the lockfile and package.json drift apart.

ARG NODE_IMAGE=node:22-bookworm-slim

# ---- base: tools every stage needs --------------------------------------
FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=1 \
    CHECKPOINT_DISABLE=1 \
    PRISMA_HIDE_UPDATE_MESSAGE=1
# Prisma's engines link against OpenSSL.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && corepack enable \
 && corepack prepare pnpm@10.33.2 --activate
WORKDIR /app
# pnpm 10 runs no dependency install scripts unless they are named. Prisma
# needs its scripts to fetch the engines `migrate deploy` uses at start.
RUN printf 'onlyBuiltDependencies:\n  - "@prisma/client"\n  - "@prisma/engines"\n  - prisma\n' > pnpm-workspace.yaml

# ---- build: compile TypeScript ------------------------------------------
FROM base AS build
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm exec prisma generate && pnpm exec nest build

# ---- prod-deps: runtime dependencies only, with the generated client -----
FROM base AS prod-deps
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod
COPY prisma ./prisma
RUN pnpm exec prisma generate

# ---- runtime -------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    PORT=4000 \
    CHECKPOINT_DISABLE=1 \
    PRISMA_HIDE_UPDATE_MESSAGE=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# Fixed ids so the DKIM volume can be shared: Rspamd must be able to read
# the key files (mode 640), which means sharing this group id. The directory
# is setgid so files written there keep that group.
ARG REXO_UID=10001
ARG REXO_GID=10001
RUN groupadd --gid "${REXO_GID}" rexo \
 && useradd --uid "${REXO_UID}" --gid "${REXO_GID}" --create-home --shell /usr/sbin/nologin rexo \
 && mkdir -p /var/lib/rexo/dkim \
 && chown rexo:rexo /var/lib/rexo/dkim \
 && chmod 2750 /var/lib/rexo/dkim \
 && mkdir -p /var/lib/rexo/mail-ops \
 && chown rexo:rexo /var/lib/rexo/mail-ops \
 && chmod 2750 /var/lib/rexo/mail-ops

WORKDIR /app
COPY --from=prod-deps --chown=root:root /app/node_modules ./node_modules
COPY --from=build --chown=root:root /app/dist ./dist
COPY --chown=root:root package.json ./
COPY --chown=root:root prisma ./prisma
COPY --chown=root:root --chmod=0755 docker-entrypoint.sh ./

# The application files stay owned by root and read-only to the service user.
USER rexo
VOLUME ["/var/lib/rexo/dkim", "/var/lib/rexo/mail-ops"]
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["./docker-entrypoint.sh"]
