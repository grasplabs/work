# The package builder's image: Node 24 and the builder (src/main.ts) with
# its pinned Rolldown, the build context `node image.ts` writes in image/.
# The gateway's deploy builds and pushes it, pinned by digest
# (apps/gateway/wrangler.jsonc, `containers`). It holds no secret, and
# needs no network but the one route its Durable Object gives it.
#
# The server runs as root, reads requests and starts each build's
# processes as one of two users: the store's (10001), which alone writes
# the package store, and the build's (10002), which reads it and writes
# only its own folder. The builder's code is root's, which neither may
# change.
FROM node:24.20.0-trixie-slim@sha256:50c3b2f6988dfc307b86e5301d69611af31f4789bdf232863b07d3b02fe55ae0
RUN groupadd --system --gid 10001 grasp-store \
  && useradd --system --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin grasp-store \
  && groupadd --system --gid 10002 grasp-build \
  && useradd --system --uid 10002 --gid 10002 --no-create-home --shell /usr/sbin/nologin grasp-build \
  && mkdir -p /var/lib/grasp-builder/store /var/lib/grasp-builder/work \
  && chown 10001:10001 /var/lib/grasp-builder/store \
  && chmod 755 /var/lib/grasp-builder/store \
  && chmod 711 /var/lib/grasp-builder/work
COPY . /builder/
WORKDIR /builder
ENV NODE_ENV=production PORT=8080 \
  STORE_DIR=/var/lib/grasp-builder/store WORK_DIR=/var/lib/grasp-builder/work \
  BUILDER_STORE_USER=10001:10001 BUILDER_BUILD_USER=10002:10002
EXPOSE 8080
CMD ["node", "main.js"]
