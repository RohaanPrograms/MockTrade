# MockTrade s3-trading. Build context is the repository root, because the image also needs shared-lib:
#   docker build -f s3-trading/Dockerfile -t mocktrade-s3-trading .
FROM node:24-alpine
ENV NODE_ENV=production PORT=8080
WORKDIR /app
# shared-lib first: package.json links to it as file:../shared-lib
COPY shared-lib/ shared-lib/
COPY s3-trading/package.json s3-trading/package-lock.json s3-trading/
RUN cd s3-trading && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY s3-trading/src/ s3-trading/src/
WORKDIR /app/s3-trading
USER node
EXPOSE 8080
CMD ["node", "src/index.js"]
