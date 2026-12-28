# syntax=docker/dockerfile:1
# Administrative tooling only. The router/importer use the official MOTIS image.
FROM oven/bun:1.3.14@sha256:e10577f0db68676a7024391c6e5cb4b879ebd17188ab750cf10024a6d700e5c4 AS bun
FROM docker:29-cli@sha256:5e6baf67325a79f64ed3bed6863954d5e05d0f3d4e57cbdb14809346814bbfdb AS docker

FROM node:26-bookworm-slim@sha256:28147155d47dc31abe0a46e0d12b59b2fb3d0a2dcc5dc65fce76a074180b16fe
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates python3 tzdata osmium-tool util-linux \
    && rm -rf /var/lib/apt/lists/*
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
COPY --from=docker /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
WORKDIR /opt/metro/runtime
COPY package.json bun.lock ./
# The candidate verifier uses ts-node and tsconfig-paths. All dependencies live
# in this admin image; no package installation happens on the deployment host.
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --ignore-scripts
COPY tsconfig.base.json ./
COPY tools/routing ./tools/routing
COPY docker/motis ./docker/motis
COPY docker/docker-compose.yml ./docker/docker-compose.yml
COPY apps/metro-backend/src/routing ./apps/metro-backend/src/routing
COPY apps/metro-backend/tsconfig*.json ./apps/metro-backend/
COPY apps/metro-backend/src/cities ./apps/metro-backend/src/cities
COPY libs/shared/routing-contracts ./libs/shared/routing-contracts
COPY libs/shared/train-composition ./libs/shared/train-composition
COPY libs/shared/utils ./libs/shared/utils
COPY libs/shared/cities ./libs/shared/cities
RUN TS_NODE_PROJECT=apps/metro-backend/tsconfig.app.json TS_NODE_BASEURL=/opt/metro/runtime \
    node -r ts-node/register/transpile-only -r tsconfig-paths/register \
    -e "require('./apps/metro-backend/src/routing/verify-motis.cli.ts')"
ENTRYPOINT ["bun", "tools/routing/compose-worker.ts"]
CMD ["watch"]
