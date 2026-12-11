FROM node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json tsdown.config.ts vitest.config.ts ./
COPY packages ./packages
RUN npm ci --ignore-scripts --no-audit --no-fund
RUN --network=none npm run check
RUN --network=none npm prune --offline --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:22.19.0-bookworm-slim@sha256:4a4884e8a44826194dff92ba316264f392056cbe243dcc9fd3551e71cea02b90 AS check-node22
WORKDIR /app
COPY package.json package-lock.json tsconfig.json tsdown.config.ts vitest.config.ts ./
COPY packages ./packages
RUN npm ci --ignore-scripts --no-audit --no-fund
RUN --network=none npm run check

FROM build AS pack
COPY README.md CHANGELOG.md SECURITY.md LICENSE ./
COPY docs ./docs
RUN --network=none npm pack --ignore-scripts --pack-destination /tmp

FROM node:22.0.0-bookworm-slim@sha256:50c9001eee06b3191944e72d87e3b72fb5380c5a8f70210cb0cbe28b2f708bba AS check-node-floor
WORKDIR /smoke
COPY --from=pack /tmp/meuhedet-health-*.tgz /tmp/
COPY scripts/smoke.mjs ./
RUN npm init -y && npm install --ignore-scripts --no-audit --no-fund /tmp/meuhedet-health-*.tgz
RUN --network=none MEUHEDET_CONFIG_DIR=/tmp/empty-profile node smoke.mjs ./node_modules/.bin/meuhedet-health

FROM node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
ARG REVISION
LABEL org.opencontainers.image.revision=$REVISION
RUN apt-get update && apt-get install -y --no-install-recommends poppler-utils && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
ENV NODE_ENV=production
USER node
ENTRYPOINT ["node", "/app/dist/cli.js"]
CMD ["mcp", "--read-only"]
