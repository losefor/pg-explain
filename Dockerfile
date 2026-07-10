# Multi-stage build: compile in a full node image (better-sqlite3 needs prebuild-install
# or, worst case, a toolchain), ship only the pruned production node_modules + dist/.
# node:22-slim (Debian/glibc), not alpine — better-sqlite3's prebuilt binaries target
# glibc; musl would force a from-source compile and its build toolchain into the image.
FROM node:22-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY web/package.json ./web/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm run build:all
RUN CI=true pnpm prune --prod

FROM node:22-slim AS runtime
WORKDIR /app
RUN groupadd -r pgexplain && useradd -r -g pgexplain pgexplain
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./

ENV PGEXPLAIN_DATA_DIR=/data
VOLUME ["/data"]
RUN mkdir -p /data && chown pgexplain:pgexplain /data
USER pgexplain

EXPOSE 5177
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:5177/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# --unsafe-host: containers must bind 0.0.0.0 to be reachable at all (127.0.0.1
# inside a container isn't reachable from outside it) — put a reverse proxy in
# front for TLS/network exposure control, per docs/deploy.md.
# --unsafe-no-auth: the ephemeral per-session token (still required on every
# request either way) is this image's default protection until you add a team
# account — run `docker exec <container> node dist/cli.js users add ...` then
# restart the container to require login instead. See docs/deploy.md.
ENTRYPOINT ["node", "dist/cli.js", "serve", "--host", "0.0.0.0", "--unsafe-host", "--unsafe-no-auth"]
CMD ["--config", "/config/pgexplain.json"]
