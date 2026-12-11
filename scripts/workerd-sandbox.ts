/**
 * The on-prem profile's sandbox: the supervisor core's `SANDBOX_HOST`
 * binding reaches, which runs untrusted isolates in workerd processes of
 * their own and kills the one whose call runs too long, uses too much
 * memory, or is abandoned.
 *
 * Plain workerd enforces no Loader `limits.cpuMs`, has no watchdog, and
 * runs a process's requests on one thread: a busy loop in an isolate holds
 * every Worker in its process, timers included, until it ends. So the bound
 * comes from outside: this supervisor serves the sandbox host
 * (apps/core/src/on-prem/sandbox-host.ts) in a pool of workerd processes
 * and hands each call to an idle one, one call per process, so a kill ends
 * only that call. Core's own platform programs (the compiler, the type
 * checker, Ultracite: `programHeader`) and an App release's functions
 * (`releaseHeader`) are the exceptions, as hosted keeps them warm: a
 * process that ran a program's or a release's call as asked is kept,
 * holding it loaded, for that program's or that owner's release's next
 * call alone, one at a time.
 * Threat model, and how each is closed:
 *
 * - A call never returns (a busy loop). At its deadline the supervisor
 *   answers for the App's code ("ran past its time"), kills the process's
 *   whole group (`SIGKILL`) and starts another.
 * - A call allocates without end. Its process's resident memory is read
 *   while it runs; past `memoryLimitBytes` it's killed and the App refused.
 *   Core's own platform code (the page compiler, the connector builder)
 *   may ask for more, up to `maxMemoryLimitBytes`, never App code: only
 *   a top-level session of an owner in `platformOwners` may ask, and only
 *   core reaches this supervisor.
 *   Should V8 reach its own heap limit first, it aborts the process: a
 *   process that dies during its one call is refused as the App's too,
 *   never an outage it could fake. Ended by itself (its exit status or
 *   V8's abort says so) with V8's line that its heap reached its limit,
 *   it is the call's memory, which only the call reaches. Otherwise it is
 *   `crashed`, which load can cause, so core doesn't keep it as the
 *   input's verdict: killed from outside (SIGKILL from the kernel's OOM
 *   killer, which a full cgroup sends to whichever process it picks), or
 *   an abort that isn't the heap's (V8 refused memory under strict
 *   overcommit, workerd out of file descriptors). Only workerd writes
 *   that line: the isolates are silenced (below).
 * - Someone local bypasses the supervisor, or floods it. The supervisor and
 *   every process listen only on Unix sockets in a directory it creates
 *   with mode 0700: no TCP port, nothing another user can reach. Calls in
 *   flight, connections, waiting, bodies and answers are all bounded.
 * - The caller gives up (core's own backstop, or it went away). The call's
 *   process is killed as at a deadline, and a call still waiting for one is
 *   dropped; a call waits at most the time core gives it, then is refused.
 * - Starting workerd fails (missing, not executable, out of processes or
 *   descriptors). The failure is logged and retried with growing delays;
 *   nothing is killed without the process's own positive ID.
 * - A program's process carries something of one call into the next, or
 *   into untrusted code. Only a top-level session of a platform owner may
 *   name a program (`programHeader`), whose key names the program and its
 *   code's hash; its process serves that key's calls alone, never App code
 *   and never another program, which always get a fresh process. A call
 *   that core didn't say was over (`POST /end/<id>`, sent once it has the
 *   answer: a stop, a crash, core gone or giving up) takes the process
 *   with it. It is replaced after `programMaxCalls`, once a call
 *   left it past `programMaxRssBytes`, or after `programIdleMs` idle; one
 *   process per key. A kept process holds one of the pool's places until
 *   it is gone, and an idle one gives it up, oldest first, the moment a
 *   call needs a place and none is free: calls running and processes kept
 *   together never pass the pool's places. Between two calls of one key it
 *   keeps the program's own module state, as a warm isolate on Cloudflare
 *   does, which keeps nothing of an App's input (apps/core/src/
 *   platform-sandbox.ts, `programKey`).
 * - An App's process carries something of one call into another App's,
 *   another kind's or another release's call. A top-level session may
 *   name the App release whose function it runs (`releaseHeader`): core's
 *   key of the isolate Cloudflare would keep warm for it (its App, what it
 *   runs for, its server code's and core's modules' hashes:
 *   apps/core/src/release-runner.ts `releaseKeyOf`). The supervisor keeps
 *   its process for that key bound to the session's owner (`releaseOf`),
 *   so it serves that owner's release's calls alone, as a program's does
 *   (above), never another's, a program's or a child session's, which
 *   always get a fresh process. Between two calls it keeps the App's
 *   module state, as the warm isolate does on Cloudflare: what crosses is
 *   what crosses there (apps/core/src/release-runner.ts). It goes, never
 *   to serve again, once a call on it crashed, passed a bound or was given
 *   up on, or core didn't say it was over; after `releaseMaxCalls`, once
 *   a call left it past `releaseMaxRssBytes`, after `releaseIdleMs` idle,
 *   and at once should what a call left running use more than
 *   `releaseIdleCpuMs` of CPU time, or more memory than a call may, while
 *   it waits (`#watchIdle`), where no call's bounds watch it. It holds a
 *   place of the pool as a program's process does, given up for a call
 *   that needs one, oldest first.
 * - The supervisor goes away. Its processes are killed on its exit, and on
 *   SIGTERM or SIGINT when run on its own (`node scripts/workerd-sandbox.ts`).
 *   A SIGKILL can't be caught: the on-prem packaging runs the supervisor
 *   and its processes in one cgroup, which also bounds their memory
 *   together (GRA-367). `RLIMIT_AS` can't stand in for it: V8 reserves far
 *   more address space than it uses, and macOS doesn't enforce it.
 *
 * - An isolate prints what it holds (a record, a caller's input) to the
 *   deployment's logs, which its processes' output shares. The sandbox
 *   host silences every isolate it loads (packages/shared/src/
 *   quiet-isolate.ts), as Cloudflare drops their output; and this
 *   supervisor starts workerd one way only, never `--verbose`, refusing
 *   any option of its own it doesn't know.
 *
 * Every answer meant for the App's code is a 200 with a well-formed body:
 * any other status (its own refusals, a proxy's 504) is the sandbox being
 * unavailable to core (apps/core/src/sandboxed.ts), never the App's fault.
 *
 * It serves core's package builder too (packages/builder, core's
 * `PACKAGE_BUILDER`), on a socket of its own in the same directory
 * (`builderSocket`), each build a Node process of its own in a folder
 * of `--builder-dir` (`/var/lib/grasp-builder` by default: on a disk, as
 * a build may write about 2.8 GiB), its packages fetched from npm's
 * registry or, air-gapped, the mirror `--packages-url` names. It runs
 * Grasp's code alone, never an App's: what it bounds is its own
 * (packages/builder/src/server.ts: its builds' bytes and time, its
 * waiting room, a build whose asker went); its socket is held to the
 * same timeouts as the sandbox's, and stopping stops its build under way
 * before its folder goes, as this process ending kills it, as it kills
 * the pool's workerd.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { on, once, setMaxListeners } from "node:events";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { Stats } from "node:fs";
import {
  createServer,
  IncomingMessage,
  request as httpRequest,
} from "node:http";
import type { Server, ServerResponse } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { connect } from "node:net";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import { z } from "zod";

import {
  sandboxCallIdHeader,
  sandboxCpuHeader,
  sandboxDeadlineHeader,
  sandboxMemoryHeader,
  sandboxOwnerHeader,
  sandboxParentHeader,
  sandboxProgramHeader,
  sandboxReleaseHeader,
  sandboxSubOwnerHeader,
  sandboxUnstartedHeader,
  sandboxVerdictHeader,
  sandboxWaitHeader,
} from "../apps/core/src/sandbox-headers.ts";
import { npmRegistry, serveBuilder } from "../packages/builder/src/serve.ts";
import type { ServedBuilder } from "../packages/builder/src/serve.ts";
import { builderLimits } from "../packages/builder/src/settings.ts";
import { maxFileBytes, PackageStore, sha256Pattern } from "./sandbox-store.ts";
import {
  checkUsageProbe,
  defaultUsageProbe,
  processUsage,
  watchUsage,
} from "./workerd-sandbox-usage.ts";
import type { UsageProbe } from "./workerd-sandbox-usage.ts";

const repo = path.join(import.meta.dirname, "..");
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
const callLimitsSource = path.join(repo, "apps/core/src/call-limits.ts");
const headersSource = path.join(repo, "apps/core/src/sandbox-headers.ts");
/** capnweb, as workerd loads it: one module importing only the runtime's. */
const capnwebSource = path.join(
  repo,
  "node_modules/capnweb/dist/index-workers.js"
);

/**
 * The workerd binary itself, not the npm shim in front of it, so killing a
 * process's group kills workerd and nothing is left behind.
 */
export const nativeWorkerd = path.join(
  repo,
  "node_modules/workerd/bin/workerd"
);

// The headers core speaks in, as core names them (apps/core/src/sandbox-headers.ts).
export const deadlineHeader = sandboxDeadlineHeader;
export const waitHeader = sandboxWaitHeader;
export const cpuHeader = sandboxCpuHeader;
export const memoryHeader = sandboxMemoryHeader;
export const callIdHeader = sandboxCallIdHeader;
export const ownerHeader = sandboxOwnerHeader;
export const subOwnerHeader = sandboxSubOwnerHeader;
export const parentHeader = sandboxParentHeader;
export const programHeader = sandboxProgramHeader;
export const releaseHeader = sandboxReleaseHeader;
export const verdictHeader = sandboxVerdictHeader;

/** Sent with a refusal of a call before it started (`sandboxUnstartedHeader`). */
const unstarted = { [sandboxUnstartedHeader]: "1" };

/** What the supervisor is told; every field but `workerd` has a default. */
export interface SandboxSupervisorOptions {
  /** The workerd binary: {@link nativeWorkerd} for this repo's. */
  workerd: string;
  /** Where to make the supervisor's private directory; the OS's temporary one by default. */
  parent?: string;
  /** How many workerd processes serve calls, one call each at a time. */
  processes?: number;
  /**
   * How many sessions one owner (an App, a person's Code Mode) may hold at
   * once: half the pool, rounded up, by default, so no one owner can take
   * every process while it waits.
   */
  maxPerOwner?: number;
  /**
   * How many of an owner's places one of its sub-owners (an App, for the
   * builder's owner) may hold at once, and how many of its sessions may
   * wait: half the owner's share, rounded down, at least one, by default,
   * so one App's builds leave the rest of the builder's share to others.
   */
  maxPerSubOwner?: number;
  /** The longest deadline a call may ask for. */
  maxDeadlineMs?: number;
  /** The longest a call may wait for a free process, whatever it asks for. */
  maxWaitMs?: number;
  /** How many calls may wait for a free process; more are refused unread. */
  maxWaiting?: number;
  /** The largest call accepted, in bytes. */
  maxCallBytes?: number;
  /** The largest answer passed on, in bytes; past it, the App's code is refused. */
  maxAnswerBytes?: number;
  /** The most resident memory a process may use during a call. */
  memoryLimitBytes?: number;
  /**
   * The most a session may ask for (`memoryHeader`): core's platform code
   * (the page compiler, the connector builder) needs more than App code.
   */
  maxMemoryLimitBytes?: number;
  /**
   * The owners whose sessions may ask for more memory: core's platform
   * code, `platform:builder` by default. Any other owner's ask, or a child
   * session's, is ignored: it gets `memoryLimitBytes`.
   */
  platformOwners?: readonly string[];
  /** How often a busy process's memory is read. */
  memoryPollMs?: number;
  /** Where processes' memory and CPU time are read: `/proc` on Linux, `/bin/ps` on macOS. */
  usageProbe?: UsageProbe;
  /** How long a process may take to start. */
  startupMs?: number;
  /**
   * How many calls a program's process serves before it is replaced. This
   * and the two below hold everywhere at their defaults; tests set them
   * lower to see each replacement (the command line takes none of them).
   */
  programMaxCalls?: number;
  /**
   * The resident memory a program's process may keep between calls: past
   * it once a call ended, the process is replaced, not kept.
   */
  programMaxRssBytes?: number;
  /** How long a program's process is kept with no call before it goes. */
  programIdleMs?: number;
  /**
   * How many calls an App release's process serves before it is replaced.
   * This and the three below hold everywhere at their defaults; tests set
   * them lower to see each replacement (the command line takes none).
   */
  releaseMaxCalls?: number;
  /**
   * The resident memory an App release's process may keep between calls:
   * past it once a call ended, the process is replaced, not kept.
   */
  releaseMaxRssBytes?: number;
  /** How long an App release's process is kept with no call before it goes. */
  releaseIdleMs?: number;
  /**
   * The CPU time an App release's process may use while kept with no call
   * (what a call left running): past it, or past `memoryLimitBytes`, it
   * goes at once.
   */
  releaseIdleCpuMs?: number;
  /** Where the supervisor says what it did: one JSON line each, by default to stderr. */
  log?: (event: Record<string, unknown>) => void;
  /** Where the package builder fetches packages: npm's registry by default, or a mirror. */
  packagesUrl?: string;
  /**
   * The folder on disk the package builder builds in (`--builder-dir`,
   * `/var/lib/grasp-builder` when run on its own): a build's packages
   * take up to about 2.8 GiB there (packages/builder's settings.ts), so a
   * disk, never a temporary folder in memory. A folder of its own in the
   * supervisor's by default, for its tests.
   */
  builderDir?: string;
}

/** What the supervisor has done, for its tests and logs. */
export interface SandboxStats {
  deadlines: number;
  memory: number;
  cpu: number;
  crashed: number;
  abandoned: number;
  waiting: number;
  inFlight: number;
  /** Sessions waiting for their owner's room. */
  waitingForOwners: number;
  /** Owners' places held now, by sessions waiting, running or dying. */
  ownerPlaces: number;
  /** Of those, the places held by sessions of a sub-owner. */
  subOwnerPlaces: number;
  /** Child sessions running, and those waiting for their parent's place. */
  children: number;
  waitingForParents: number;
  /** Processes holding a platform program loaded, idle between its calls. */
  programProcesses: number;
  /** Processes holding an App release loaded, idle between its calls. */
  releaseProcesses: number;
  /** The package files kept (sandbox-store.ts): how many, their bytes, how many in use, how many taken in. */
  store: { files: number; bytes: number; inUse: number; received: number };
}

