/// <reference types="node" />

// The job holding the public account's credential only deploys code from
// the artifact. Reconstruct both configs from this checkout so an artifact
// cannot change the hostname, account bindings or target Worker.
import { readFileSync, writeFileSync } from "node:fs";

import { edgeWorker } from "./cloudflare.config.ts";

const [stage] = process.argv.slice(2);
if (stage !== "production" && stage !== "staging") {
  throw new Error("Missing Research stage");
}
const plugin: unknown = JSON.parse(
  readFileSync("../node_modules/@cloudflare/vite-plugin/package.json", "utf-8")
);
if (
  typeof plugin !== "object" ||
  plugin === null ||
  !("version" in plugin) ||
  typeof plugin.version !== "string"
) {
  throw new Error("Missing Cloudflare plugin version");
}
const { entrypoint: _entrypoint, ...worker } = edgeWorker(stage);
const output = ".cloudflare/output/v1";
writeFileSync(
  `${output}/config.json`,
  JSON.stringify({
    producer: { name: "@cloudflare/vite-plugin", version: plugin.version },
    buildContext: { isPreview: false, mode: stage },
  })
);
writeFileSync(
  `${output}/workers/default/worker.config.json`,
  JSON.stringify({
    ...worker,
    manifest: { type: "partial", mainModule: "index.js", modules: {} },
  })
);
