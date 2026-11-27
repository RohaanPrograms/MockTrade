# MockTrade s5-analytics. Build context is the repository root, because the image also needs shared-lib:
#   docker build -f s5-analytics/Dockerfile -t mocktrade-s5-analytics .
FROM node:24-alpine
ENV NODE_ENV=production PORT=8080
WORKDIR /app
# shared-lib first: package.json links to it as file:../shared-lib
COPY shared-lib/ shared-lib/
COPY s5-analytics/package.json s5-analytics/package-lock.json s5-analytics/
RUN cd s5-analytics && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY s5-analytics/src/ s5-analytics/src/
WORKDIR /app/s5-analytics
USER node
EXPOSE 8080
CMD ["node", "src/index.js"]