/** A running supervisor. */
export interface SandboxSupervisor {
  /** Its private directory, mode 0700. */
  dir: string;
  /** The Unix socket it answers on: `POST /call`, `GET /health`. */
  socket: string;
  /** The Unix socket the package builder answers on (packages/builder/src/serve.ts). */
  builderSocket: string;
  /** The process IDs serving calls now. */
  pids: () => number[];
  stats: () => SandboxStats;
  stop: () => Promise<void>;
}

const MIB = 1024 * 1024;

/**
 * The largest App manifest's text, in UTF-8 bytes (`appManifestMaxBytes`
 * in @grasp-os/shared/app-limits). In the answer's JSON a manifest's text
 * is a string, where escaping at most doubles a byte (`"` and `\`): a valid
 * manifest's JSON text has no raw control characters.
 */
const manifestMaxBytes = 4 * MIB;

/** The owners whose sessions may ask for more memory: core's builds. */
const defaultPlatformOwners: readonly string[] = ["platform:builder"];

const defaults = {
  // One call per process: a session waiting on core holds its process,
  // which costs no CPU, so the pool is sized for the sessions that may
  // wait at once, not for the CPU (GRA-367 sizes it per deployment).
  processes: 4,
  maxDeadlineMs: 30_000,
  /**
   * The longest a session may last in wall-clock time, whatever it asks
   * for: a workflow activation waits on model and connector calls, which
   * cost the App no CPU time.
   */
  maxSessionMs: 15 * 60_000,
  /**
   * The most CPU time a session may ask for: a compiler call's 60 s
   * (`compilerTaskCpuMs`), the most any asks; a workflow step asks 30 s.
   */
  maxCpuMs: 60_000,
  maxWaitMs: 5000,
  maxWaiting: 32,
  // An App's source is at most a million characters (`appLimits`), built
  // with its generated modules and the SDK's (half a megabyte): well under.
  maxCallBytes: 16 * MIB,
  maxAnswerBytes: 2 * manifestMaxBytes + 64 * 1024,
  // A Cloudflare isolate may use 128 MB; workerd itself takes about 40.
  memoryLimitBytes: 256 * MIB,
  /**
   * The page compiler type-checks with TypeScript, which on plain
   * workerd (no heap limit to collect against) grows well past what
   * Cloudflare's 128 MB isolate holds it to: about 400 MB for one page.
   * The builder's owner holds half the pool by default, so with four
   * processes, builds may hold up to 2 GiB together, beside App code's
   * 256 MiB each: 2.5 GiB. A process kept loaded for a platform program
   * between its calls, of any release, holds one of the pool's places, at
   * most `programMaxRssBytes`, until it is gone, and gives it up when a
   * call needs a place and none is free: running calls and kept processes
   * together never pass the pool's size, four at most. Kept in the two
   * places App code would use, two of them hold up to 1 GiB where App code
   * holds 512 MiB, so at most 3 GiB with four processes (two builds and
   * two kept; four kept with nothing running hold 2 GiB): what GRA-367's
   * cgroup must leave room for. An App release's kept process takes a
   * place the same way, at most `releaseMaxRssBytes`. Beside the pool's
   * places, `processes` fresh processes always wait, unloaded
   * (`#topUp`): up to twice `processes` workerd at rest, every place kept,
   * and three times with as many child sessions running.
   */
  maxMemoryLimitBytes: 1024 * MIB,
  platformOwners: defaultPlatformOwners,
  memoryPollMs: 100,
  usageProbe: defaultUsageProbe,
  startupMs: 10_000,
  /**
   * A program's process is replaced after this many calls, as an isolate
   * Cloudflare keeps warm is recycled now and then, so nothing a long run
   * of calls grows (V8's heap, its caches) stays for good.
   */
  programMaxCalls: 100,
  /**
   * A type check holds about 400 MB at its peak (above): a process that
   * kept more than this after a call is replaced rather than kept.
   */
  programMaxRssBytes: 512 * MIB,
  /** Kept a few minutes after its last call, then let go. */
  programIdleMs: 5 * 60_000,
  /**
   * An App release's process is replaced after this many calls, as a
   * program's is: what a long run of calls grows never stays for good.
   */
  releaseMaxCalls: 100,
  /**
   * Half of what App code may use during a call (`memoryLimitBytes`): a
   * process that kept more after a call leaves its next call too little.
   */
  releaseMaxRssBytes: 128 * MIB,
  /** Kept a minute after its last call: an App in use calls again sooner. */
  releaseIdleMs: 60_000,
  /** A second of CPU time while idle: what a call's leftovers may use, no more. */
  releaseIdleCpuMs: 1000,
};

type Settings = typeof defaults & {
  workerd: string;
  parent: string;
  maxPerOwner?: number;
  maxPerSubOwner?: number;
  log: (event: Record<string, unknown>) => void;
  packagesUrl?: string;
  builderDir?: string;
};

/** How often, at least, an App release's kept process's usage is read while idle (`#watchIdle`). */
const idleWatchPollMs = 500;

/** The first and the longest wait before starting a process again after one failed to. */
const RESTART_DELAY_MS = 500;
const MAX_RESTART_DELAY_MS = 30_000;

/** How long a client may take to send a call's headers, and all of it. */
const HEADERS_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 30_000;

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
    (name = "call-limits.ts", esModule = embed "call-limits.js"),
    (name = "sandbox-headers.ts", esModule = embed "sandbox-headers.js"),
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
const writeSandboxHost = (dir: string): string => {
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

/** What workerd reports on its control descriptor once its socket listens. */
const listenEvent = z.object({
  event: z.literal("listen"),
  socket: z.literal("http"),
});

/** Whether workerd reports its socket listening on `control` before `signal`. */
const listens = async (
  control: Readable,
  signal: AbortSignal
): Promise<boolean> => {
  const lines = createInterface({ input: control });
  try {
    for await (const [line] of on(lines, "line", {
      signal,
      close: ["close"],
    })) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(line));
      } catch {
        continue;
      }
      if (listenEvent.safeParse(parsed).success) {
        return true;
      }
    }
  } catch {
    // Aborted: it took too long.
  } finally {
    lines.close();
  }
  return false;
};

/** What a workerd process wrote to its error output, as far as it was read. */
interface ProcessOutput {
  /** Whether V8 said the process's heap reached its limit. */
  heapLimit: boolean;
  /** Settles once all of it was read: the process closed it. */
  read: Promise<void>;
}

/** One workerd process serving the sandbox host. */
interface HostProcess {
  child: ChildProcess;
  pid: number;
  socket: string;
  /** Settles once it's gone, however it went. */
  exited: Promise<void>;
  gone: boolean;
  output: ProcessOutput;
  /**
   * The platform program it holds loaded, once a call of one ended well on
   * it (`programHeader`): from then on it serves that program's calls
   * alone, never another program's or untrusted code.
   */
  program?: string;
  /** How many calls it served. */
  calls: number;
  /** Its own folder, all of the disk its sandbox host reads: its call's package files. */
  folder: string;
  /** The package files linked into its folder, by SHA-256. */
  files: Set<string>;
  /** Lets it go once idle too long, while it waits for its program's next call. */
  idleTimer?: NodeJS.Timeout;
  /** Watches what an App release's kept process uses while idle, until taken or gone. */
  idleWatch?: AbortController;
}

/** Kills `pid`'s whole process group at once; never without a positive ID. */
const killGroup = (pid: number): void => {
  if (!Number.isInteger(pid) || pid <= 0) {
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Gone already.
  }
};

/** Settles once `child` is gone, whether it exited or never started. */
const exitOf = async (child: ChildProcess): Promise<void> => {
  try {
    await once(child, "exit");
  } catch {
    // It never started: `error` instead of `exit`.
  }
};

/**
 * The signals a process ends itself with: V8's abort (SIGABRT), or its
 * fatal error as a trap instruction (SIGTRAP, SIGILL).
 */
const ownSignals = new Set(["SIGABRT", "SIGTRAP", "SIGILL"]);

/** A shell's exit status for a child a signal ended: 128 + its number. */
const signalStatus = 128;
const ownSignalStatuses = new Set([
  signalStatus + 6,
  signalStatus + 5,
  signalStatus + 4,
]);

/**
 * The line workerd writes as V8 ends it at its heap limit, as
 * `workerd/jsg/setup.c++:38: fatal: V8 fatal error; location = Reached
 * heap limit; message = : allocation failed: JavaScript heap out of
 * memory`. V8 failing to get memory from the system says "process out of
 * memory" instead: the host's doing, not the heap's.
 */
const heapLimitLine =
  /fatal: V8 fatal error;.*(?:JavaScript heap out of memory|heap limit)/u;

/**
 * Reads what workerd writes to its error output, line by line, passing
 * each on to the supervisor's own (where it went before it was read
 * here), and notes V8's heap limit line among them.
 */
const watchOutput = (stream: Readable | null): ProcessOutput => {
  const output: ProcessOutput = { heapLimit: false, read: Promise.resolve() };
  if (stream === null) {
    return output;
  }
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  lines.on("line", (line) => {
    process.stderr.write(`${line}\n`);
    if (heapLimitLine.test(line)) {
      output.heapLimit = true;
    }
  });
  output.read = (async () => {
    try {
      await once(lines, "close");
    } catch {
      // Closed by an error: read as far as it went.
    }
  })();
  return output;
};

/**
 * The longest to wait, once a process is gone, for the rest of what it
 * wrote: its pipe closes as it exits, so this is only a backstop.
 */
const outputReadMs = 1000;

/**
 * What a process that died during its one call says of it. `exited` when
 * it ended itself and V8 said its heap reached its limit: workerd exits
 * with a status of its own then (status 1 on the workerd built here), or
 * V8 aborts it, either way through nothing but the call it ran, so the
 * input's doing whatever the load. `crashed` otherwise: a signal from
 * outside killed it, above all SIGKILL from the kernel's OOM killer,
 * which a full cgroup sends to whichever process it picks; or it aborted
 * for a reason of the host's, V8 refused memory under strict overcommit
 * or workerd out of file descriptors. Either is the load's doing.
 */
const deathOf = (
  child: ChildProcess,
  output: Pick<ProcessOutput, "heapLimit">
): "exited" | "crashed" => {
  const { signalCode, exitCode } = child;
  const ownEnd =
    signalCode === null
      ? exitCode !== null &&
        exitCode !== 0 &&
        (exitCode < signalStatus || ownSignalStatuses.has(exitCode))
      : ownSignals.has(signalCode);
  return ownEnd && output.heapLimit ? "exited" : "crashed";
};

/** How `host` died during its call, once what it wrote has been read. */
const hostDeathOf = async (
  host: HostProcess
): Promise<"exited" | "crashed"> => {
  await Promise.race([host.output.read, sleep(outputReadMs)]);
  return deathOf(host.child, host.output);
};

/**
 * What the App is told when its call ended its own process: as for its
 * memory, which is what V8 ends one for.
 */
const endedMessage =
  "The App's code ended its sandbox's process, as V8 does at its heap limit.";

/** For errors already handled where they're awaited. */
const ignore = (): undefined => undefined;

/** The JSON of a refusal, as the sandbox host answers a failed call. */
const refusal = (message: string): string =>
  JSON.stringify({ ok: false, message });

const send = (
  response: ServerResponse,
  status: number,
  body: string,
  headers: Record<string, string> = {}
): void => {
  if (response.headersSent || response.destroyed) {
    return;
  }
  response.writeHead(status, {
    "content-type": "application/json",
    ...headers,
  });
  response.end(body);
};

/** Bytes of a stream, or undefined past `limit` (the rest unread). */
const readBytes = async (
  stream: Readable,
  limit: number
): Promise<Buffer | undefined> => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const piece: unknown = chunk;
    if (!Buffer.isBuffer(piece)) {
      throw new TypeError("The body isn't bytes.");
    }
    size += piece.length;
    if (size > limit) {
      stream.destroy();
      return undefined;
    }
    chunks.push(piece);
  }
  return Buffer.concat(chunks);
};

/** The most an HTTP answer's head may take, in bytes. */
const MAX_HEAD_BYTES = 16 * 1024;

/**
 * The head of the HTTP answer arriving on `socket` (up to its blank line)
 * and what came after it; undefined if it closes, `signal` aborts or the
 * head is too long first.
 */
const answerHead = async (
  socket: Socket,
  signal: AbortSignal
): Promise<{ head: string; rest: Buffer } | undefined> => {
  let received = Buffer.alloc(0);
  try {
    for await (const [chunk] of on(socket, "data", {
      signal,
      close: ["close", "end"],
    })) {
      const piece: unknown = chunk;
      if (!Buffer.isBuffer(piece)) {
        return undefined;
      }
      received = Buffer.concat([received, piece]);
      const end = received.indexOf("\r\n\r\n");
      if (end !== -1) {
        socket.pause();
        return {
          head: received.subarray(0, end).toString("latin1"),
          rest: received.subarray(end + 4),
        };
      }
      if (received.length > MAX_HEAD_BYTES) {
        return undefined;
      }
    }
  } catch {
    // Aborted: the session's bounds ended it first.
  }
  return undefined;
};

/** `head` with `name: value` added as its last header, and its blank line. */
/** Settles once `signal` aborts, at once if it has already. */
const abortOf = async (signal: AbortSignal): Promise<void> => {
  if (!signal.aborted) {
    await once(signal, "abort");
  }
};

/**
 * Settles once `socket` has closed, however it closed: never rejects, as
 * `once(socket, "close")` does on the `error` before it. On Linux a
 * process that dies with bytes it never read resets its connection
 * (ECONNRESET), as a session's process V8 aborted mid-call does when core
 * sent it more meanwhile: still the session's end, to be judged as one.
 */
const closeOf = async (socket: Socket): Promise<void> => {
  const closed = new AbortController();
  socket.once("close", () => {
    closed.abort();
  });
  if (socket.closed) {
    closed.abort();
  }
  await abortOf(closed.signal);
};

/** A WebSocket frame's opcode for a close. */
const closeOpcode = 0x8;

