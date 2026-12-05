import { coreProject, pageTests } from "./vite.config.ts";

export default coreProject({
  name: "@grasp-os/core:pages",
  include: pageTests,
  // Each file in a workerd of its own, four at a time. Local workerd never
  // unloads an isolate the Worker Loader keeps under a name (workerd#8469),
  // and a page file starts dozens (an App's server code, one per App,
  // version and kind: release-runner.ts), so a runtime that served file
  // after file held them all: thirty of these files froze a 15.6 GiB CI
  // runner, workerd at 10 to 12 GiB across six runtimes (December 2026). A
  // file's runtime now dies with it, so a shard holds at most its four
  // files' memory at once, whatever it ran before, and never six of the
  // heaviest. One file alone peaked at 1.1 GB (median) to 3.7 GB of macOS
  // footprint, about 8 MB of it per kept isolate; the twenty that keep the
  // most peaked at 9.4 GB four at a time, the two heaviest overlapping, in
  // 256 s (six at a time: 9.3 GB, 267 s). Each file pays its runtime's
  // start, about 6 s. scripts/test-shards.ts reads `maxWorkers` for how
  // many files it counts at once.
  isolate: true,
  maxWorkers: 4,
  // Projects run in groups, lowest first: this one after all the others.
  sequence: { groupOrder: 1 },
});
