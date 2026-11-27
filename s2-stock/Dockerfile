# MockTrade s2-stock. Build context is the repository root, because the image also needs shared-lib:
#   docker build -f s2-stock/Dockerfile -t mocktrade-s2-stock .
FROM node:24-alpine
ENV NODE_ENV=production PORT=8080
WORKDIR /app
# shared-lib first: package.json links to it as file:../shared-lib
COPY shared-lib/ shared-lib/
COPY s2-stock/package.json s2-stock/package-lock.json s2-stock/
RUN cd s2-stock && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY s2-stock/src/ s2-stock/src/
COPY s2-stock/seed/ s2-stock/seed/
WORKDIR /app/s2-stock
USER node
EXPOSE 8080
CMD ["node", "src/index.js"]
