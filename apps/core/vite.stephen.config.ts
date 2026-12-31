import { coreProject } from "./vite.config.ts";

// Stephen's eval (test/stephen-eval*.test.ts, GRA-720, and on Google
// Workspace, test/stephen-eval-google*.test.ts, each in parts, a file
// each: test/stephen-eval-parts.ts) in a group of its own: its one run
// asks its cases one at a time, each a whole turn through the Workspace object,
// connect and the gateway, and beside a shard's other heavy core files it
// would crowd them and they it. Projects run in groups, lowest first: this
// one after all the others, and in CI on a shard of its own
// (scripts/test-runs/test-shards.ts).
// No meaning hit of the test model reaches Stephen's cases: his chats hold
// no `brain` grant, so none recalls core's Brain. The replies of Souls
// (test/stephen-eval-souls.test.ts) do rest on it: few enough facts that
// nothing is left out for a hit by chance.
export default coreProject({
  name: "@grasp-os/core:stephen",
  // Every one of them, as the root config's core project leaves out.
  include: ["test/stephen-eval*.test.ts"],
  sequence: { groupOrder: 4 },
});
