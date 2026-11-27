# Every MockTrade component in one image, for the IBM Cloud Code Engine deployment (deploy.sh).
# Code Engine builds it once and runs it as eight separate apps; each app starts one component,
# chosen by its COMPONENT variable (registry, s1-account, ..., consumer-ui). Each component keeps its
# own package.json, dependencies and Dockerfile (used by docker-compose.yml); sharing one image only
# means one build instead of eight, and one copy in the container registry.
#   docker build -f deploy/codeengine/Dockerfile -t mocktrade .
#   docker run --rm -e COMPONENT=registry -p 8080:8080 mocktrade

# 1. Build the React web app.
FROM node:24-alpine AS web
WORKDIR /app
COPY shared-lib/ shared-lib/
COPY consumer-ui/package.json consumer-ui/package-lock.json consumer-ui/
RUN cd consumer-ui && npm ci --no-audit --no-fund
COPY consumer-ui/ consumer-ui/
RUN cd consumer-ui && npm run build

# 2. Runtime: every component's production dependencies, then its code.
FROM node:24-alpine
ENV NODE_ENV=production PORT=8080
WORKDIR /app
COPY shared-lib/ shared-lib/
COPY registry/package.json registry/package-lock.json registry/
COPY s1-account/package.json s1-account/package-lock.json s1-account/
COPY s2-stock/package.json s2-stock/package-lock.json s2-stock/
COPY s3-trading/package.json s3-trading/package-lock.json s3-trading/
COPY s4-portfolio/package.json s4-portfolio/package-lock.json s4-portfolio/
COPY s5-analytics/package.json s5-analytics/package-lock.json s5-analytics/
COPY consumer-ui/package.json consumer-ui/package-lock.json consumer-ui/
RUN for dir in registry s1-account s2-stock s3-trading s4-portfolio s5-analytics consumer-ui; do \
      (cd "$dir" && npm ci --omit=dev --no-audit --no-fund) || exit 1; \
    done && npm cache clean --force
COPY registry/src/ registry/src/
COPY s1-account/src/ s1-account/src/
COPY s2-stock/src/ s2-stock/src/
COPY s2-stock/seed/ s2-stock/seed/
COPY s3-trading/src/ s3-trading/src/
COPY s4-portfolio/src/ s4-portfolio/src/
COPY s5-analytics/src/ s5-analytics/src/
COPY consumer-ui/server.js consumer-ui/waker.js consumer-ui/
COPY --from=web /app/consumer-ui/dist/ consumer-ui/dist/
COPY deploy/codeengine/start-component.js ./
USER node
EXPOSE 8080
CMD ["node", "start-component.js"]
