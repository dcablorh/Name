FROM node:24.24.0-bookworm-slim AS build
WORKDIR /app
COPY api/package*.json ./api/
COPY stellar/package*.json ./stellar/
RUN npm --prefix api ci --omit=dev --ignore-scripts && npm --prefix stellar ci --omit=dev --ignore-scripts
COPY web ./web
RUN npm --prefix web run build

FROM node:24.24.0-bookworm-slim AS runtime
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4173 ENABLE_LIVE_TESTNET_DEMO=0
WORKDIR /app
COPY --chown=node:node package.json ./
COPY --chown=node:node api ./api
COPY --chown=node:node stellar ./stellar
COPY --chown=node:node scripts ./scripts
COPY --chown=node:node evidence ./evidence
COPY --from=build --chown=node:node /app/api/node_modules ./api/node_modules
COPY --from=build --chown=node:node /app/stellar/node_modules ./stellar/node_modules
COPY --from=build --chown=node:node /app/web/dist ./web/dist
USER node
EXPOSE 4173
CMD ["node", "api/server.mjs"]
