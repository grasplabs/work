/**
 * The supervisor as a program, as on-prem runs it beside core: says where it
 * listens, and stops its processes on SIGTERM and SIGINT.
 */
import { parseArgs } from "node:util";

import { nativeWorkerd } from "./host-files.ts";
import { startSandboxSupervisor } from "./supervisor.ts";
import type { SandboxSupervisor } from "./supervisor.ts";

const wholeNumber = /^\d+$/u;

// Only these options, refused otherwise by name: its workerd command line
// is fixed, so nothing (`--verbose` included, which makes workerd print
// an isolate's uncaught errors) brings an isolate's output to its logs.
let parsed;
try {
  parsed = parseArgs({
    strict: true,
    allowPositionals: false,
    options: {
      workerd: { type: "string", default: nativeWorkerd },
      parent: { type: "string" },
      processes: { type: "string" },
      "packages-url": { type: "string" },
      "builder-dir": { type: "string", default: "/var/lib/grasp-builder" },
    },
  });
} catch (error) {
  process.stderr.write(
    `${JSON.stringify({
      event: "sandbox.failed_to_start",
      error: `${String(error)} The supervisor takes only --workerd, --parent, --processes, --packages-url and --builder-dir: its workerd command line is fixed.`,
    })}\n`
  );
  process.exit(1);
}
const { values } = parsed;
// Digits only: "1e1", "0x2" or " 2" are refused, not read as numbers.
const given = values.processes;
let processes: number | undefined;
if (given !== undefined) {
  processes = wholeNumber.test(given) ? Number(given) : Number.NaN;
}
let supervisor: SandboxSupervisor;
try {
  supervisor = await startSandboxSupervisor({
    workerd: values.workerd,
    ...(values.parent === undefined ? {} : { parent: values.parent }),
    ...(processes === undefined ? {} : { processes }),
    ...(values["packages-url"] === undefined
      ? {}
      : { packagesUrl: values["packages-url"] }),
    builderDir: values["builder-dir"],
  });
} catch (error) {
  process.stderr.write(
    `${JSON.stringify({ event: "sandbox.failed_to_start", error: String(error) })}\n`
  );
  process.exit(1);
}
process.stderr.write(
  `${JSON.stringify({ event: "sandbox.listening", socket: supervisor.socket, builderSocket: supervisor.builderSocket })}\n`
);
const shutdown = async (signal: string): Promise<void> => {
  await supervisor.stop();
  process.stderr.write(
    `${JSON.stringify({ event: "sandbox.stopped", signal })}\n`
  );
  process.exit(0);
};
process.once("SIGTERM", () => {
  void shutdown("SIGTERM");
});
process.once("SIGINT", () => {
  void shutdown("SIGINT");
});
