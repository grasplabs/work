// The Worker core's tests run: core as deployed, but with the Brain's work
// held (brain-held.ts). Its clock runs every task but the ones that work
// the Brain's data, and a store's own alarm only sets itself again unless
// a test is running the Brain's work (brain-worked.ts `brainWorkedNow`),
// which then runs those tasks and alarms itself. So no test sees what
// recall finds change with when a minute happened to start.
// oxlint-disable max-classes-per-file -- one line per class, each a shell (src/platform/lazy-object.ts)
import { lazyObject } from "../src/platform/lazy-object.ts";
import { brainStoreShell } from "./held-objects.ts";

// oxlint-disable-next-line oxc/no-barrel-file -- every class core's Worker exports, as wrangler.jsonc names them
export * from "../src/index.ts";
export { default } from "../src/index.ts";
// Named too: the test pool finds the Worker's entrypoints (as `exports`
// reaches them) by the names its main module exports, which `export *`
// doesn't list.
export { ConnectionBinding } from "../src/index.ts";

export class Clock extends lazyObject(
  async () => await import("./held-objects.ts"),
  "Clock"
) {}
export class BrainStore extends brainStoreShell() {}
// The embed package's breakable embedder of its int8 test model, bound as
// BREAKABLE_EMBEDDER (vite.config.ts): recall by meaning's test puts it in
// EMBEDDER's place to break the question embedder as an outage would
// (brain-meaning.test.ts).
export class BreakableEmbedder extends lazyObject(
  async () => await import("../../../packages/embed/test/test-models.ts"),
  "BreakableEmbedder"
) {}
