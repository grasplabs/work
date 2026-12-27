/**
 * The sandbox host (apps/core/src/on-prem/sandbox-host.ts) as each workerd
 * process serves it: its modules, read from their source in this
 * repository, and the one config that names all it may reach.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";

const repo = path.join(import.meta.dirname, "../../..");
const hostSource = path.join(repo, "apps/core/src/on-prem/sandbox-host.ts");
const sessionSource = path.join(
  repo,
  "apps/core/src/on-prem/sandbox-session.ts"
);
const settingsSource = path.join(
  repo,
  "apps/core/src/on-prem/sandbox-settings.ts"
);
const capabilitySource = path.join(
  repo,
  "apps/core/src/on-prem/sandbox-capability.ts"
);
const quietSource = path.join(repo, "packages/shared/src/quiet-isolate.ts");
const callLimitsSource = path.join(
  repo,
  "apps/core/src/sandbox/call-limits.ts"
);
const headersSource = path.join(repo, "apps/core/src/sandbox/headers.ts");
/** capnweb, as workerd loads it: one module importing only the runtime's. */
const capnwebSource = path.join(
  import.meta.dirname,
  "../node_modules/capnweb/dist/index-workers.js"
);

/**
 * The workerd binary itself, not the npm shim in front of it, so killing a
 * process's group kills workerd and nothing is left behind.
 */
export const nativeWorkerd = path.join(
  import.meta.dirname,
  "../node_modules/workerd/bin/workerd"
);

/** The sandbox host's config: one Worker with a Loader, its socket given at start. */
const hostConfig = `using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "sandbox", worker = .sandbox),
    # The process's own folder, read-only: the package files the
    # supervisor linked into it for its call (--directory-path).
    (name = "files", disk = (path = "files", writable = false)),
  ],
  # Each process's own Unix socket is given at start (--socket-addr).
  sockets = [(name = "http", address = "unix:sandbox.sock", http = (), service = "sandbox")],
);

const sandbox :Workerd.Worker = (
  modules = [
    # Named by their paths in apps/core/src, as they import each other.
    (name = "on-prem/sandbox-host.js", esModule = embed "sandbox-host.js"),
    (name = "on-prem/sandbox-session.ts", esModule = embed "sandbox-session.js"),
    (name = "on-prem/sandbox-capability.ts", esModule = embed "sandbox-capability.js"),
    (name = "on-prem/sandbox-settings.ts", esModule = embed "sandbox-settings.js"),
    (name = "sandbox/call-limits.ts", esModule = embed "call-limits.js"),
    (name = "sandbox/headers.ts", esModule = embed "sandbox-headers.js"),
    # workerd resolves a bare specifier beside its importer: capnweb, and
    # the quiet module from @grasp-os/shared (packages/shared/src).
    (name = "on-prem/capnweb", esModule = embed "capnweb.js"),
    (name = "on-prem/@grasp-os/shared/quiet-isolate", esModule = embed "quiet-isolate.js"),
  ],
  compatibilityDate = "2026-09-15",
  # A Loader, and its own folder of its call's package files, read-only:
  # no storage, no secrets, nothing more for escaped code.
  bindings = [
    (name = "LOADER", workerLoader = ()),
    (name = "FILES", service = "files"),
  ],
);
`;

/**
 * Writes the sandbox host's modules and config into `dir` and answers the
 * config's path. Its modules import only each other, capnweb and the
 * runtime's own, so stripping their types is all the build they need.
 */
export const writeSandboxHost = (dir: string): string => {
  writeFileSync(
    path.join(dir, "sandbox-host.js"),
    stripTypeScriptTypes(readFileSync(hostSource, "utf-8"))
  );
  writeFileSync(
    path.join(dir, "sandbox-session.js"),
    stripTypeScriptTypes(readFileSync(sessionSource, "utf-8"))
  );
  writeFileSync(
    path.join(dir, "sandbox-capability.js"),
    stripTypeScriptTypes(readFileSync(capabilitySource, "utf-8"))
  );
  writeFileSync(
    path.join(dir, "sandbox-settings.js"),
    stripTypeScriptTypes(readFileSync(settingsSource, "utf-8"))
  );
  writeFileSync(
    path.join(dir, "quiet-isolate.js"),
    stripTypeScriptTypes(readFileSync(quietSource, "utf-8"))
  );
  writeFileSync(
    path.join(dir, "call-limits.js"),
    stripTypeScriptTypes(readFileSync(callLimitsSource, "utf-8"))
  );
  writeFileSync(
    path.join(dir, "sandbox-headers.js"),
    stripTypeScriptTypes(readFileSync(headersSource, "utf-8"))
  );
  writeFileSync(path.join(dir, "capnweb.js"), readFileSync(capnwebSource));
  const config = path.join(dir, "sandbox-host.capnp");
  writeFileSync(config, hostConfig);
  return config;
};
