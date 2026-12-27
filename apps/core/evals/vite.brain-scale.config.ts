import { statfsSync } from "node:fs";
import { tmpdir } from "node:os";

import { coreProject } from "../vite.config.ts";

// The Brain's recall at scale (test/brain-scale.test.ts) over the
// whole ladder, on request only: CI runs it at its own two small sizes. Run
// it alone, from the repository root, with nothing else heavy beside it:
//
//   vp -C apps/core test -c evals/vite.brain-scale.config.ts --maxWorkers=1
//
// and up to a size of the ladder only:
//
//   BRAIN_SCALE_MAX=100000 vp -C apps/core test -c evals/vite.brain-scale.config.ts --maxWorkers=1
//
// Each size prints a `BRAIN_SCALE` JSON line: grep for it. The store lives
// in the test runtime's temporary directory (a `miniflare-*` folder in
// TMPDIR), removed when the run ends; set TMPDIR to put it on another disk.
// Locally only, with synthetic vectors: it says nothing of a hosted store's
// limits (128 MB of memory, 10 GB of SQLite) but what `databaseBytes` shows.

/** The sizes, in chunks the store holds. */
const ladder = [1000, 10_000, 100_000, 300_000, 1_000_000];

const max = Number(process.env.BRAIN_SCALE_MAX ?? ladder.at(-1));
const sizes = ladder.filter((size) => size <= max);

/**
 * Disk a chunk takes, the store's database and its sources' files, with
 * room: at a million chunks the run's temporary directory held 2.4 KB a
 * chunk at most (the database 1.7 KB).
 */
const bytesPerChunk = 4 * 1024;

const needed = Math.max(...sizes) * bytesPerChunk;
const { bavail, bsize } = statfsSync(tmpdir());
if (bavail * bsize < needed) {
  throw new Error(
    `The run needs ${Math.ceil(needed / 1e9)} GB free in ${tmpdir()}: lower BRAIN_SCALE_MAX or set TMPDIR to a disk with room.`
  );
}

/** Minutes the run may take before Vitest stops it: the ladder took 8. */
const maxMinutes = 60;

export default coreProject(
  {
    name: "@grasp-os/core:brain-scale",
    include: ["test/brain-scale.test.ts"],
    testTimeout: maxMinutes * 60 * 1000,
  },
  { bindings: { BRAIN_SCALE: { sizes } } }
);
