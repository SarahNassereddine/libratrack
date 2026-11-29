# ---------- LibraTrack web-ui ----------
# Base image can be overridden at build time (e.g. a company mirror):
#   docker build --build-arg NODE_IMAGE=myregistry/node:22-alpine .
ARG NODE_IMAGE=node:22-alpine

# Stage 1: install production dependencies only (cached unless package*.json changes)
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Stage 2: small runtime image
FROM ${NODE_IMAGE}
LABEL org.opencontainers.image.title="libratrack-web-ui" \
      org.opencontainers.image.description="LibraTrack web-ui" \
      org.opencontainers.image.source="https://github.com/<your-user>/libratrack"
ENV NODE_ENV=production PORT=3000
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY views ./views
COPY public ./public
# Run as an unprivileged user (uid 1000 = "node" in the official image)
USER 1000:1000
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1
CMD ["node", "src/server.js"]
