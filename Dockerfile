# Node 24.24.0. Update the multi-platform digest with each base image upgrade.
FROM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS base
WORKDIR /app

FROM base AS build
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM base AS runtime
LABEL org.opencontainers.image.licenses="Apache-2.0"
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4173
RUN mkdir /data && chown node:node /data
COPY package.json LICENSE NOTICE ./
COPY server/ ./server/
COPY --from=build /app/dist/ ./dist/
USER node
EXPOSE 4173
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/api/health').then(r => r.json()).then(r => process.exit(r.ok === true ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "server/start.mjs"]