/**
 * Watches the frames core sends on a session, as they pass, and says when
 * one is a close: core is done with the session, whether or not the sandbox
 * host ever answers the close (RFC 6455 section 5.2). Only each frame's
 * header is held; its payload is counted past.
 */
const closeFrameWatcher = (onClose: () => void) => {
  let header = Buffer.alloc(0);
  let skip = 0;
  let closed = false;
  return (chunk: Buffer): void => {
    let rest = chunk;
    while (!closed && rest.length > 0) {
      if (skip > 0) {
        const skipped = Math.min(skip, rest.length);
        skip -= skipped;
        rest = rest.subarray(skipped);
        continue;
      }
      header = Buffer.concat([header, rest]);
      rest = Buffer.alloc(0);
      if (header.length < 2) {
        return;
      }
      // oxlint-disable-next-line no-bitwise -- a frame header's bit fields
      const opcode = (header[0] ?? 0) & 0x0f;
      const second = header[1] ?? 0;
      // oxlint-disable-next-line no-bitwise -- a frame header's bit fields
      const short = second & 0x7f;
      let lengthBytes = 0;
      if (short === 126) {
        lengthBytes = 2;
      } else if (short === 127) {
        lengthBytes = 8;
      }
      // oxlint-disable-next-line no-bitwise -- a frame header's bit fields
      const maskBytes = (second & 0x80) === 0 ? 0 : 4;
      const headerBytes = 2 + lengthBytes + maskBytes;
      if (header.length < headerBytes) {
        return;
      }
      if (opcode === closeOpcode) {
        closed = true;
        onClose();
        return;
      }
      let length = short;
      if (lengthBytes === 2) {
        length = header.readUInt16BE(2);
      } else if (lengthBytes === 8) {
        length = Number(header.readBigUInt64BE(2));
      }
      // What came after this header in the same chunk is its payload, then
      // the next frame.
      rest = header.subarray(headerBytes);
      header = Buffer.alloc(0);
      skip = length;
    }
  };
};

const withHeader = (head: string, name: string, value: string): string =>
  `${head}\r\n${name}: ${value}\r\n\r\n`;

/** A header's milliseconds, at most `max`; undefined if it gives none. */
const millisOf = (
  request: IncomingMessage,
  header: string,
  max: number
): number | undefined => {
  const value = Number(request.headers[header]);
  return Number.isInteger(value) && value > 0
    ? Math.min(value, max)
    : undefined;
};

/** How a call on a process ended. */
type Ending =
  | { kind: "answered"; status: number; body: Buffer }
  | { kind: "too_large" }
  | {
      kind: "deadline" | "memory" | "exited" | "cpu" | "abandoned" | "crashed";
    }
  | { kind: "failed"; error: unknown }
  | { kind: "unreadable"; why: string };

/** Why a call's run was aborted, set before it is. */
type AbortReason = "deadline" | "memory" | "cpu" | "abandoned" | "unreadable";

/** A call's watch: aborted once a bound is passed or its caller left. */
interface Guard {
  signal: AbortSignal;
  /** Why it was aborted, if it was. */
  reason: () => AbortReason | undefined;
  /** What couldn't be read, when the reason is `unreadable`. */
  unreadable: () => string;
  stop: () => void;
}

/** A session's ending the App is blamed for, kept for core to ask. */
interface Verdict {
  verdict: "deadline" | "memory" | "cpu" | "crashed" | "ended";
  message: string;
  at: number;
}

/** How long a verdict is kept, and how many at most. */
const VERDICT_TTL_MS = 60_000;
const MAX_VERDICTS = 1024;

/** An owner as core names one: an App's ID, or `person:` and a person's. */
const ownerPattern = /^[A-Za-z0-9:_.-]{1,200}$/u;

/**
 * A sub-owner's key, under its owner: the same App's builds and its own
 * code are two owners' sub-owners, never one. The separator is outside
 * `ownerPattern`, so no two pairs share a key.
 */
const placeOf = (owner: string, subOwner: string): string =>
  `${owner} ${subOwner}`;

/** A platform program's key as core names one (`programHeader`). */
const programPattern = /^[A-Za-z0-9:_.-]{1,200}$/u;

/**
 * The program a session names (`programHeader`): undefined for none, null
 * for one it may not name, as it is no key, or the session is a child or
 * not a platform owner's.
 */
const programOf = (
  request: IncomingMessage,
  owner: string,
  parent: string | undefined,
  platformOwners: readonly string[]
): string | undefined | null => {
  const named = request.headers[programHeader];
  if (named === undefined) {
    return undefined;
  }
  return typeof named === "string" &&
    programPattern.test(named) &&
    parent === undefined &&
    platformOwners.includes(owner)
    ? named
    : null;
};

/** What every App release's kept key starts with: no program's key holds a space. */
const releasePrefix = "release ";

/**
 * The key a session names an App release by (`releaseHeader`), as the
 * supervisor keeps its process: undefined for none, null for one it may
 * not name, as it is no key or the session is a child (which runs on its
 * parent's reserve, never kept). Bound to the session's owner: the key
 * holds the owner, apart from the release by a space, outside both
 * patterns, so one owner's release is never another's, nor a program's.
 */
const releaseOf = (
  request: IncomingMessage,
  owner: string,
  parent: string | undefined
): string | undefined | null => {
  const named = request.headers[releaseHeader];
  if (named === undefined) {
    return undefined;
  }
  return typeof named === "string" &&
    programPattern.test(named) &&
    parent === undefined
    ? `${releasePrefix}${owner} ${named}`
    : null;
};

/** Whether `key`, a process's kept key, is an App release's (`releaseOf`), not a program's. */
const isRelease = (key: string): boolean => key.startsWith(releasePrefix);

/** What a kept key's events are named by: `program` or `release`. */
const keptKind = (key: string): "program" | "release" =>
  isRelease(key) ? "release" : "program";

/**
 * What a session's process is kept for, if anything (`#programs`): core's
 * own program, by its key, for a top-level session of a platform owner
 * only, never App code's (`programOf`); or the owner's App release, by its
 * key, for a top-level session that names no program (`releaseOf`). Why
 * the session is refused when it names one it may not.
 */
const keptKeyOf = (
  request: IncomingMessage,
  owner: string,
  parent: string | undefined,
  platformOwners: readonly string[]
): string | undefined | [number, string] => {
  const named = programOf(request, owner, parent, platformOwners);
  if (named === null) {
    return [
      400,
      `Only a platform owner's own session may name ${programHeader}.`,
    ];
  }
  const release = releaseOf(request, owner, parent);
  if (release === null || (release !== undefined && named !== undefined)) {
    return [
      400,
      `Only a top-level session that names no program may name ${releaseHeader}.`,
    ];
  }
  return named ?? release;
};

/**
 * The sub-owner a session names (`subOwnerHeader`): undefined for none,
 * null for one that is no owner's name.
 */
const subOwnerOf = (request: IncomingMessage): string | undefined | null => {
  const named = request.headers[subOwnerHeader];
  if (named === undefined) {
    return undefined;
  }
  return typeof named === "string" && ownerPattern.test(named) ? named : null;
};

/** One less of `key` in `counts`, forgotten at none. */
const countDown = (counts: Map<string, number>, key: string): void => {
  const left = (counts.get(key) ?? 1) - 1;
  if (left <= 0) {
    counts.delete(key);
  } else {
    counts.set(key, left);
  }
};

/** A call ID as core makes them: a random UUID. */
const callIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** The least, and the most, a process whose call broke off gets to go. */
const minExitWaitMs = 1000;
const maxExitWaitMs = 10_000;

/**
 * How long a process whose call broke off, or whose session its host
 * closed, gets to exit before it's taken as still running: what's left of
 * the call's deadline, which its caller waits for anyway, within
 * `minExitWaitMs` and `maxExitWaitMs`. A process V8 aborted at its heap
 * limit can take seconds to go (writing a core of gigabytes, on a loaded
 * machine): it's the App's crash all the same, never the sandbox failing.
 * Only a process still running past that, its connection broken, is.
 */
const exitWaitMs = (endsAt: number): number =>
  Math.min(Math.max(endsAt - Date.now(), minExitWaitMs), maxExitWaitMs);

/**
 * Waits for `host` to exit, `ms` at most, or until `until` aborts (a bound
 * of its call that ends it first). Its timer never keeps the supervisor's
 * own process running once it's stopped.
 */
const waitForExit = async (
  host: HostProcess,
  ms: number,
  until?: AbortSignal
): Promise<void> => {
  await Promise.race([
    host.exited,
    sleep(ms, undefined, { ref: false }),
    ...(until === undefined ? [] : [abortOf(until)]),
  ]);
};

/** The most bytes core's list of a call's package files may have. */
const maxListBytes = 1024 * 1024;

const sha256Schema = z.string().regex(sha256Pattern);

/** `POST /files`: the package files core means to load, to learn which the store lacks. */
const filesAsked = z.array(z.object({ sha256: sha256Schema }));

/** `POST /link/<id>`: the package files a session's next call loads. */
const filesLinked = z.array(sha256Schema);

/**
 * What the supervisor reads of a one-shot call: the package files it names.
 * Whether the rest is a call is the sandbox host's to judge.
 */
const callNaming = z.object({
  worker: z.object({ packages: filesAsked.default([]) }),
});

/** `bytes` as the JSON `schema` takes, or undefined where they aren't. */
const parsedAs = <T>(
  schema: z.ZodType<T>,
  bytes: Buffer | undefined
): T | undefined => {
  let json: unknown;
  try {
    json = JSON.parse(bytes?.toString("utf-8") ?? "");
  } catch {
    // Not JSON: nothing the schema takes.
  }
  return schema.safeParse(json).data;
};

/** A session in its owner's line: its sub-owner's place, if any, and what hands it its place. */
interface OwnerWaiter {
  readonly sub: string | undefined;
  readonly admit: () => void;
  /** Leaves the line, refused: as the pool stops. */
  readonly leave: () => void;
}

