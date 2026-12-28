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
 * checker, Ultracite: `sandboxProgramHeader`) and an App release's functions
 * (`sandboxReleaseHeader`) are the exceptions, as hosted keeps them warm: a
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
 *   Core's own platform code (the page compiler, the bundler)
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
 *   name a program (`sandboxProgramHeader`), whose key names the program and its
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
 *   sandbox/platform-sandbox.ts, `programKey`).
 * - An App's process carries something of one call into another App's,
 *   another kind's or another release's call. A top-level session may
 *   name the App release whose function it runs (`sandboxReleaseHeader`): core's
 *   key of the isolate Cloudflare would keep warm for it (its App, what it
 *   runs for, its server code's and core's modules' hashes:
 *   apps/core/src/apps/functions/release-runner.ts `releaseKeyOf`). The
 *   supervisor keeps its process for that key bound to the session's owner
 *   (`releaseOf`), so it serves that owner's release's calls alone, as a
 *   program's does (above), never another's, a program's or a child session's,
 *   which always get a fresh process. Between two calls it keeps the App's
 *   module state, as the warm isolate does on Cloudflare: what crosses is
 *   what crosses there (apps/core/src/apps/functions/release-runner.ts). It
 *   goes, never to serve again, once a call on it crashed, passed a bound or
 *   was given up on, or core didn't say it was over; after `releaseMaxCalls`,
 *   once a call left it past `releaseMaxRssBytes`, after `releaseIdleMs` idle,
 *   and at once should what a call left running use more than
 *   `releaseIdleCpuMs` of CPU time, or more memory than a call may, while
 *   it waits (processes.ts, `#watchIdle`), where no call's bounds watch
 *   it. It holds a place of the pool as a program's process does, given up for a call
 *   that needs one, oldest first.
 * - The supervisor goes away. Its processes are killed on its exit, and on
 *   SIGTERM or SIGINT when run on its own (`node packages/sandbox/src/main.ts`).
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
 * unavailable to core (apps/core/src/sandbox/host-client.ts), never the App's
 * fault.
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
import { once } from "node:events";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server } from "node:http";
import type { Socket } from "node:net";
import path from "node:path";

import { npmRegistry, serveBuilder } from "@grasp-os/builder/serve";
import type { ServedBuilder } from "@grasp-os/builder/serve";
import { builderLimits } from "@grasp-os/builder/settings";

import { unwatchProcess, watchProcess } from "./exit.ts";
import {
  builderSocketName,
  clearLeftovers,
  dirPrefix,
  maxSocketPathBytes,
  ownBuilderFolder,
  supervisorSocket,
} from "./folders.ts";
import { ignore } from "./http.ts";
import { SandboxPool } from "./pool.ts";
import type { SandboxStats } from "./pool.ts";
import { answerRequest, relaySession } from "./routes.ts";
import { settingsOf } from "./settings.ts";
import type { SandboxSupervisorOptions, Settings } from "./settings.ts";
import { checkUsageProbe } from "./usage.ts";

/** How long a client may take to send a call's headers, and all of it. */
const HEADERS_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 30_000;

/** How long a connection idle between requests is kept: about a second. */
const KEEP_ALIVE_MS = 1000;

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

/** Starts the supervisor, once its processes all serve. */
export const startSandboxSupervisor = async (
  options: SandboxSupervisorOptions
): Promise<SandboxSupervisor> => {
  const settings = settingsOf(options);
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
  //   room or their parent's child place: at most C (pool.ts, `#full`),
  //   one connection each;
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
