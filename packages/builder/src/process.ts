/**
 * A build's own process (server.ts starts one per request, bounds its
 * time, its heap and Rolldown's threads): reads its task on standard
 * input, builds it (build.ts) and prints its answer, one line of JSON.
 */
import { writeFileSync } from "node:fs";
import { text as textFrom } from "node:stream/consumers";

import { entryPackage, tooLargeSentence } from "@grasp-os/shared/packages";

import { asciiJson } from "./ascii-json.ts";
import { buildTaskSchema, builtFor } from "./build.ts";
import { tooLargeToBuild } from "./settings.ts";

// The first the kernel kills when the machine runs out of memory, never
// the server that answers for it (main.ts). Raising it takes no right.
try {
  writeFileSync("/proc/self/oom_score_adj", "1000");
} catch {
  // Not Linux.
}

const task = buildTaskSchema.parse(JSON.parse(await textFrom(process.stdin)));
const answer = await builtFor(task);

let line = asciiJson(answer);
// The whole answer, modules and refusals together, at most what core
// takes of one: past it, each entry asked for is refused as too large,
// naming its package, the same every time; types past theirs, too large.
if (line.length > task.limits.outputBytes) {
  const { request } = task;
  const asked =
    request.kind === "build"
      ? Object.keys(request.imports).filter((entry) =>
          request.lock.entries.includes(entry)
        )
      : [];
  line = asciiJson({
    ...(asked.length === 0
      ? { status: 422, body: { refusal: tooLargeToBuild } }
      : {
          status: 200,
          body: {
            ok: true,
            modules: {},
            chunks: {},
            refused: Object.fromEntries(
              asked.map((entry) => [
                entry,
                [tooLargeSentence(entryPackage(entry), asked.length === 1)],
              ])
            ),
            commonJs: [],
          },
        }),
    outcome: "too large",
    why: "answer",
    downloads: answer.downloads,
  });
}
// Done once its answer is out: nothing left running can turn the answer
// into a stopped process.
process.stdout.write(`${line}\n`, () => {
  process.exit(0);
});
