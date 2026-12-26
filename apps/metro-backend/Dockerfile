# syntax=docker/dockerfile:1

FROM rust:alpine@sha256:a10e64dd139b7387337c7fbe8aca31b959b57b2fd4c8ae20a02cf1d6ea424dce AS rust-builder
WORKDIR /workspace/tools/dataset-handling
COPY tools/dataset-handling/Cargo.toml tools/dataset-handling/Cargo.lock ./
RUN mkdir src \
    && printf 'fn main() {}' > src/main.rs \
    && cargo build --release --locked \
    && rm -rf src
COPY tools/dataset-handling/src ./src
RUN touch src/main.rs && cargo build --release --locked

FROM oven/bun:1.3.14-alpine@sha256:5acc90a93e91ff07bf72aa90a7c9f0fa189765aec90b47bdbf2152d2196383c0 AS bun

FROM node:26-alpine@sha256:aadf416b2cdce311a8811ba3f0608a61b77dbf997500e2eafe781b51f6a0b019 AS base
ENV BUN_INSTALL=/usr/local
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN ln -s bun /usr/local/bin/bunx
WORKDIR /workspace

FROM base AS deps
COPY package.json bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile

FROM deps AS prisma-deps
COPY apps/metro-backend/prisma.config.ts ./apps/metro-backend/prisma.config.ts
COPY apps/metro-backend/prisma ./apps/metro-backend/prisma
WORKDIR /workspace/apps/metro-backend
RUN DATABASE_URL="postgresql://user:password@localhost:5432/db?schema=public" \
    bun x prisma generate --schema prisma/schema.prisma

FROM prisma-deps AS builder
WORKDIR /workspace
COPY nx.json tsconfig.base.json ./
COPY apps/metro-backend ./apps/metro-backend
COPY libs ./libs
RUN --mount=type=cache,target=/workspace/.nx/cache \
    NX_NO_CLOUD=true bun x nx build metro-backend --configuration=production

FROM base AS production-deps
ENV NODE_ENV=production
COPY package.json bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --production

FROM node:26-alpine@sha256:aadf416b2cdce311a8811ba3f0608a61b77dbf997500e2eafe781b51f6a0b019 AS runtime
LABEL org.yudi.metro.routing-input-version="official-inputs-v1"
LABEL org.yudi.metro.routing-rules="atomic-v1"
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /app
RUN apk add --no-cache dumb-init unzip \
    && addgroup -S app \
    && adduser -S app -G app \
    && mkdir -p /app/temp/gtfs \
    && chown -R app:app /app

COPY --from=rust-builder /workspace/tools/dataset-handling/target/release/metro-dataset-handling /usr/local/bin/gtfs-processor
COPY --from=production-deps --chown=app:app /workspace/node_modules ./node_modules
COPY --from=prisma-deps --chown=app:app /workspace/apps/metro-backend/generated ./generated
COPY --from=prisma-deps --chown=app:app /workspace/apps/metro-backend/prisma.config.ts ./prisma.config.ts
COPY --from=prisma-deps --chown=app:app /workspace/apps/metro-backend/prisma ./prisma
COPY --from=builder --chown=app:app /workspace/dist/apps/metro-backend ./
COPY --from=builder --chown=app:app /workspace/apps/metro-backend/tools ./tools

USER app
EXPOSE 3000
ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "main.js"]
