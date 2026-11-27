# MockTrade s1-account. Build context is the repository root, because the image also needs shared-lib:
#   docker build -f s1-account/Dockerfile -t mocktrade-s1-account .
FROM node:24-alpine
ENV NODE_ENV=production PORT=8080
WORKDIR /app
# shared-lib first: package.json links to it as file:../shared-lib
COPY shared-lib/ shared-lib/
COPY s1-account/package.json s1-account/package-lock.json s1-account/
RUN cd s1-account && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY s1-account/src/ s1-account/src/
WORKDIR /app/s1-account
USER node
EXPOSE 8080
CMD ["node", "src/index.js"]