/** The pool of sandbox processes, and the calls it serves. */
class SandboxPool {
  readonly #settings: Settings;
  readonly #dir: string;
  /** The package files its calls load, by SHA-256 (sandbox-store.ts). */
  readonly store: PackageStore;
  readonly #config: string;
  readonly #live = new Set<HostProcess>();
  readonly #idle: HostProcess[] = [];
  /** Says a process went idle, to the calls waiting for one. */
  readonly #released = new EventTarget();
  #next = 0;
  #waiting = 0;
  /**
   * Calls running now: at most `processes`, which kept processes' places
   * (`#programs`) count against too. Beside them `processes` fresh ones
   * wait (`#topUp`), so the pool holds up to twice `processes` workerd at
   * rest, and three times with as many child sessions running, each on a
   * process past the pool's size.
   */
  #busy = 0;
  /** Kept processes let go whose places come free once they are gone (`#letGo`). */
  #dying = 0;
  /** Replacements being started, toward `processes` idle at all times. */
  #pending = 0;
  #inFlight = 0;
  #stopping = false;
  /** Every workerd started and not yet gone, serving or still starting. */
  readonly #spawned = new Set<number>();
  /** Starts under way, which `stop` waits for. */
  readonly #starts = new Set<Promise<HostProcess>>();
  readonly #counts = {
    deadlines: 0,
    memory: 0,
    cpu: 0,
    crashed: 0,
    abandoned: 0,
  };
  /**
   * How to end each session running now, by its call ID, and whether it is
   * ending: its process gone or going, its verdict not yet kept.
   */
  readonly #running = new Map<
    string,
    {
      cancel: () => void;
      finish: () => void;
      ending: () => boolean;
      host: HostProcess;
    }
  >();
  /** Sessions each owner holds now, waiting or running. */
  readonly #owners = new Map<string, number>();
  /** The child each parent runs now, by the parent's call ID: one each. */
  readonly #children = new Map<string, string>();
  /** Every child's call ID while it runs or waits: never a parent itself. */
  readonly #childIds = new Set<string>();
  /** Each parent's children being admitted, as how to refuse each. */
  readonly #admissions = new Map<string, Set<AbortController>>();
  /** Parents with a child waiting for their one child place, at most one each. */
  readonly #childWaiting = new Set<string>();
  /** Each owner's sessions waiting for its room, in the order they came, and all of them. */
  readonly #ownerLines = new Map<string, OwnerWaiter[]>();
  #waitingForOwners = 0;
  readonly #maxPerOwner: number;
  /**
   * How many of an owner's sessions wait in its line at most: its share's
   * part of the pool's waiting room, ⌊maxWaiting × maxPerOwner / processes⌋
   * (16 by default: 32 × 2 / 4), at least one. One owner's callers never
   * fill the whole room, so another owner's always find a turn; one past
   * it is refused at once.
   */
  readonly #maxOwnerLine: number;
  /** Places each sub-owner holds, and its sessions waiting, by `placeOf`. */
  readonly #subOwners = new Map<string, number>();
  readonly #subOwnerWaiters = new Map<string, number>();
  readonly #maxPerSubOwner: number;
  /** Verdicts on sessions, by call ID, oldest first. */
  readonly #verdicts = new Map<string, Verdict>();
  /**
   * The process holding each platform program loaded, idle between its
   * calls, by the program's key: one each. Never in `#idle`: no other
   * program's call, and no untrusted code, ever lands on one.
   */
  readonly #programs = new Map<string, HostProcess>();

  constructor(settings: Settings, dir: string) {
    this.#settings = settings;
    this.#dir = dir;
    this.store = new PackageStore(path.join(dir, "files"));
    this.#config = writeSandboxHost(dir);
    this.#maxPerOwner =
      settings.maxPerOwner ?? Math.ceil(settings.processes / 2);
    this.#maxPerSubOwner =
      settings.maxPerSubOwner ?? Math.max(1, Math.floor(this.#maxPerOwner / 2));
    this.#maxOwnerLine = Math.max(
      1,
      Math.floor((settings.maxWaiting * this.#maxPerOwner) / settings.processes)
    );
    // Every waiting call listens; there may be many.
    setMaxListeners(0, this.#released);
  }

  get pids(): number[] {
    return [...this.#live].map(({ pid }) => pid);
  }

  get stats(): SandboxStats {
    return {
      ...this.#counts,
      waiting: this.#waiting,
      inFlight: this.#inFlight,
      waitingForOwners: this.#waitingForOwners,
      ownerPlaces: [...this.#owners.values()].reduce(
        (sum, held) => sum + held,
        0
      ),
      subOwnerPlaces: [...this.#subOwners.values()].reduce(
        (sum, held) => sum + held,
        0
      ),
      children: this.#children.size,
      waitingForParents: this.#childWaiting.size,
      programProcesses: [...this.#programs.keys()].filter(
        (key) => !isRelease(key)
      ).length,
      releaseProcesses: [...this.#programs.keys()].filter(isRelease).length,
      store: this.store.stats,
    };
  }

  /** How the pool is: every process serving, some, or none. */
  get health(): {
    status: "ok" | "degraded" | "down";
    live: number;
    processes: number;
  } {
    const live = this.#live.size;
    const { processes } = this.#settings;
    let status: "ok" | "degraded" | "down" = "degraded";
    if (live === 0) {
      status = "down";
    } else if (live >= processes) {
      status = "ok";
    }
    return { status, live, processes };
  }

  /** Starts the pool's processes, all of them. */
  async start(): Promise<void> {
    await this.store.open();
    const starting: Promise<HostProcess>[] = [];
    for (let i = 0; i < this.#settings.processes; i += 1) {
      starting.push(this.#startProcess());
    }
    const started = await Promise.allSettled(starting);
    const failed = started.find((result) => result.status === "rejected");
    for (const result of started) {
      if (result.status === "fulfilled") {
        this.#release(result.value);
      }
    }
    if (failed !== undefined) {
      throw failed.reason;
    }
  }

  /** Kills every process; no call is served after. */
  async stop(): Promise<void> {
    this.#stopping = true;
    // Every session waiting in an owner's line is refused.
    for (const waiter of [...this.#ownerLines.values()].flat()) {
      waiter.leave();
    }
    const live = [...this.#live];
    this.#live.clear();
    this.#idle.length = 0;
    for (const host of this.#programs.values()) {
      clearTimeout(host.idleTimer);
      host.idleWatch?.abort();
    }
    this.#programs.clear();
    this.#released.dispatchEvent(new Event("released"));
    // Serving or still starting: every one is killed, and a start under
    // way kills its own once it sees the pool stopping.
    this.killAll();
    await Promise.allSettled(this.#starts);
    await Promise.all(
      live.map(async (host) => {
        await host.exited;
      })
    );
  }

  /** Kills every process at once, without waiting: for the process's exit. */
  killAll(): void {
    for (const pid of this.#spawned) {
      killGroup(pid);
    }
  }

  /** One call, on a process of its own, within its deadline and wait. */
  async call(
    request: IncomingMessage,
    response: ServerResponse
  ): Promise<void> {
    // Refused unread past what the pool serves and lets wait.
    if (this.#full()) {
      send(response, 503, refusal("The sandbox is full."), unstarted);
      request.resume();
      return;
    }
    this.#inFlight += 1;
    try {
      await this.#serve(request, response);
    } finally {
      this.#inFlight -= 1;
    }
  }

  async #serve(
    request: IncomingMessage,
    response: ServerResponse
  ): Promise<void> {
    const settings = this.#settings;
    const deadlineMs = millisOf(
      request,
      deadlineHeader,
      settings.maxDeadlineMs
    );
    const waitMs =
      millisOf(request, waitHeader, settings.maxWaitMs) ?? settings.maxWaitMs;
    if (deadlineMs === undefined) {
      send(
        response,
        400,
        refusal(`A call needs ${deadlineHeader}.`),
        unstarted
      );
      request.resume();
      return;
    }
    // Gone: the caller closed before its answer was sent.
    const caller = new AbortController();
    response.on("close", () => {
      if (!response.writableFinished) {
        caller.abort();
      }
    });
    const body = await readBytes(request, settings.maxCallBytes);
    if (body === undefined) {
      send(response, 413, refusal("The call is too large."), unstarted);
      return;
    }
    const host = await this.#acquire(
      AbortSignal.any([caller.signal, AbortSignal.timeout(waitMs)])
    );
    if (host === undefined) {
      if (caller.signal.aborted) {
        this.#counts.abandoned += 1;
        return;
      }
      send(
        response,
        503,
        refusal("No sandbox process came free in time."),
        unstarted
      );
      return;
    }
    // Gone while a process came free: its call never starts.
    if (caller.signal.aborted) {
      this.#counts.abandoned += 1;
      this.#busy -= 1;
      this.#release(host);
      return;
    }
    // Its package files in its process's folder, all or none: one let go
    // of since core stored it leaves the call unstarted.
    const packages = parsedAs(callNaming, body)?.worker.packages ?? [];
    let linked = false;
    try {
      linked = this.#linked(
        host,
        packages.map(({ sha256 }) => sha256)
      );
    } catch {
      // Not linked: as a file not stored, the call never starts.
    }
    if (!linked) {
      this.#busy -= 1;
      this.#release(host);
      send(
        response,
        503,
        refusal("The call's package files aren't stored."),
        unstarted
      );
      return;
    }
    // A process serves one call, then goes: whatever the App's code left
    // running (a timer, `waitUntil`, a loop it scheduled for later) dies
    // with it, and the next App starts in a process no App has touched.
    // Its successor starts now, while this call runs, so the pool stays
    // warm.
    this.#topUp();
    try {
      const ending = await this.#run(host, body, deadlineMs, caller.signal);
      this.#answer(response, host, ending, deadlineMs);
      await this.#retire(host);
    } finally {
      this.#busy -= 1;
      this.#released.dispatchEvent(new Event("released"));
    }
  }

  /** Runs the call on `host`, until it answers, or why it ended. */
  async #run(
    host: HostProcess,
    body: Buffer,
    deadlineMs: number,
    caller: AbortSignal
  ): Promise<Ending> {
    const endsAt = Date.now() + deadlineMs;
    const guard = this.#guard(host, { deadlineMs }, caller);
    try {
      const forwarded = httpRequest({
        socketPath: host.socket,
        path: "/call",
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": String(body.length),
        },
        signal: guard.signal,
      });
      // Once aborted after its answer, the request still says so: heard here.
      forwarded.on("error", ignore);
      forwarded.end(body);
      const responded: unknown[] = await once(forwarded, "response");
      const [answer] = responded;
      if (!(answer instanceof IncomingMessage)) {
        throw new TypeError("The sandbox process answered nothing.");
      }
      answer.on("error", ignore);
      const text = await readBytes(answer, this.#settings.maxAnswerBytes);
      if (text === undefined) {
        return { kind: "too_large" };
      }
      return { kind: "answered", status: answer.statusCode ?? 500, body: text };
    } catch (error) {
      return await this.#cutShort(host, guard, endsAt, error);
    } finally {
      guard.stop();
    }
  }

  /**
   * How a call cut short ended: the bound it passed, its caller leaving, or
   * its process dying. Its one call is all that ran in it, so a process
   * gone mid-call is that call's doing (V8 aborts at its heap limit), not
   * an outage; unless the supervisor is stopping, which kills it.
   */
  async #cutShort(
    host: HostProcess,
    guard: Guard,
    endsAt: number,
    error?: unknown
  ): Promise<Ending> {
    const first = guard.reason();
    if (first !== undefined && first !== "unreadable") {
      return { kind: first };
    }
    // Unreadable, the process still runs as far as anyone can tell: no
    // longer a wait for it to go than the least. Otherwise its bounds still
    // hold while it may go: its caller leaving, its memory, its deadline.
    await waitForExit(
      host,
      first === "unreadable" ? minExitWaitMs : exitWaitMs(endsAt),
      first === undefined ? guard.signal : undefined
    );
    const reason = guard.reason();
    if (reason !== undefined && reason !== "unreadable") {
      return { kind: reason };
    }
    if (host.gone && !this.#stopping) {
      return { kind: await hostDeathOf(host) };
    }
    if (reason === "unreadable") {
      return { kind: "unreadable", why: guard.unreadable() };
    }
    return { kind: "failed", error };
  }

  /**
   * Watches a call on `host`: its wall-clock deadline, its memory and,
   * when given, its CPU time, and its caller. The returned signal aborts
   * at the first of them, with the reason kept.
   */
  #guard(
    host: HostProcess,
    {
      deadlineMs,
      cpuLimitMs,
      memoryLimitBytes = this.#settings.memoryLimitBytes,
    }: { deadlineMs: number; cpuLimitMs?: number; memoryLimitBytes?: number },
    caller: AbortSignal
  ): Guard {
    const run = new AbortController();
    let reason: AbortReason | undefined;
    let unreadable = "";
    const end = (why: AbortReason): void => {
      reason ??= why;
      run.abort();
    };
    const timer = setTimeout(() => {
      end("deadline");
    }, deadlineMs);
    const onCaller = (): void => {
      end("abandoned");
    };
    if (caller.aborted) {
      onCaller();
    }
    caller.addEventListener("abort", onCaller);
    void this.#watchUsage(
      host,
      run.signal,
      { cpuLimitMs, memoryLimitBytes },
      (why, detail) => {
        unreadable = detail;
        end(why);
      }
    );
    return {
      signal: run.signal,
      reason: () => reason,
      unreadable: () => unreadable,
      stop: () => {
        clearTimeout(timer);
        caller.removeEventListener("abort", onCaller);
        run.abort();
      },
    };
  }

  /**
   * Calls `over` once `host` passes its memory limit or CPU-time budget, or
   * its usage can't be read: never left unbounded.
   */
  async #watchUsage(
    host: HostProcess,
    signal: AbortSignal,
    {
      cpuLimitMs,
      memoryLimitBytes,
      pollMs = this.#settings.memoryPollMs,
    }: {
      cpuLimitMs: number | undefined;
      memoryLimitBytes: number;
      pollMs?: number;
    },
    over: (why: "memory" | "cpu" | "unreadable", detail: string) => void
  ): Promise<void> {
    const { usageProbe } = this.#settings;
    const watched = await watchUsage(
      usageProbe,
      host.pid,
      () => host.gone,
      {
        memoryLimitBytes,
        ...(cpuLimitMs === undefined ? {} : { cpuLimitMs }),
        pollMs,
      },
      signal
    );
    if (watched.kind === "unreadable") {
      over("unreadable", watched.why);
    } else if (watched.kind !== "ended") {
      over(watched.kind, "");
    }
  }

  /** Answers the caller how its call ended. */
  #answer(
    response: ServerResponse,
    host: HostProcess,
    ending: Ending,
    deadlineMs: number
  ): void {
    const { log } = this.#settings;
    const verdict = (kind: string, message: string): void => {
      log({ event: `sandbox.${kind}`, pid: host.pid });
      send(response, 200, refusal(message), { [verdictHeader]: kind });
    };
    switch (ending.kind) {
      case "answered": {
        // The sandbox host's own answer, a 200 with its JSON; anything else
        // from it is no answer for the App.
        if (ending.status === 200) {
          send(response, 200, ending.body.toString("utf-8"));
        } else {
          send(
            response,
            502,
            refusal(`The sandbox process answered ${ending.status}.`)
          );
        }
        return;
      }
      case "too_large": {
        verdict("too_large", "The App's code answered too much.");
        return;
      }
      case "deadline": {
        this.#counts.deadlines += 1;
        verdict(
          "deadline",
          `The App's code ran past its time (${deadlineMs} ms).`
        );
        return;
      }
      case "memory": {
        this.#counts.memory += 1;
        verdict(
          "memory",
          `The App's code used more than ${Math.round(this.#settings.memoryLimitBytes / MIB)} MiB of memory.`
        );
        return;
      }
      case "exited": {
        this.#counts.memory += 1;
        verdict("memory", endedMessage);
        return;
      }
      case "cpu": {
        this.#counts.cpu += 1;
        verdict("cpu", "The App's code used more than its CPU time.");
        return;
      }
      case "crashed": {
        this.#counts.crashed += 1;
        verdict("crashed", "The App's code crashed its sandbox.");
        return;
      }
      case "abandoned": {
        this.#counts.abandoned += 1;
        log({ event: "sandbox.abandoned", pid: host.pid });
        return;
      }
      case "unreadable": {
        // Loud: every call fails until the supervisor can read memory.
        log({
          event: "sandbox.memory_unreadable",
          level: "error",
          pid: host.pid,
          why: ending.why,
        });
        send(
          response,
          503,
          refusal("The sandbox can't read its processes' memory or CPU time.")
        );
        return;
      }
      case "failed": {
        log({
          event: "sandbox.call_failed",
          pid: host.pid,
          error: String(ending.error),
        });
        send(response, 503, refusal("The sandbox process failed."));
        return;
      }
      default: {
        send(response, 500, refusal("The supervisor failed."));
      }
    }
  }

  /**
   * One session, on a process of its own: core's WebSocket to the sandbox
   * host, for a call whose isolate reaches back into core through the
   * capabilities core passes in it (apps/core/src/sandboxed.ts). The
   * supervisor relays its bytes and watches it as any call: its deadline,
   * memory and CPU-time budget. A session the App is blamed for leaves a
   * verdict under its call ID for core to ask.
   */
  async session(
    request: IncomingMessage,
    client: Socket,
    head: Buffer
  ): Promise<void> {
    const settings = this.#settings;
    const refuse = (status: number, message: string): void => {
      if (!client.destroyed) {
        client.end(
          `HTTP/1.1 ${status} Refused\r\ncontent-type: application/json\r\nconnection: close\r\n\r\n${refusal(message)}`
        );
      }
    };
    if (this.#full()) {
      refuse(503, "The sandbox is full.");
      return;
    }
    const deadlineMs = millisOf(request, deadlineHeader, settings.maxSessionMs);
    const cpuLimitMs = millisOf(request, cpuHeader, settings.maxCpuMs);
    const waitMs =
      millisOf(request, waitHeader, settings.maxWaitMs) ?? settings.maxWaitMs;
    const callId = request.headers[callIdHeader];
    const owner = request.headers[ownerHeader];
    if (
      deadlineMs === undefined ||
      cpuLimitMs === undefined ||
      typeof callId !== "string" ||
      !callIdPattern.test(callId) ||
      typeof owner !== "string" ||
      !ownerPattern.test(owner)
    ) {
      refuse(
        400,
        `A session needs ${deadlineHeader}, ${cpuHeader}, ${callIdHeader} and ${ownerHeader}.`
      );
      return;
    }

    // A child of a session running now (an App function a Code Mode run
    // calls, which the run waits for): one at a time for each parent, on a
    // process past the pool's size, so it never waits for the process its
    // own parent holds. Only a top-level session may be a parent: a child's
    // child is refused, so the pool runs at most twice its size. A parent
    // that isn't running gives nothing.
    const parentOf = request.headers[parentHeader];
    const parentRefusal = this.#parentRefusal(parentOf);
    if (parentRefusal !== undefined) {
      refuse(...parentRefusal);
      return;
    }
    const parent = typeof parentOf === "string" ? parentOf : undefined;
    const kept = keptKeyOf(request, owner, parent, settings.platformOwners);
    if (typeof kept === "object") {
      refuse(...kept);
      return;
    }
    const program = kept;
    // A child is tracked under its parent from now, through every wait of
    // its admission (its owner's place, its parent's child place, a
    // process): its parent ending stops it there (`#endChildOf`), and it
    // never takes the pool's own capacity after.
    const orphaned = new AbortController();
    const admissions =
      parent === undefined ? undefined : this.#admissionsOf(parent);
    admissions?.add(orphaned);
    try {
      await this.#admitted(request, client, head, {
        owner,
        callId,
        deadlineMs,
        cpuLimitMs,
        memoryLimitBytes: this.#memoryOf(request, owner, parent),
        waitMs,
        refuse,
        parent,
        orphaned: orphaned.signal,
        program,
      });
    } finally {
      admissions?.delete(orphaned);
      if (parent !== undefined && admissions?.size === 0) {
        this.#admissions.delete(parent);
      }
    }
  }

  /**
   * Why a session naming `parentOf` as its parent is refused, if it is: a
   * child can't be a parent, and a parent that isn't running gives nothing.
   */
  #parentRefusal(
    parentOf: string | string[] | undefined
  ): [number, string] | undefined {
    if (typeof parentOf !== "string") {
      return undefined;
    }
    if (this.#childIds.has(parentOf)) {
      return [400, "A child session can't be a parent."];
    }
    return this.#running.has(parentOf)
      ? undefined
      : [409, "This session's parent has ended."];
  }

  /**
   * The resident memory a session may use: what it asks for in MiB
   * (`memoryHeader`), at most `maxMemoryLimitBytes`, for a top-level
   * session of a platform owner; `memoryLimitBytes` for any other, or when
   * it asks for nothing.
   */
  #memoryOf(
    request: IncomingMessage,
    owner: string,
    parent: string | undefined
  ): number {
    const { memoryLimitBytes, maxMemoryLimitBytes, platformOwners } =
      this.#settings;
    const mib = Number(request.headers[memoryHeader]);
    return parent === undefined &&
      platformOwners.includes(owner) &&
      Number.isInteger(mib) &&
      mib > 0
      ? Math.min(mib * MIB, maxMemoryLimitBytes)
      : memoryLimitBytes;
  }

  /** A session past its checks: its places, then its relay. */
  async #admitted(
    request: IncomingMessage,
    client: Socket,
    head: Buffer,
    {
      owner,
      callId,
      deadlineMs,
      cpuLimitMs,
      memoryLimitBytes,
      waitMs,
      refuse,
      parent,
      orphaned,
      program,
    }: {
      owner: string;
      callId: string;
      deadlineMs: number;
      cpuLimitMs: number;
      memoryLimitBytes: number;
      waitMs: number;
      refuse: (status: number, message: string) => void;
      parent: string | undefined;
      orphaned: AbortSignal;
      program: string | undefined;
    }
  ): Promise<void> {
    const settings = this.#settings;
    const subOwner = subOwnerOf(request);
    if (subOwner === null) {
      refuse(400, `A session's ${subOwnerHeader} names no sub-owner.`);
      return;
    }
    const parentEnded = (): boolean =>
      parent !== undefined && (orphaned.aborted || !this.#running.has(parent));
    // One owner holds at most its share of the pool, waiting or running: a
    // session past it waits, as for a process, then is refused. Its place
    // first, then its parent's child place.
    const ownerRoom = await this.#ownerRoom(
      owner,
      subOwner,
      waitMs,
      client,
      orphaned
    );
    if (!ownerRoom || parentEnded()) {
      if (ownerRoom) {
        this.#giveOwnerBack(owner, subOwner);
      }
      if (parentEnded()) {
        refuse(409, "This session's parent has ended.");
      } else {
        refuse(429, "This owner already holds as many sessions as it may.");
      }
      return;
    }
    // Given back once the session's process is gone, not as the session
    // ends for core: a process dying (a crash judged on its exit, a kill
    // still going through) holds its owner's place, so no owner holds more
    // processes than its share, however fast it starts its next call.
    let ownerHeld = true;
    const giveBack = (): void => {
      if (ownerHeld) {
        ownerHeld = false;
        this.#giveOwnerBack(owner, subOwner);
      }
    };
    if (
      parent !== undefined &&
      !(await this.#childRoom(parent, callId, waitMs, client, orphaned))
    ) {
      giveBack();
      if (parentEnded()) {
        refuse(409, "This session's parent has ended.");
      } else {
        refuse(429, "This session's parent already runs a child.");
      }
      return;
    }
    let childHeld = parent !== undefined;
    const letGoOfChild = (): void => {
      if (childHeld && parent !== undefined) {
        childHeld = false;
        this.#children.delete(parent);
        this.#childIds.delete(callId);
        this.#released.dispatchEvent(new Event("released"));
      }
    };
    // Counted as it waited, so never past: checked again all the same, as
    // nothing else may take its place meanwhile.
    if (this.#inFlight >= settings.processes + settings.maxWaiting) {
      giveBack();
      letGoOfChild();
      refuse(503, "The sandbox is full.");
      return;
    }
    this.#inFlight += 1;
    try {
      await this.#relay(request, client, head, {
        deadlineMs,
        cpuLimitMs,
        memoryLimitBytes,
        waitMs,
        callId,
        refuse,
        // A child keeps its place past the pool's size only while its
        // parent runs.
        reserved:
          parent === undefined ? undefined : () => this.#running.has(parent),
        orphaned: parent === undefined ? undefined : orphaned,
        ended: () => {
          letGoOfChild();
          this.#endChildOf(callId);
        },
        program,
      });
    } finally {
      this.#inFlight -= 1;
      giveBack();
      letGoOfChild();
      this.#endChildOf(callId);
    }
  }

  async #relay(
    request: IncomingMessage,
    client: Socket,
    head: Buffer,
    session: {
      deadlineMs: number;
      cpuLimitMs: number;
      memoryLimitBytes: number;
      waitMs: number;
      callId: string;
      refuse: (status: number, message: string) => void;
      /** For a parent's child: whether it may take a process past the pool's size now. */
      reserved: (() => boolean) | undefined;
      /** For a parent's child: aborts as its parent ends, refusing it. */
      orphaned: AbortSignal | undefined;
      /** Called once the session is over for core. */
      ended: () => void;
      /** The platform program it runs, by its key, if it is one (`programHeader`). */
      program: string | undefined;
    }
  ): Promise<void> {
    const {
      deadlineMs,
      cpuLimitMs,
      memoryLimitBytes,
      waitMs,
      callId,
      refuse,
      reserved,
      orphaned,
      ended,
      program,
    } = session;
    // Gone: core closed its end, done or giving up.
    const caller = new AbortController();
    client.on("close", () => {
      caller.abort();
    });
    // Gone before it was listened for: its close came and went.
    if (client.destroyed) {
      caller.abort();
    }
    const host = await this.#acquire(
      AbortSignal.any([
        caller.signal,
        AbortSignal.timeout(waitMs),
        ...(orphaned === undefined ? [] : [orphaned]),
      ]),
      reserved,
      program
    );
    if (host === undefined) {
      if (orphaned?.aborted === true) {
        refuse(409, "This session's parent has ended.");
      } else if (!caller.signal.aborted) {
        refuse(503, "No sandbox process came free in time.");
      }
      return;
    }
    if (caller.signal.aborted || orphaned?.aborted === true) {
      this.#busy -= 1;
      this.#putBack(host);
      if (orphaned?.aborted === true) {
        refuse(409, "This session's parent has ended.");
      }
      return;
    }
    this.#topUp();
    // Core says when a session is over (`POST /end/<id>`): closing its end
    // of the socket alone may not reach here, as the close handshake waits
    // on the sandbox host. Core ends one it gave up on (`POST /cancel/<id>`)
    // as abandoned. The guard watches only the bounds.
    const cancelled = new AbortController();
    const finished = new AbortController();
    // Set once the session's end is seen, until its verdict is kept.
    let ending = false;
    // Whether core said the call is over (`POST /end/<id>`), which it says
    // only once it has the call's answer: the one ending that keeps a
    // program's process. A close frame, a dropped socket or core's end of
    // the connection shut says nothing of the call, which may still run.
    let endedByCore = false;
    this.#running.set(callId, {
      cancel: () => {
        cancelled.abort();
      },
      finish: () => {
        endedByCore = true;
        finished.abort();
      },
      ending: () => ending || host.gone,
      host,
    });
    const endsAt = Date.now() + deadlineMs;
    const guard = this.#guard(
      host,
      { deadlineMs, cpuLimitMs, memoryLimitBytes },
      cancelled.signal
    );
    const upstream = connect(host.socket);
    upstream.on("error", ignore);
    // How it ended, once it did: a program's process whose call core said
    // was over, with no bound passed, is kept for the program's next
    // (`#afterProgramCall`).
    let endedWell = false;
    try {
      // The upgrade as core sent it, then the bytes both ways.
      let raw = `${request.method} ${request.url} HTTP/1.1\r\n`;
      for (let i = 0; i < request.rawHeaders.length; i += 2) {
        raw += `${request.rawHeaders[i]}: ${request.rawHeaders[i + 1]}\r\n`;
      }
      upstream.write(`${raw}\r\n`);
      upstream.write(head);
      // The sandbox host's answer to the upgrade, with the CPU time this
      // supervisor bounds the session to: core runs nothing without it.
      // Core may leave while the host answers: then nothing waits for it.
      const answered = await answerHead(
        upstream,
        AbortSignal.any([guard.signal, caller.signal])
      );
      if (caller.signal.aborted && !guard.signal.aborted) {
        return;
      }
      if (answered === undefined) {
        throw new Error("The sandbox process didn't answer the session.");
      }
      client.write(withHeader(answered.head, cpuHeader, String(cpuLimitMs)));
      client.write(answered.rest);
      // Neither end is closed for the other: core's end stays open until
      // the session's verdict is kept, so core finds it when it asks.
      // Core's close frame, or its end of the connection shut for writing
      // (as workerd does when it closes a socket the host never answered),
      // ends the session as core done with it, if its `POST /end/<id>`
      // never comes; the host needn't answer either.
      const coreDone = (): void => {
        finished.abort();
      };
      client.on("data", closeFrameWatcher(coreDone));
      client.once("end", coreDone);
      if (client.readableEnded) {
        coreDone();
      }
      client.pipe(upstream, { end: false });
      upstream.pipe(client, { end: false });
      // A signal aborted already settles this at once: its event has fired.
      // Which ended it: the host closing it, a bound, core's end of the
      // connection gone or shut, or core's word that the call is over.
      const endedBy = await Promise.race([
        (async () => {
          await closeOf(upstream);
          return "host" as const;
        })(),
        (async () => {
          await abortOf(guard.signal);
          return "bound" as const;
        })(),
        (async () => {
          await abortOf(caller.signal);
          return "caller" as const;
        })(),
        (async () => {
          await abortOf(finished.signal);
          return endedByCore ? ("ended" as const) : ("caller" as const);
        })(),
      ]);
      ending = true;
      // Over for core, whatever its process does now: its parent's child
      // place comes back at once, not after the wait for a dying process
      // to go, which only its verdict needs. Its owner's place comes back
      // once the process is gone.
      ended();
      const endedAs = guard.signal.aborted
        ? await this.#cutShort(host, guard, endsAt)
        : await this.#sessionEnded(
            host,
            AbortSignal.any([caller.signal, finished.signal]),
            endsAt
          );
      this.#judge(host, callId, endedAs, { deadlineMs, memoryLimitBytes });
      endedWell =
        endedBy === "ended" &&
        endedAs.kind === "answered" &&
        !guard.signal.aborted;
    } finally {
      this.#running.delete(callId);
      guard.stop();
      upstream.destroy();
      client.destroy();
      ended();
      await this.#afterCall(host, program, endedWell);
    }
  }

  /**
   * How a session ended once the sandbox host closed it: a crash if its
   * process died (the App's), otherwise as the host closed it.
   */
  async #sessionEnded(
    host: HostProcess,
    caller: AbortSignal,
    endsAt: number
  ): Promise<Ending> {
    if (caller.aborted) {
      // Core closed it: the call is over, however it went.
      return { kind: "answered", status: 101, body: Buffer.alloc(0) };
    }
    // The host closes a session itself only as its process dies, mostly:
    // a process slow to go is still the crash it is (`exitWaitMs`).
    await waitForExit(host, exitWaitMs(endsAt));
    if (host.gone && !this.#stopping) {
      return { kind: await hostDeathOf(host) };
    }
    return { kind: "answered", status: 101, body: Buffer.alloc(0) };
  }

  /** Records how a session ended: a verdict when the App is to blame. */
  #judge(
    host: HostProcess,
    callId: string,
    ending: Ending,
    {
      deadlineMs,
      memoryLimitBytes,
    }: { deadlineMs: number; memoryLimitBytes: number }
  ): void {
    const { log } = this.#settings;
    const blame = (verdict: Verdict["verdict"], message: string): void => {
      log({ event: `sandbox.${verdict}`, pid: host.pid, callId });
      this.#keepVerdict(callId, { verdict, message, at: Date.now() });
    };
    switch (ending.kind) {
      case "deadline": {
        this.#counts.deadlines += 1;
        blame(
          "deadline",
          `The App's code ran past its time (${deadlineMs} ms).`
        );
        return;
      }
      case "cpu": {
        this.#counts.cpu += 1;
        blame("cpu", "The App's code used more than its CPU time.");
        return;
      }
      case "memory": {
        this.#counts.memory += 1;
        blame(
          "memory",
          `The App's code used more than ${Math.round(memoryLimitBytes / MIB)} MiB of memory.`
        );
        return;
      }
      case "exited": {
        this.#counts.memory += 1;
        blame("memory", endedMessage);
        return;
      }
      case "crashed": {
        this.#counts.crashed += 1;
        blame("crashed", "The App's code crashed its sandbox.");
        return;
      }
      case "abandoned": {
        this.#counts.abandoned += 1;
        return;
      }
      case "unreadable": {
        log({
          event: "sandbox.memory_unreadable",
          level: "error",
          pid: host.pid,
          callId,
          why: ending.why,
        });
        return;
      }
      case "failed": {
        log({ event: "sandbox.call_failed", pid: host.pid, callId });
        break;
      }
      case "answered":
      case "too_large": {
        // Closed by the sandbox host as a session ends: nothing to blame.
        break;
      }
      default: {
        break;
      }
    }
  }

  /** Keeps `verdict` for `callId`, dropping expired and the oldest past the bound. */
  #keepVerdict(callId: string, verdict: Verdict): void {
    const now = Date.now();
    for (const [id, kept] of this.#verdicts) {
      if (
        now - kept.at <= VERDICT_TTL_MS &&
        this.#verdicts.size < MAX_VERDICTS
      ) {
        break;
      }
      this.#verdicts.delete(id);
    }
    this.#verdicts.set(callId, verdict);
  }

  /**
   * Whether the pool takes no more calls or sessions: those running and
   * waiting for a process, and the sessions waiting for their owner's room,
   * which hold a connection each just the same.
   */
  #full(): boolean {
    const { processes, maxWaiting } = this.#settings;
    return (
      this.#inFlight + this.#waitingForOwners + this.#childWaiting.size >=
      processes + maxWaiting
    );
  }

  /** Takes `waiter` out of `owner`'s line: whether it was in it. */
  #outOfLine(owner: string, waiter: OwnerWaiter): boolean {
    const line = this.#ownerLines.get(owner) ?? [];
    const at = line.indexOf(waiter);
    if (at === -1) {
      return false;
    }
    line.splice(at, 1);
    if (line.length === 0) {
      this.#ownerLines.delete(owner);
    }
    return true;
  }

  /** Whether `owner` has a place free for a session of sub-owner place `sub`. */
  #ownerHasRoom(owner: string, sub: string | undefined): boolean {
    return (
      (this.#owners.get(owner) ?? 0) < this.#maxPerOwner &&
      (sub === undefined ||
        (this.#subOwners.get(sub) ?? 0) < this.#maxPerSubOwner)
    );
  }

  /** Takes one of `owner`'s places, and of sub-owner place `sub`'s. */
  #takeOwnerPlace(owner: string, sub: string | undefined): void {
    this.#owners.set(owner, (this.#owners.get(owner) ?? 0) + 1);
    if (sub !== undefined) {
      this.#subOwners.set(sub, (this.#subOwners.get(sub) ?? 0) + 1);
    }
  }

  /**
   * Takes a place for one more session of `owner` (and of its `subOwner`,
   * if it names one), or waits for one in the owner's line, in the order
   * sessions came, up to `waitMs` or until the caller leaves; false if
   * none comes. A place an owner's session gives back goes at once to the
   * first in its line it fits (`#giveOwnerBack`), so a place is free while
   * sessions wait only when none of them fits it. At most `#maxOwnerLine`
   * of an owner's sessions wait: one past that is refused at once. A
   * sub-owner holds at most `maxPerSubOwner` of its owner's places, and has
   * at most as many sessions waiting: one App's builds never take the whole
   * builder's share, nor its whole waiting room, so another App's build
   * finds a place or a turn to wait for one.
   */
  async #ownerRoom(
    owner: string,
    subOwner: string | undefined,
    waitMs: number,
    client: Socket,
    stop?: AbortSignal
  ): Promise<boolean> {
    const sub = subOwner === undefined ? undefined : placeOf(owner, subOwner);
    if (this.#ownerHasRoom(owner, sub)) {
      this.#takeOwnerPlace(owner, sub);
      return true;
    }
    const line = this.#ownerLines.get(owner) ?? [];
    const subWaiters =
      sub === undefined ? 0 : (this.#subOwnerWaiters.get(sub) ?? 0);
    if (
      line.length >= this.#maxOwnerLine ||
      (sub !== undefined && subWaiters >= this.#maxPerSubOwner)
    ) {
      return false;
    }
    const { promise, resolve } = Promise.withResolvers<boolean>();
    // Out of the line as it is settled, in the same turn: a waiter that
    // left is never handed a place, and one handed a place never leaves.
    const waiter: OwnerWaiter = {
      sub,
      admit: () => {
        if (this.#outOfLine(owner, waiter)) {
          resolve(true);
        }
      },
      leave: () => {
        if (this.#outOfLine(owner, waiter)) {
          resolve(false);
        }
      },
    };
    const { leave } = waiter;
    line.push(waiter);
    this.#ownerLines.set(owner, line);
    if (sub !== undefined) {
      this.#subOwnerWaiters.set(sub, subWaiters + 1);
    }
    this.#waitingForOwners += 1;
    // Read while it waits, so a caller that leaves is seen (a paused
    // socket never sees its end); what it sent meanwhile is put back,
    // unread, for its session.
    const early: Buffer[] = [];
    const keep = (chunk: Buffer): void => {
      early.push(chunk);
    };
    client.on("data", keep);
    client.once("end", leave);
    client.once("close", leave);
    stop?.addEventListener("abort", leave, { once: true });
    const timer = setTimeout(leave, waitMs);
    if (
      this.#stopping ||
      stop?.aborted === true ||
      client.destroyed ||
      client.readableEnded
    ) {
      leave();
    }
    try {
      return await promise;
    } finally {
      clearTimeout(timer);
      client.off("data", keep);
      client.pause();
      for (const chunk of early.toReversed()) {
        client.unshift(chunk);
      }
      client.off("end", leave);
      client.off("close", leave);
      stop?.removeEventListener("abort", leave);
      this.#waitingForOwners -= 1;
      if (sub !== undefined) {
        countDown(this.#subOwnerWaiters, sub);
      }
    }
  }

  /**
   * Takes `parent`'s one child place for `child`, waiting up to `waitMs`
   * (or until the caller leaves) for its child running now to end; false
   * if it doesn't, or if another of its children waits already: at most
   * one waits, counted as the pool takes it (`#full`).
   */
  async #childRoom(
    parent: string,
    child: string,
    waitMs: number,
    client: Socket,
    stop: AbortSignal
  ): Promise<boolean> {
    if (this.#children.has(parent)) {
      if (this.#childWaiting.has(parent)) {
        return false;
      }
      this.#childWaiting.add(parent);
      const gone = new AbortController();
      const leave = (): void => {
        gone.abort();
      };
      client.once("close", leave);
      const signal = AbortSignal.any([
        gone.signal,
        AbortSignal.timeout(waitMs),
        stop,
      ]);
      try {
        while (this.#children.has(parent)) {
          // oxlint-disable-next-line no-await-in-loop -- until its child ends
          await once(this.#released, "released", { signal });
        }
      } catch {
        return false;
      } finally {
        client.off("close", leave);
        this.#childWaiting.delete(parent);
      }
      // Its parent ended while it waited: it's no child of anything now.
      if (stop.aborted || !this.#running.has(parent)) {
        return false;
      }
    }
    // Taken in the same turn as the check, as an owner's place is.
    this.#children.set(parent, child);
    this.#childIds.add(child);
    return true;
  }

  /**
   * Ends every child of `parent` as it ends: the one it runs, cancelled,
   * and any still being admitted, refused wherever they wait.
   */
  #endChildOf(parent: string): void {
    for (const orphaned of this.#admissions.get(parent) ?? []) {
      orphaned.abort();
    }
    const child = this.#children.get(parent);
    if (child !== undefined) {
      // Not the App's fault, nor given up on by core: the call it was made
      // in has ended, which is what core hears of it.
      this.#keepVerdict(child, {
        verdict: "ended",
        message: "The call this function was called in has ended.",
        at: Date.now(),
      });
      this.cancel(child);
    }
  }

  /** The children `parent` is admitting, each as how to refuse it. */
  #admissionsOf(parent: string): Set<AbortController> {
    let admitting = this.#admissions.get(parent);
    if (admitting === undefined) {
      admitting = new Set();
      this.#admissions.set(parent, admitting);
    }
    return admitting;
  }

  /**
   * Gives one of `owner`'s places back, for a session that ended or never
   * ran: to the first in the owner's line it fits, taken for it in this
   * same turn, so no session that came later takes it first.
   */
  #giveOwnerBack(owner: string, subOwner: string | undefined): void {
    countDown(this.#owners, owner);
    if (subOwner !== undefined) {
      countDown(this.#subOwners, placeOf(owner, subOwner));
    }
    const next = this.#ownerLines
      .get(owner)
      ?.find(({ sub }) => this.#ownerHasRoom(owner, sub));
    if (next !== undefined) {
      this.#takeOwnerPlace(owner, next.sub);
      next.admit();
    }
    this.#released.dispatchEvent(new Event("released"));
  }

  /**
   * Links package files `wanted` into the folder of session `callId`'s
   * process, before core sends a call naming them in it: 200, 404 for no
   * such session, 409 for a file the store lacks.
   */
  link(callId: string, wanted: readonly string[]): number {
    const host = this.#running.get(callId)?.host;
    if (host === undefined || host.gone) {
      return 404;
    }
    return this.#linked(host, wanted) ? 200 : 409;
  }

  /**
   * Links `wanted` into `host`'s folder, all or none, in one step with
   * the check that it isn't gone, so its files are let go of as it goes:
   * whether the store held them all. Throws, nothing linked, should a
   * link fail.
   */
  #linked(host: HostProcess, wanted: readonly string[]): boolean {
    if (host.gone) {
      return false;
    }
    const fresh = [...new Set(wanted)].filter(
      (sha256) => !host.files.has(sha256)
    );
    if (this.store.linkInto(host.folder, fresh).length > 0) {
      return false;
    }
    for (const sha256 of fresh) {
      host.files.add(sha256);
    }
    return true;
  }

  /** Ends session `callId` as its caller gave up on it; false if none runs. */
  cancel(callId: string): boolean {
    const running = this.#running.get(callId);
    running?.cancel();
    return running !== undefined;
  }

  /** Ends session `callId` as core is done with it; false if none runs. */
  finish(callId: string): boolean {
    const running = this.#running.get(callId);
    running?.finish();
    return running !== undefined;
  }

  /**
   * What `GET /verdict/<id>` answers for session `callId`: its verdict if
   * kept; else, while it runs, `state` `ending` once its end is seen but
   * not yet judged (a verdict may follow: core waits a moment only then)
   * or `running`; 404 for a session it doesn't know.
   */
  verdictAnswer(callId: string): {
    status: number;
    body: Record<string, unknown>;
  } {
    const kept = this.verdict(callId);
    if (kept !== undefined) {
      return {
        status: 200,
        body: { verdict: kept.verdict, message: kept.message },
      };
    }
    const running = this.#running.get(callId);
    if (running === undefined) {
      return { status: 404, body: { verdict: null } };
    }
    return {
      status: 200,
      body: { verdict: null, state: running.ending() ? "ending" : "running" },
    };
  }

  /** The verdict on session `callId`, if the App was blamed for it lately. */
  verdict(callId: string): Verdict | undefined {
    const kept = this.#verdicts.get(callId);
    return kept !== undefined && Date.now() - kept.at <= VERDICT_TTL_MS
      ? kept
      : undefined;
  }

  /** A new workerd process, once it listens; throws if it can't start. */
  async #startProcess(): Promise<HostProcess> {
    const start = this.#spawnProcess();
    this.#starts.add(start);
    try {
      return await start;
    } finally {
      this.#starts.delete(start);
    }
  }

  /** Forgets `pid` once it's gone. */
  async #reap(pid: number, exited: Promise<void>): Promise<void> {
    await exited;
    this.#spawned.delete(pid);
  }

  async #spawnProcess(): Promise<HostProcess> {
    this.#next += 1;
    const socket = path.join(this.#dir, `p${this.#next}.sock`);
    rmSync(socket, { force: true });
    const folder = path.join(this.#dir, `p${this.#next}.files`);
    rmSync(folder, { force: true, recursive: true });
    mkdirSync(folder, { mode: 0o700 });
    const child = spawn(
      this.#settings.workerd,
      [
        "serve",
        "--experimental",
        "--control-fd=3",
        `--socket-addr=http=unix:${socket}`,
        `--directory-path=files=${folder}`,
        this.#config,
      ],
      // Its own process group, killed whole (`killGroup`).
      // Its error output read here for V8's heap limit line
      // (`watchOutput`), and passed on.
      { detached: true, stdio: ["ignore", "inherit", "pipe", "pipe"] }
    );
    const output = watchOutput(child.stderr);
    // Errors after it started (a failed signal) are only logged.
    child.on("error", (error) => {
      this.#settings.log({
        event: "sandbox.process_error",
        error: String(error),
      });
    });
    const exited = exitOf(child);
    try {
      // `spawn` or `error` (ENOENT, EACCES, EAGAIN, EMFILE): nothing to kill then.
      await once(child, "spawn");
    } catch (error) {
      await exited;
      throw new Error(`workerd didn't start: ${String(error)}`, {
        cause: error,
      });
    }
    const { pid } = child;
    const { 3: control } = child.stdio;
    if (pid !== undefined && pid > 0) {
      this.#spawned.add(pid);
      void this.#reap(pid, exited);
    }
    if (pid === undefined || pid <= 0 || !(control instanceof Readable)) {
      if (pid !== undefined) {
        killGroup(pid);
      }
      await exited;
      throw new Error(
        "workerd started without a process ID or control descriptor"
      );
    }
    const ready = await listens(
      control,
      AbortSignal.timeout(this.#settings.startupMs)
    );
    if (!ready) {
      killGroup(pid);
      await exited;
      throw new Error(
        `workerd didn't listen within ${this.#settings.startupMs} ms`
      );
    }
    // Stopped while it started: never served, never left behind.
    if (this.#stopping) {
      killGroup(pid);
      await exited;
      throw new Error("The supervisor stopped while workerd started.");
    }
    const host: HostProcess = {
      child,
      pid,
      socket,
      exited,
      gone: false,
      output,
      calls: 0,
      folder,
      files: new Set(),
    };
    this.#live.add(host);
    this.#settings.log({ event: "sandbox.process_started", pid });
    void this.#watch(host);
    return host;
  }

  /** Marks `host` gone once it is, and replaces it if it died idle. */
  async #watch(host: HostProcess): Promise<void> {
    await host.exited;
    host.gone = true;
    rmSync(host.socket, { force: true });
    // Its folder goes with it, and its files are in use no more.
    rmSync(host.folder, { force: true, recursive: true });
    this.store.letGo(host.files);
    host.files.clear();
    // One that held a program, gone while idle: nothing replaces it, as
    // the program's next call loads it again on a fresh process.
    if (this.#dropProgram(host)) {
      this.#live.delete(host);
      this.#settings.log({
        event: "sandbox.process_exited",
        pid: host.pid,
        code: host.child.exitCode,
      });
      this.#released.dispatchEvent(new Event("released"));
      return;
    }
    const at = this.#idle.indexOf(host);
    if (!this.#live.delete(host) || at === -1) {
      // Retired, or busy: its call retires it.
      return;
    }
    this.#idle.splice(at, 1);
    this.#settings.log({
      event: "sandbox.process_exited",
      pid: host.pid,
      code: host.child.exitCode,
    });
    this.#topUp();
  }

  /** Makes `host` idle, for the next call waiting or to come. */
  #release(host: HostProcess): void {
    if (!this.#live.has(host)) {
      return;
    }
    this.#idle.push(host);
    this.#released.dispatchEvent(new Event("released"));
  }

  /**
   * An idle process for one call, or undefined once `signal` aborts first:
   * for a platform program's call (`program`), one that holds it loaded if
   * one is idle, else a fresh one.
   */
  async #acquire(
    signal: AbortSignal,
    reserved?: () => boolean,
    program?: string
  ): Promise<HostProcess | undefined> {
    // Gone already: nothing to wait for, no process to take.
    if (signal.aborted) {
      return undefined;
    }
    // An idle process, while fewer calls run than the pool's size; for a
    // child, past it: each running parent has at most one, so the pool
    // never runs more than twice its size.
    // A process kept for a program holds one of the pool's places while
    // kept: one taken for its program's call keeps that place, and one
    // idle gives its place up (`#giveUpKept`) the moment a call needs a
    // place and none is free.
    const take = (): HostProcess | undefined => {
      const { processes } = this.#settings;
      if (reserved?.() !== true && this.#busy >= processes) {
        return undefined;
      }
      const loaded =
        program === undefined ? undefined : this.#programs.get(program);
      if (
        program !== undefined &&
        loaded !== undefined &&
        this.#dropProgram(loaded)
      ) {
        this.#settings.log({
          event: `sandbox.${keptKind(program)}_reused`,
          pid: loaded.pid,
          program,
        });
        return loaded;
      }
      if (reserved?.() === true) {
        return this.#idle.shift();
      }
      // A place given up comes free once its process is gone (`#letGo`):
      // one at a time, the oldest kept first, and none while one goes.
      const used = (): number => this.#busy + this.#programs.size + this.#dying;
      if (used() >= processes && this.#dying === 0) {
        this.#giveUpKept(program);
      }
      return used() < processes ? this.#idle.shift() : undefined;
    };
    this.#waiting += 1;
    try {
      let host = take();
      while (host === undefined && !this.#stopping && !signal.aborted) {
        try {
          // oxlint-disable-next-line no-await-in-loop -- until a process is free
          await once(this.#released, "released", { signal });
        } catch {
          return undefined;
        }
        host = take();
      }
      if (host !== undefined) {
        this.#busy += 1;
      }
      return host;
    } finally {
      this.#waiting -= 1;
    }
  }

  /** Kills `host` once its one call is over, however it ended. */
  async #retire(host: HostProcess): Promise<void> {
    clearTimeout(host.idleTimer);
    host.idleWatch?.abort();
    this.#live.delete(host);
    killGroup(host.pid);
    await host.exited;
  }

  /**
   * After a call on `host`: kept for its program's next call, if it ran
   * one and ended as asked (`#afterProgramCall`), otherwise killed; then
   * its place is given back.
   */
  async #afterCall(
    host: HostProcess,
    program: string | undefined,
    endedWell: boolean
  ): Promise<void> {
    let kept = false;
    try {
      if (program !== undefined && endedWell) {
        kept = await this.#afterProgramCall(host, program);
      } else {
        await this.#retire(host);
      }
    } finally {
      // No longer a running call's place before it is a kept one's, and
      // only then is anyone waiting woken: none sees it counted twice.
      this.#busy -= 1;
      if (kept && program !== undefined) {
        this.#keepProgram(host, program);
      }
      this.#released.dispatchEvent(new Event("released"));
    }
  }

  /** Gives back `host`, taken for a call that never ran on it. */
  #putBack(host: HostProcess): void {
    if (host.program === undefined) {
      this.#release(host);
    } else {
      this.#keepProgram(host, host.program);
      this.#released.dispatchEvent(new Event("released"));
    }
  }

  /**
   * Lets the idle process kept longest for a program other than `except`
   * go, giving its place up once it is gone: whether there was one.
   */
  #giveUpKept(except: string | undefined): boolean {
    for (const [kept, host] of this.#programs) {
      if (kept !== except && this.#dropProgram(host)) {
        this.#letGo(host, kept, "place");
        return true;
      }
    }
    return false;
  }

  /**
   * Kills `host`, an idle process kept for `program` and taken out of the
   * kept ones already, for `why`: its place counts as used (`#dying`) until
   * it is gone, so no call starts beside the memory it still holds.
   */
  #letGo(host: HostProcess, program: string, why: string): void {
    this.#settings.log({
      event: `sandbox.${keptKind(program)}_replaced`,
      pid: host.pid,
      program,
      why,
    });
    this.#dying += 1;
    void (async () => {
      try {
        await this.#retire(host);
      } finally {
        this.#dying -= 1;
        this.#released.dispatchEvent(new Event("released"));
      }
    })();
  }

  /** Takes `host` out of the programs' idle processes: whether it was one. */
  #dropProgram(host: HostProcess): boolean {
    const { program } = host;
    if (program === undefined || this.#programs.get(program) !== host) {
      return false;
    }
    clearTimeout(host.idleTimer);
    host.idleWatch?.abort();
    this.#programs.delete(program);
    return true;
  }

  /**
   * After a platform program's call that ended as asked on `host`: kept,
   * holding `program` loaded, for that program's next call alone, unless
   * it served as many calls as one may, kept more memory than one may,
   * another process holds the program already (one each), or the
   * supervisor is stopping: whether it is, as its caller keeps it once its
   * call's place is given back. A call that ended any other way (a stop, a
   * crash, its caller gone) never comes here: its process goes.
   */
  async #afterProgramCall(
    host: HostProcess,
    program: string
  ): Promise<boolean> {
    host.calls += 1;
    const { usageProbe, log } = this.#settings;
    const { maxCalls, maxRssBytes } = this.#keptBounds(program);
    let why: string | undefined;
    if (this.#stopping || host.gone) {
      why = "gone";
    } else if (host.program !== undefined && host.program !== program) {
      // Never another program's: a process holds the one it first loaded.
      why = "another program";
    } else if (this.#programs.has(program)) {
      why = "held";
    } else if (host.calls >= maxCalls) {
      why = "calls";
    } else {
      const usage = await processUsage(usageProbe, host.pid, () => host.gone);
      if (usage.kind !== "usage") {
        why = "unread";
      } else if (usage.rssBytes > maxRssBytes) {
        why = "memory";
      }
    }
    if (why !== undefined) {
      log({
        event: `sandbox.${keptKind(program)}_replaced`,
        pid: host.pid,
        program,
        why,
      });
      await this.#retire(host);
      return false;
    }
    host.program = program;
    return true;
  }

  /**
   * Keeps `host` idle with `program` loaded, until its next call, its idle
   * time is up, or a call needs its place (`#giveUpKept`). Its caller wakes
   * those waiting for a place. A program's process of an earlier release
   * is let go the same way, holding a place as any kept process does.
   * Checked and kept with nothing awaited between: of two calls of one
   * program whose last checks overlapped (`#afterProgramCall` reads the
   * process's memory), one is kept and the other let go, its place held
   * until it is gone (`#letGo`).
   */
  #keepProgram(host: HostProcess, program: string): void {
    if (!this.#live.has(host)) {
      // Gone already, and its place with it.
      return;
    }
    if (this.#stopping || this.#programs.has(program)) {
      this.#letGo(host, program, this.#stopping ? "gone" : "held");
      return;
    }
    this.#programs.set(program, host);
    const { log } = this.#settings;
    const { idleMs } = this.#keptBounds(program);
    log({ event: `sandbox.${keptKind(program)}_kept`, pid: host.pid, program });
    host.idleTimer = setTimeout(() => {
      if (this.#dropProgram(host)) {
        this.#letGo(host, program, "idle");
      }
    }, idleMs);
    host.idleTimer.unref();
    if (isRelease(program)) {
      this.#watchIdle(host, program);
    }
  }

  /**
   * How long a process kept for `key` is kept, for how many calls, and
   * with how much memory left after one: a program's bounds, or an App
   * release's.
   */
  #keptBounds(key: string): {
    maxCalls: number;
    maxRssBytes: number;
    idleMs: number;
  } {
    const settings = this.#settings;
    return isRelease(key)
      ? {
          maxCalls: settings.releaseMaxCalls,
          maxRssBytes: settings.releaseMaxRssBytes,
          idleMs: settings.releaseIdleMs,
        }
      : {
          maxCalls: settings.programMaxCalls,
          maxRssBytes: settings.programMaxRssBytes,
          idleMs: settings.programIdleMs,
        };
  }

  /**
   * Watches `host`, kept idle for App release `key`, until it is taken for
   * a call or gone: what its calls left running (a timer, a loop it
   * scheduled) that uses more CPU time than `releaseIdleCpuMs`, or more
   * memory than a kept release or call may, or can't be read, lets it go at once, as no
   * call's bounds watch it then. A program's process runs core's own code
   * alone, and isn't watched so.
   */
  #watchIdle(host: HostProcess, key: string): void {
    const watch = new AbortController();
    host.idleWatch = watch;
    const {
      releaseIdleCpuMs,
      memoryLimitBytes,
      releaseMaxRssBytes,
      memoryPollMs,
    } = this.#settings;
    void this.#watchUsage(
      host,
      watch.signal,
      {
        cpuLimitMs: releaseIdleCpuMs,
        // What it may keep between calls (`releaseMaxRssBytes`), as its
        // last call's end checked it: grown past that while idle, it goes.
        memoryLimitBytes: Math.min(memoryLimitBytes, releaseMaxRssBytes),
        // Read less often than a call's: nothing waits on an idle one.
        pollMs: Math.max(memoryPollMs, idleWatchPollMs),
      },
      (why) => {
        if (!watch.signal.aborted && this.#dropProgram(host)) {
          this.#letGo(host, key, `idle ${why}`);
        }
      }
    );
  }

  /** Starts replacements until idle and starting processes fill the pool. */
  #topUp(): void {
    while (
      !this.#stopping &&
      this.#idle.length + this.#pending < this.#settings.processes
    ) {
      this.#pending += 1;
      void this.#replace();
    }
  }

  /** Starts one process, waiting longer after each failure, until it's in the pool. */
  async #replace(): Promise<void> {
    let delay = RESTART_DELAY_MS;
    try {
      while (!this.#stopping) {
        try {
          // oxlint-disable-next-line no-await-in-loop -- tried until one starts
          this.#release(await this.#startProcess());
          return;
        } catch (error) {
          if (this.#stopping) {
            return;
          }
          this.#settings.log({
            event: "sandbox.process_failed",
            error: String(error),
            retryInMs: delay,
          });
          // oxlint-disable-next-line no-await-in-loop -- waits between tries
          await sleep(delay);
          delay = Math.min(delay * 2, MAX_RESTART_DELAY_MS);
        }
      }
    } finally {
      this.#pending -= 1;
    }
  }
}

