# MockTrade registry. Build context is the repository root, because the image also needs shared-lib:
#   docker build -f registry/Dockerfile -t mocktrade-registry .
FROM node:24-alpine
ENV NODE_ENV=production PORT=8080
WORKDIR /app
# shared-lib first: package.json links to it as file:../shared-lib
COPY shared-lib/ shared-lib/
COPY registry/package.json registry/package-lock.json registry/
RUN cd registry && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY registry/src/ registry/src/
WORKDIR /app/registry
USER node
EXPOSE 8080
CMD ["node", "src/index.js"]
