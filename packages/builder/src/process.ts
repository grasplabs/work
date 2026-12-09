/**
 * A build's own process (server.ts starts one per request, bounds its
 * time, its heap and Rolldown's threads): reads its task on standard
 * input, builds it (build.ts), writing its files to the build's folder,
 * and prints its answer, one line of JSON, which the server streams the
 * files after.
 */
import { writeFileSync } from "node:fs";
import { text as textFrom } from "node:stream/consumers";

import { buildTaskSchema, builtFor } from "./build.ts";

// The first the kernel kills when the machine runs out of memory, never
// the server that answers for it (main.ts). Raising it takes no right.
try {
  writeFileSync("/proc/self/oom_score_adj", "1000");
} catch {
  // Not Linux.
}

const task = buildTaskSchema.parse(JSON.parse(await textFrom(process.stdin)));
const answer = await builtFor(task);

// Done once its answer is out: nothing left running can turn the answer
// into a stopped process.
process.stdout.write(`${JSON.stringify(answer)}\n`, () => {
  process.exit(0);
});
