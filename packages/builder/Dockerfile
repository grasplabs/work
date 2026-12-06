# The package builder's image: the builder (src/main.ts) with its pinned
# Rolldown, the build context `node image.ts` writes in image/, on Node
# 24.20.0 and nothing else it doesn't need. The gateway's deploy builds
# and pushes it, pinned by digest (apps/gateway/wrangler.jsonc,
# `containers`). It holds no secret, and needs no network but the one
# route its Durable Object gives it.
#
# The base is distroless (glibc, the C++ runtime Node and Rolldown's
# Linux binding load, CA certificates): no shell, no package manager, no
# distribution. Node is the official 24.20.0 binary, copied from the
# pinned Node image, where the builder's work folder is also made, as the
# base has no tools to make it.
#
# One container builds one request and is thrown away (the gateway's
# builder-instance.ts): the builder runs as an unprivileged user (65532),
# which owns only its work folder and can't change the builder's code.
FROM node:24.20.0-trixie-slim@sha256:50c3b2f6988dfc307b86e5301d69611af31f4789bdf232863b07d3b02fe55ae0 AS node
RUN mkdir -p /folders/var/lib/grasp-builder/work \
  && chown 65532:65532 /folders/var/lib/grasp-builder/work

FROM gcr.io/distroless/cc-debian13@sha256:e8343d4a7da8bb210df0c3ea29de38bbadbba6c773bed0cd8bde506fca3a5c44
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /folders/var/lib/grasp-builder /var/lib/grasp-builder
COPY . /builder/
WORKDIR /builder
ENV PATH=/usr/local/bin:/usr/bin:/bin NODE_ENV=production PORT=8080 \
  WORK_DIR=/var/lib/grasp-builder/work HOME=/var/lib/grasp-builder/work
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/node", "main.js"]
