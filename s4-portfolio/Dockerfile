# MockTrade s4-portfolio. Build context is the repository root, because the image also needs shared-lib:
#   docker build -f s4-portfolio/Dockerfile -t mocktrade-s4-portfolio .
FROM node:24-alpine
ENV NODE_ENV=production PORT=8080
WORKDIR /app
# shared-lib first: package.json links to it as file:../shared-lib
COPY shared-lib/ shared-lib/
COPY s4-portfolio/package.json s4-portfolio/package-lock.json s4-portfolio/
RUN cd s4-portfolio && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY s4-portfolio/src/ s4-portfolio/src/
WORKDIR /app/s4-portfolio
USER node
EXPOSE 8080
CMD ["node", "src/index.js"]
