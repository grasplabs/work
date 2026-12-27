/**
 * The deployer as Cloudflare's cf CLI deploys it: built with Vite for a
 * stage (`vp build --mode staging` or `--mode production`, the mode this
 * reads) in a job without secrets, then that build deployed with what
 * only the deploy looks up filled in (scripts/deploy/cf-deploy.ts, in
 * deploy-platform). Its bindings and settings come from wrangler.jsonc,
 * through `cfWorker` (scripts/deploy/cf-worker.ts).
 */
import { readFileSync } from "node:fs";

import { defineConfig } from "cf/config";

import { cfWorker } from "../../scripts/deploy/cf-worker.ts";

export default defineConfig((ctx) => ({
  worker: cfWorker(
    readFileSync(new URL("wrangler.jsonc", import.meta.url), "utf-8"),
    // The names module's stages: staging by its mode, else production.
    ctx.mode === "staging" ? "staging" : "production"
  ),
}));
