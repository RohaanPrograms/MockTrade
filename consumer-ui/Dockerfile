# MockTrade consumer-ui (Service Consumer). Build context is the repository root:
#   docker build -f consumer-ui/Dockerfile -t mocktrade-consumer-ui .

# 1. Build the React app (needs shared-lib's registry client, which is bundled into the page).
FROM node:24-alpine AS build
WORKDIR /app
COPY shared-lib/ shared-lib/
COPY consumer-ui/package.json consumer-ui/package-lock.json consumer-ui/
RUN cd consumer-ui && npm ci --no-audit --no-fund
COPY consumer-ui/ consumer-ui/
RUN cd consumer-ui && npm run build

# 2. Serve it: a small Express server that also writes /config.js from environment variables.
FROM node:24-alpine
ENV NODE_ENV=production PORT=8080
WORKDIR /app
COPY shared-lib/ shared-lib/
COPY consumer-ui/package.json consumer-ui/package-lock.json consumer-ui/
RUN cd consumer-ui && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY consumer-ui/server.js consumer-ui/waker.js consumer-ui/
COPY --from=build /app/consumer-ui/dist/ consumer-ui/dist/
WORKDIR /app/consumer-ui
USER node
EXPOSE 8080
CMD ["node", "server.js"]
