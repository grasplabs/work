/**
 * The pool's workerd processes: started, handed to one call at a time, kept
 * loaded for a platform program's or an App release's next call, and
 * killed. Which calls get one, and how each is served, is pool.ts's.
 */
import { spawn } from "node:child_process";
import { once, setMaxListeners } from "node:events";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";

import { watchHost } from "./guard.ts";
import { writeSandboxHost } from "./host-files.ts";
import { isRelease, keptKind } from "./names.ts";
import { exitOf, killGroup, listens, watchOutput } from "./process.ts";
import type { HostProcess } from "./process.ts";
import type { Settings } from "./settings.ts";
import { PackageStore } from "./store.ts";
import { processUsage } from "./usage.ts";

/** The first and the longest wait before starting a process again after one failed to. */
const RESTART_DELAY_MS = 500;
const MAX_RESTART_DELAY_MS = 30_000;

/** How often, at least, an App release's kept process's usage is read while idle (`#watchIdle`). */
const idleWatchPollMs = 500;

/** The pool's processes, and the places their calls take. */
export class SandboxProcesses {
  readonly #settings: Settings;
  readonly #dir: string;
  /** The package files its calls load, by SHA-256 (store.ts). */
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
   * wait (`topUp`), so the pool holds up to twice `processes` workerd at
   * rest, and three times with as many child sessions running, each on a
   * process past the pool's size.
   */
  #busy = 0;
  /** Kept processes let go whose places come free once they are gone (`#letGo`). */
  #dying = 0;
  /** Replacements being started, toward `processes` idle at all times. */
  #pending = 0;
  #stopping = false;
  /** Every workerd started and not yet gone, serving or still starting. */
  readonly #spawned = new Set<number>();
  /** Starts under way, which `stop` waits for. */
  readonly #starts = new Set<Promise<HostProcess>>();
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
    // Every waiting call listens; there may be many.
    setMaxListeners(0, this.#released);
  }

  get pids(): number[] {
    return [...this.#live].map(({ pid }) => pid);
  }

  /** Calls waiting for a process, and the kept processes idle between their calls. */
  get stats(): { waiting: number; programs: number; releases: number } {
    const releases = [...this.#programs.keys()].filter(isRelease).length;
    return {
      waiting: this.#waiting,
      programs: this.#programs.size - releases,
      releases,
    };
  }

  /** Whether the supervisor is stopping, which kills every process. */
  get stopping(): boolean {
    return this.#stopping;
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

  /** Kills every process; no call gets one after. */
  async stop(): Promise<void> {
    this.#stopping = true;
    const live = [...this.#live];
    this.#live.clear();
    this.#idle.length = 0;
    for (const host of this.#programs.values()) {
      clearTimeout(host.idleTimer);
      host.idleWatch?.abort();
    }
    this.#programs.clear();
    this.wake();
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

  /** Has every call waiting for a process or a place look again. */
  wake(): void {
    this.#released.dispatchEvent(new Event("released"));
  }

  /** Settles at the next `wake`; rejects once `signal` aborts first. */
  async woken(signal: AbortSignal): Promise<void> {
    await once(this.#released, "released", { signal });
  }

  /**
   * Links `wanted` into `host`'s folder, all or none, in one step with
   * the check that it isn't gone, so its files are let go of as it goes:
   * whether the store held them all. Throws, nothing linked, should a
   * link fail.
   */
  link(host: HostProcess, wanted: readonly string[]): boolean {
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
      this.wake();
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
    this.topUp();
  }

  /** Makes `host` idle, for the next call waiting or to come. */
  #release(host: HostProcess): void {
    if (!this.#live.has(host)) {
      return;
    }
    this.#idle.push(host);
    this.wake();
  }

  /**
   * An idle process for one call, or undefined once `signal` aborts first:
   * for a platform program's call (`program`), one that holds it loaded if
   * one is idle, else a fresh one.
   */
  async acquire(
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
          await this.woken(signal);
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
  async afterCall(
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
      this.wake();
    }
  }

  /** Gives back `host`, taken for a call that never ran on it. */
  putBack(host: HostProcess): void {
    this.#busy -= 1;
    if (host.program === undefined) {
      this.#release(host);
    } else {
      this.#keepProgram(host, host.program);
      this.wake();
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
        this.wake();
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
    void watchHost(
      this.#settings,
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
  topUp(): void {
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