/** Relays one session; a failure of the supervisor closes it. */
const relaySession = async (
  pool: SandboxPool,
  request: IncomingMessage,
  client: Socket,
  head: Buffer
): Promise<void> => {
  try {
    await pool.session(request, client, head);
  } catch {
    client.destroy();
  }
};

/** Answers core's requests of the package-file store: which files it lacks, a file to keep, and a session's files to link. */
const answerStore = async (
  pool: SandboxPool,
  pathname: string,
  request: IncomingMessage,
  response: ServerResponse
): Promise<boolean> => {
  if (pathname === "/files" && request.method === "POST") {
    const asked = parsedAs(filesAsked, await readBytes(request, maxListBytes));
    if (asked === undefined) {
      send(response, 400, refusal("The list of files isn't one."));
    } else {
      const missing = pool.store.missing(asked.map(({ sha256 }) => sha256));
      send(response, 200, JSON.stringify({ missing }));
    }
    return true;
  }
  const stored = /^\/files\/(?<sha256>[0-9a-f]{64})$/u.exec(pathname)?.groups
    ?.sha256;
  if (stored !== undefined && request.method === "PUT") {
    const size = Number(request.headers["content-length"]);
    if (!Number.isInteger(size) || size < 0 || size > maxFileBytes) {
      send(response, 413, refusal("The file is too large."));
      request.resume();
      return true;
    }
    const outcome = await pool.store.put(stored, size, request);
    if (outcome === "stored") {
      send(response, 200, "{}");
    } else if (outcome === "changed") {
      send(response, 422, refusal("The file isn't the bytes it was named by."));
    } else if (outcome === "full") {
      send(response, 503, refusal("The sandbox's file store is full."));
    } else {
      send(response, 503, refusal("The sandbox couldn't store the file."));
    }
    return true;
  }
  const linkTo = /^\/link\/(?<id>[^/]+)$/u.exec(pathname)?.groups?.id;
  if (linkTo !== undefined && request.method === "POST") {
    const wanted = parsedAs(
      filesLinked,
      await readBytes(request, maxListBytes)
    );
    if (wanted === undefined) {
      send(response, 400, refusal("The list of files isn't one."));
    } else {
      send(response, pool.link(linkTo, wanted), "{}");
    }
    return true;
  }
  return false;
};

