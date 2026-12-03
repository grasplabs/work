# The package builder's image: Node 24 and the builder (src/main.ts) with
# its pinned Rolldown, the build context `node image.ts` writes in
# image/. The gateway's deploy builds and pushes it, pinned by digest
# (apps/gateway/wrangler.jsonc, `containers`). It holds no secret, and
# needs no network but the one route its Durable Object gives it.
FROM node:24.20.0-trixie-slim@sha256:50c3b2f6988dfc307b86e5301d69611af31f4789bdf232863b07d3b02fe55ae0
COPY --chown=node:node . /builder/
USER node
WORKDIR /builder
ENV NODE_ENV=production PORT=8080 STORE_DIR=/home/node/store
EXPOSE 8080
CMD ["node", "main.js"]
