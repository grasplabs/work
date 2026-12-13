/// <reference types="node" />

import { readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import { edgeWorker } from "./cloudflare.config.ts";

// The job holding the public account's credential only deploys code from
// the artifact. Reconstruct both configs from this checkout so an artifact
// cannot change the hostname, account bindings or target Worker.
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
const expected = {
  "config.json": {
    producer: { name: "@cloudflare/vite-plugin", version: plugin.version },
    buildContext: { isPreview: false, mode: stage },
  },
  "workers/default/worker.config.json": {
    ...worker,
    manifest: { type: "partial", mainModule: "index.js", modules: {} },
  },
};
for (const [file, config] of Object.entries(expected)) {
  const built: unknown = JSON.parse(readFileSync(`${output}/${file}`, "utf-8"));
  if (!isDeepStrictEqual(built, config)) {
    throw new Error(
      `${file} differs from the expected ${stage} Research proxy build`
    );
  }
}
for (const [file, config] of Object.entries(expected)) {
  writeFileSync(`${output}/${file}`, JSON.stringify(config));
}