/** Where core says a session is over: `/cancel/<id>` or `/end/<id>`. */
const sessionEnding = /^\/(?<how>cancel|end)\/(?<id>[^/]+)$/u;

/** Answers one request to the supervisor. */
const answerRequest = async (
  pool: SandboxPool,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> => {
  const { pathname } = new URL(request.url ?? "/", "http://sandbox");
  if (pathname === "/health" && request.method === "GET") {
    const { health } = pool;
    send(
      response,
      health.status === "down" ? 503 : 200,
      JSON.stringify(health)
    );
    return;
  }
  const verdictOf = /^\/verdict\/(?<id>[^/]+)$/u.exec(pathname)?.groups?.id;
  if (verdictOf !== undefined && request.method === "GET") {
    const { status, body } = pool.verdictAnswer(verdictOf);
    send(response, status, JSON.stringify(body));
    return;
  }
  // Core gave up on a session (`cancel`), or is done with it (`end`).
  const ending = sessionEnding.exec(pathname)?.groups;
  if (ending?.id !== undefined && request.method === "POST") {
    const found =
      ending.how === "cancel" ? pool.cancel(ending.id) : pool.finish(ending.id);
    send(response, found ? 200 : 404, "{}");
    request.resume();
    return;
  }
  try {
    if (await answerStore(pool, pathname, request, response)) {
      return;
    }
  } catch {
    send(response, 500, refusal("The supervisor failed."));
    return;
  }
  if (pathname !== "/call" || request.method !== "POST") {
    send(response, 404, refusal("Not found."));
    request.resume();
    return;
  }
  try {
    await pool.call(request, response);
  } catch {
    send(response, 500, refusal("The supervisor failed."));
  }
};

/** How long a connection idle between requests is kept: about a second. */
const KEEP_ALIVE_MS = 1000;

/** The most processes a pool may have: each is a workerd of its own. */
export const maxProcesses = 64;

/** The supervisor's directory's prefix, and its socket's name in it. */
const dirPrefix = "grasp-sandbox-";
const supervisorSocket = "supervisor.sock";
const builderSocketName = "builder.sock";

/**
 * The longest path a Unix socket may have, in bytes: `sun_path` less its
 * NUL, 108 on Linux and 104 on macOS and the BSDs. Every process's socket
 * (`pN.sock`) is shorter than the supervisor's.
 */
const maxSocketPathBytes = process.platform === "linux" ? 107 : 103;

const wholeNumber = /^\d+$/u;

/**
 * What runs in this process's pools and its package builder, which dies
 * with it: each pool's workerd, and the builder's build under way.
 */
const runningPools = new Set<Pick<SandboxPool, "killAll">>();
const fatalSignals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

const killRunning = (): void => {
  for (const pool of runningPools) {
    pool.killAll();
  }
};

/**
 * On a signal that would end this process: kill every pool's workerd (they
 * are detached, so nothing else would). Handlers this process set itself
 * still run, ours beside them, and decide what follows; with none, the
 * signal is raised again to end the process as it would have.
 */
const onFatalSignal = (signal: NodeJS.Signals): void => {
  killRunning();
  const others = process
    .listeners(signal)
    .filter((listener) => listener !== onFatalSignal);
  if (others.length === 0) {
    for (const fatal of fatalSignals) {
      process.off(fatal, onFatalSignal);
    }
    process.off("exit", killRunning);
    process.kill(process.pid, signal);
  }
};

/** Kills what `pool` runs when this process exits or is signalled to end. */
const watchProcess = (pool: Pick<SandboxPool, "killAll">): void => {
  if (runningPools.size === 0) {
    process.on("exit", killRunning);
    for (const signal of fatalSignals) {
      process.on(signal, onFatalSignal);
    }
  }
  runningPools.add(pool);
};

const unwatchProcess = (pool: Pick<SandboxPool, "killAll">): void => {
  runningPools.delete(pool);
  if (runningPools.size === 0) {
    process.off("exit", killRunning);
    for (const signal of fatalSignals) {
      process.off(signal, onFatalSignal);
    }
  }
};

/**
 * Whether `stat`, an `lstat` of a path, is a real directory (no link to
 * one) that this process's user owns: what it may make its own or remove
 * (`ownBuilderFolder`, `clearLeftovers`).
 */
const ownDirectory = (stat: Stats): boolean => {
  const uid = process.getuid?.();
  return (
    stat.isDirectory() &&
    !stat.isSymbolicLink() &&
    (uid === undefined || stat.uid === uid)
  );
};

/**
 * Makes `folder` the package builder's own, mode 0700, whether it was
 * there already or not, so no other user on the host reads or changes a
 * build core then keeps for good. A sandbox process that escaped V8 runs
 * as this same user, which this doesn't stop (the same-user limit). One
 * it can't make is left to the builder, which names `--builder-dir`; one
 * that is a link, or not a directory this user owns, is refused, naming
 * it too.
 */
const ownBuilderFolder = (named: string): void => {
  // Resolved, so a trailing slash can't have a link read as its target.
  const folder = path.resolve(named);
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
  } catch {
    return;
  }
  const refused = (why: string, cause?: unknown): Error =>
    new Error(
      `The package builder's folder ${folder} (--builder-dir) ${why}. Give it a folder of its own that this user owns.`,
      { cause }
    );
  if (!ownDirectory(lstatSync(folder))) {
    throw refused("is a link, or not a directory this user owns");
  }
  try {
    chmodSync(folder, 0o700);
  } catch (error) {
    throw refused("can't be made its own", error);
  }
};

