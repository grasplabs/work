/// <reference types="node" />

import { readFileSync } from "node:fs";
import { URL } from "node:url";

import { defineConfig } from "cf/config";

import { cfWorker } from "../../scripts/deploy/cf-worker.ts";

export default defineConfig((ctx) => ({
  worker: cfWorker(
    readFileSync(new URL("wrangler.jsonc", import.meta.url), "utf-8"),
    // The names module's stages: staging by its mode, else production.
    ctx.mode === "staging" ? "staging" : "production"
  ),
}));
