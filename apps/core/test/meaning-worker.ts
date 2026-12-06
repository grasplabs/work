// The Worker core's test of recall by meaning runs (vite.brain-meaning
// .config.ts): core's test Worker (core-worker.ts), with the embed package's breakable
// embedder of its int8 test model beside it, which that project binds as
// EMBEDDER, so a test can break the question embedder as an outage would.
// oxlint-disable-next-line oxc/no-barrel-file -- every class core's Worker exports, as wrangler.jsonc names them
export * from "./core-worker.ts";
export { default } from "./core-worker.ts";
// Named too, as core-worker.ts names it.
export { ConnectionBinding } from "./core-worker.ts";
export { BreakableEmbedder } from "../../../packages/embed/test/test-models.ts";