/**
 * The package builder, building in `builderDir` (a folder of its own in
 * `dir` unless named), fetching from `packagesUrl` (npm's registry unless
 * named), its socket held to the sandbox's timeouts.
 */
const servedBuilder = (
  dir: string,
  { packagesUrl = npmRegistry, builderDir }: Partial<Settings>
): ServedBuilder => {
  const workDir = builderDir ?? path.join(dir, "builder");
  ownBuilderFolder(workDir);
  const builder = serveBuilder({
    workDir,
    packagesUrl,
    setting: "--builder-dir",
  });
  // Its builds, running and waiting, each one connection, and `/version`
  // and slack: 8.
  builder.server.maxConnections = builderLimits.waitingBuilds + 1 + 8;
  builder.server.keepAliveTimeout = KEEP_ALIVE_MS;
  builder.server.headersTimeout = HEADERS_TIMEOUT_MS;
  builder.server.requestTimeout = REQUEST_TIMEOUT_MS;
  return builder;
};

/** Whether a supervisor answers on `socket`: one that crashed left it behind, answering no one. */
const answers = async (socket: string): Promise<boolean> => {
  const probe = connect(socket);
  try {
    await once(probe, "connect");
    return true;
  } catch {
    return false;
  } finally {
    probe.destroy();
  }
};

