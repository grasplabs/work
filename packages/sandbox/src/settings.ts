/**
 * What the supervisor is told, its defaults, and the bounds nothing sets.
 */
import { tmpdir } from "node:os";

import { defaultUsageProbe } from "./usage.ts";
import type { UsageProbe } from "./usage.ts";

/** What the supervisor is told; every field but `workerd` has a default. */
export interface SandboxSupervisorOptions {
  /** The workerd binary: `nativeWorkerd` (host-files.ts) for this repo's. */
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
   * The most a session may ask for (`sandboxMemoryHeader`): core's platform code
   * (the page compiler, the bundler) needs more than App code.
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

export const MIB = 1024 * 1024;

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
   * (processes.ts, `topUp`): up to twice `processes` workerd at rest,
   * every place kept, and three times with as many child sessions running.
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

export type Settings = typeof defaults & {
  workerd: string;
  parent: string;
  maxPerOwner?: number;
  maxPerSubOwner?: number;
  log: (event: Record<string, unknown>) => void;
  packagesUrl?: string;
  builderDir?: string;
};

/** The most processes a pool may have: each is a workerd of its own. */
export const maxProcesses = 64;

/** `options` over the defaults; throws, naming the setting, where one would bound nothing. */
export const settingsOf = (options: SandboxSupervisorOptions): Settings => {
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
  return settings;
};
