FROM node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json tsdown.config.ts vitest.config.ts ./
COPY packages ./packages
RUN npm ci --ignore-scripts --no-audit --no-fund
RUN --network=none npm run check
RUN --network=none npm prune --offline --omit=dev --ignore-scripts --no-audit --no-fund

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