/**
 * Removes what supervisors that ended without stopping (a crash, a kill)
 * left in `parent`: each directory of theirs whose socket answers no one,
 * its package files with it. Only a real directory this user owns, whose
 * socket is a socket: one still starting, its socket not there yet, is
 * left alone, as is anything else of their name. One it can't remove is
 * logged and left, never stopping this one from starting.
 */
const clearLeftovers = async (
  parent: string,
  log: Settings["log"]
): Promise<void> => {
  const sockets = readdirSync(parent)
    .filter((name) => name.startsWith(dirPrefix))
    .flatMap((name) => {
      const dir = path.join(parent, name);
      const socket = path.join(dir, supervisorSocket);
      try {
        return ownDirectory(lstatSync(dir)) && lstatSync(socket).isSocket()
          ? [socket]
          : [];
      } catch {
        return [];
      }
    });
  const answered = await Promise.all(sockets.map(answers));
  for (const [at, socket] of sockets.entries()) {
    if (answered[at] !== true) {
      try {
        rmSync(path.dirname(socket), { force: true, recursive: true });
      } catch (error) {
        log({
          event: "sandbox.leftover_kept",
          dir: path.dirname(socket),
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
};

/** Starts the supervisor, once its processes all serve. */
export const startSandboxSupervisor = async (
  options: SandboxSupervisorOptions
): Promise<SandboxSupervisor> => {
  const settings: Settings = {
    ...defaults,
    parent: tmpdir(),
    ...options,
    log:
      options.log ??
      ((event) => {
        process.stderr.write(`${JSON.stringify(event)}\n`);
      }),
  };
  // A pool of none would serve nothing and still look started.
  if (
    !Number.isInteger(settings.processes) ||
    settings.processes < 1 ||
    settings.processes > maxProcesses
  ) {
    throw new Error(
      `The sandbox's processes must be a whole number from 1 to ${maxProcesses}, not ${String(settings.processes)}.`
    );
  }
  // An owner's share is at least one process and at most the whole pool.
  if (
    settings.maxPerOwner !== undefined &&
    (!Number.isInteger(settings.maxPerOwner) ||
      settings.maxPerOwner < 1 ||
      settings.maxPerOwner > settings.processes)
  ) {
    throw new Error(
      `The sandbox's maxPerOwner must be a whole number from 1 to its processes, not ${String(settings.maxPerOwner)}.`
    );
  }
  // A sub-owner's share is at least one place and at most its owner's.
  const ownerShare = settings.maxPerOwner ?? Math.ceil(settings.processes / 2);
  if (
    settings.maxPerSubOwner !== undefined &&
    (!Number.isInteger(settings.maxPerSubOwner) ||
      settings.maxPerSubOwner < 1 ||
      settings.maxPerSubOwner > ownerShare)
  ) {
    throw new Error(
      `The sandbox's maxPerSubOwner must be a whole number from 1 to its maxPerOwner, not ${String(settings.maxPerSubOwner)}.`
    );
  }
  // A bound that isn't a positive number (NaN, say) would bound nothing.
  for (const name of [
    "memoryLimitBytes",
    "maxMemoryLimitBytes",
    "memoryPollMs",
    "maxDeadlineMs",
    "maxWaitMs",
    "maxCallBytes",
    "maxAnswerBytes",
    "startupMs",
    "programMaxCalls",
    "programMaxRssBytes",
    "programIdleMs",
    "releaseMaxCalls",
    "releaseMaxRssBytes",
    "releaseIdleMs",
    "releaseIdleCpuMs",
  ] as const) {
    const value = settings[name];
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error(
        `The sandbox's ${name} must be a positive number, not ${String(value)}.`
      );
    }
  }
  // A session that asks for more never gets less than App code does.
  settings.maxMemoryLimitBytes = Math.max(
    settings.maxMemoryLimitBytes,
    settings.memoryLimitBytes
  );
  // No App code runs where memory can't be bounded.
  await checkUsageProbe(settings.usageProbe);
  // Checked before anything starts: past the limit, workerd would only say
  // it didn't listen.
  const longest = path.join(
    settings.parent,
    `${dirPrefix}XXXXXX`,
    supervisorSocket
  );
  if (Buffer.byteLength(longest) > maxSocketPathBytes) {
    throw new Error(
      `The sandbox's socket path is too long: ${longest} is ${Buffer.byteLength(longest)} bytes, and a Unix socket's path may be at most ${maxSocketPathBytes} on ${process.platform}. Give it a shorter parent directory.`
    );
  }
  // What supervisors before it left behind, should one have crashed.
  await clearLeftovers(settings.parent, settings.log);
  // Its own directory, for its sockets, the host's files and the package
  // files: no other user may reach anything in it.
  const dir = mkdtempSync(path.join(settings.parent, dirPrefix));
  chmodSync(dir, 0o700);
  const socket = path.join(dir, supervisorSocket);
  const builderSocket = path.join(dir, builderSocketName);
  let builder: ServedBuilder;
  try {
    builder = servedBuilder(dir, settings);
  } catch (error) {
    rmSync(dir, { force: true, recursive: true });
    throw error;
  }
  const pool = new SandboxPool(settings, dir);
  const server: Server = createServer((request, response) => {
    void answerRequest(pool, request, response);
  });
  // A session is a WebSocket, upgraded at `/session`.
  server.on(
    "upgrade",
    (request: IncomingMessage, client: Socket, head: Buffer) => {
      // Node hands over an upgraded socket with no `error` listener of its
      // own, and its error, unheard, ends this process. Core may leave at
      // any point (a run cancelled while its session waits for a place):
      // a refusal written to it then fails (EPIPE), or its reset is read
      // (ECONNRESET). Its close says it left; its error says nothing more.
      client.on("error", ignore);
      const { pathname } = new URL(request.url ?? "/", "http://sandbox");
      if (pathname !== "/session") {
        client.destroy();
        return;
      }
      void relaySession(pool, request, client, head);
    }
  );
  // What may hold a connection at once, with C = processes + maxWaiting:
  // - calls and sessions, running or waiting for a process, their owner's
  //   room or their parent's child place: at most C (`#full`), one
  //   connection each;
  // - core's word on each of them: one `/end`, `/cancel` or `/verdict` (the
  //   last after a kill, once the session's own is gone) at a time, as
  //   core asks one after the other for a call: at most C more;
  // - refusals on their way out, closed as written, and connections idle
  //   between requests, closed after `keepAliveTimeout`: a burst of up to C
  //   more within that second;
  // - core storing a call's package files before it asks for a place, one
  //   request at a time for each: at most C more;
  // - `/health` and slack: 8.
  // The control endpoints then always find room. A lost `/end` costs
  // nothing either: core's close frame ends the session as well.
  server.maxConnections = 4 * (settings.processes + settings.maxWaiting) + 8;
  server.keepAliveTimeout = KEEP_ALIVE_MS;
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  watchProcess(pool);
  const building = { killAll: builder.kill };
  watchProcess(building);
  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) {
      return;
    }
    stopped = true;
    unwatchProcess(pool);
    unwatchProcess(building);
    if (server.listening) {
      server.close();
    }
    if (builder.server.listening) {
      builder.server.close();
      builder.server.closeAllConnections();
    }
    await builder.stop();
    await pool.stop();
    rmSync(dir, { force: true, recursive: true });
  };
  try {
    await pool.start();
    server.listen(socket);
    await once(server, "listening");
    builder.server.listen(builderSocket);
    await once(builder.server, "listening");
  } catch (error) {
    await stop();
    throw error;
  }
  return {
    dir,
    socket,
    builderSocket,
    pids: () => pool.pids,
    stats: () => pool.stats,
    stop,
  };
};

// Run on its own, as on-prem runs it beside core: says where it listens,
// and stops its processes on SIGTERM and SIGINT.
if (import.meta.main) {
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
}
