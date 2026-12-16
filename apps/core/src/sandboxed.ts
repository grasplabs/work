import { versionErrors } from "@grasp-os/shared/app-releases";
import { isRecord } from "@grasp-os/shared/json";
import { log } from "@grasp-os/shared/log";
import { quietLoader } from "@grasp-os/shared/quiet-loader";
import { tracing } from "cloudflare:workers";
import { z } from "zod";

import {
  sandboxDeadlineHeader,
  sandboxUnstartedHeader,
  sandboxWaitHeader,
} from "./sandbox-headers.ts";
import { sandbox } from "./sandbox.ts";
import type { PackageFiles, ServerPackage } from "./server-packages.ts";

// Running an env-less untrusted isolate (an App's inspection, app-releases.ts)
// with a bound on its time, on either profile. Threat model, and how each
// is closed:
// - App code never returns (a busy loop in its module startup or in the
//   method called), to stall core. On Cloudflare the runtime ends it at
//   `sandbox.limits.cpuMs`. Plain workerd enforces no CPU limit and runs a
//   process's requests on one thread, so there the loop would hold all of
//   core: on-prem binds `SANDBOX_HOST`, a supervisor
//   (scripts/workerd-sandbox.ts) serving the sandbox host
//   (on-prem/sandbox-host.ts) in a pool of workerd processes of its own. It
//   kills the process whose call runs past {@link sandboxDeadlineMs}, uses
//   too much memory or crashes, and answers so: a refusal of the App's code.
// - A deployment off Cloudflare forgets `SANDBOX_HOST`, and App code runs in
//   core unbounded again. Refused: without it, only `RUNTIME_PROFILE`
//   `cloudflare` runs App code in core, or an explicit
//   `SANDBOX_IN_PROCESS=unbounded` (tests and local development, which
//   accept that a busy loop holds them).
// - App code makes its failure look like an outage (an answer of nothing,
//   or of something else than text). Every well-formed answer the
//   supervisor gives is the App's: only a failed transport, another status
//   than 200 (a proxy's 504 too) or a body that isn't one makes the sandbox
//   unavailable (`SandboxUnavailableError`).
// - The supervisor itself is gone or stuck. Core gives up a little past the
//   longest the supervisor may take (the wait for a process, then the
//   deadline) on its own clock, which nothing in the sandbox can hold.
// - App code answers more than core should read. The supervisor bounds the
//   answer; the caller bounds what it takes from it.
// Only isolates with no env go to the sandbox host: a stub can't cross a
// process (workerd: "RpcStub cannot be serialized in this context").

/**
 * How long an untrusted call may run on the sandbox host before its process
 * is killed: the sandbox's CPU limit, which Cloudflare's runtime enforces.
 * Wall time is never less than CPU time, so on-prem is never looser.
 */
export const sandboxDeadlineMs = sandbox.limits.cpuMs;

/** How long a call may wait for a free sandbox process before it's refused. */
export const sandboxWaitMs = 3000;

/** How much longer than the supervisor may take core waits for its answer. */
const backstopMs = 2000;

/** What a sandboxed call reads from core's env (src/env.d.ts). */
export type SandboxedEnv = Pick<
  Env,
  | "LOADER"
  | "RUNTIME_PROFILE"
  | "SANDBOX_HOST"
  | "SANDBOX_DEADLINE_MS"
  | "SANDBOX_IN_PROCESS"
>;

/** The isolate a call runs in: no env and no network, whatever runs it. */
export interface SandboxedWorker {
  mainModule: string;
  modules: Record<string, string>;
  /** Whether it gets `AsyncLocalStorage` alone of Node.js (`nodejs_als`). */
  asyncContext?: boolean;
  /**
   * The package files the isolate takes with `modules`: on-prem stored on
   * the sandbox host and named in the call (sandboxed.ts `storedOnHost`), otherwise
   * loaded right before they go where it runs (server-packages.ts). What
   * either throws, the call throws as it is.
   */
  packages?: PackageFiles;
}

/** The sandbox didn't answer, or can't run here: nothing the App's code did. */
export class SandboxUnavailableError extends Error {
  override name = "SandboxUnavailableError";
  /**
   * The status the sandbox host refused with, where it refused (503: no
   * room in its pool, or no process free in time); undefined otherwise.
   */
  readonly status: number | undefined;
  /**
   * Whether the App's code may have started: false only where it surely
   * didn't (no sandbox here, or a session refused before its call was
   * sent). A call that may have started may have changed something, so
   * its caller must not take it for one that ran nothing.
   */
  readonly started: boolean;

  constructor(
    message: string,
    options?: ErrorOptions & { status?: number; started?: boolean }
  ) {
    super(message, options);
    this.status = options?.status;
    this.started = options?.started ?? true;
  }
}

/** The call's deadline: {@link sandboxDeadlineMs}, or less where tests set it. */
const deadlineOf = (env: SandboxedEnv): number => {
  const set = Number(env.SANDBOX_DEADLINE_MS);
  return Number.isInteger(set) && set > 0 && set < sandboxDeadlineMs
    ? set
    : sandboxDeadlineMs;
};

/** Disposes `value` if it is disposable, as an RPC call's promise is. */
const disposeOf = (value: unknown): void => {
  const dispose: unknown =
    isRecord(value) || typeof value === "function"
      ? Reflect.get(value, Symbol.dispose)
      : undefined;
  if (typeof dispose === "function") {
    Reflect.apply(dispose, value, []);
  }
};

/** Calls `method` on a stub with `args`, as an RPC stub answers any method name. */
export const callStub = async (
  stub: unknown,
  method: string,
  args: readonly unknown[] = []
): Promise<unknown> => {
  const fn: unknown =
    isRecord(stub) || typeof stub === "function"
      ? Reflect.get(stub, method)
      : undefined;
  if (typeof fn !== "function") {
    throw new TypeError(`The entrypoint has no method ${method}.`);
  }
  const call: unknown = Reflect.apply(fn, stub, [...args]);
  try {
    return await call;
  } finally {
    // Released once it settled, however it settled, not when its promise
    // is collected: the answer is data, which outlives the call, and a
    // callee that answered with a disposer of its own (or a stub) is held
    // until then. No caller keeps a stub from an answer: the platform's
    // programs and App code answer data. A result collected unreleased
    // makes workerd warn from inside the collection, which crashed
    // workerd 1.20261104.1 with a debugger attached; a call that rejected
    // held the isolate's session before 1.20261010.1
    // (cloudflare/workerd#7637), which then aborted the isolate as hung.
    disposeOf(call);
  }
};

/**
 * What the supervisor answered for the App's code: its result, or an error
 * with why it failed (it threw, ran past its time, used too much memory,
 * crashed its process). Any well-formed answer is the App's, `ok: true`
 * with no value too: the caller refuses what isn't the result it wants.
 */
const answerOf = (body: unknown): unknown => {
  if (isRecord(body) && body.ok === true) {
    return body.value;
  }
  if (isRecord(body) && body.ok === false && typeof body.message === "string") {
    throw new Error(body.message);
  }
  throw new SandboxUnavailableError(
    "The sandbox host answered something else than a call's result."
  );
};

// An App's package files on-prem: the sandbox supervisor
// (scripts/workerd-sandbox.ts) keeps them by SHA-256, checking each as it
// is written. Core asks which of a call's files it lacks and sends only
// those, as their bytes, never decoded; the call then names its files
// (`{ name, sha256 }`), which the supervisor links into the folder of the
// call's own process, read-only, where the sandbox host reads them.

/** A package file as a call names it: its name in the isolate, and its bytes' SHA-256. */
export interface PackageRef {
  readonly name: string;
  readonly sha256: string;
}

/** `files` as a call names them. */
export const refsOf = (files: readonly ServerPackage[]): PackageRef[] =>
  files.map(({ name, sha256 }) => ({ name, sha256 }));

const missingSchema = z.object({ missing: z.array(z.string()) });

/** What the supervisor answered `path` with, or why the sandbox is unavailable: none of the call started. */
const asked = async (
  host: Fetcher,
  path: string,
  init: RequestInit
): Promise<Response> => {
  try {
    return await host.fetch(`http://sandbox${path}`, init);
  } catch (error) {
    throw new SandboxUnavailableError("The sandbox host didn't answer.", {
      cause: error,
      started: false,
    });
  }
};

/** The sandbox host refused, answering `status`: none of the call started. */
const refusedWith = (status: number): SandboxUnavailableError =>
  new SandboxUnavailableError(`The sandbox host answered ${status}.`, {
    status,
    started: false,
  });

/** `file` missing from where core keeps it, or not the bytes it was sealed with. */
const corrupt = (file: ServerPackage): Error => {
  log.error("release.artifact_corrupt", {
    path: file.name,
    sha256: file.sha256,
  });
  return versionErrors.create("version.artifact_corrupt", { path: file.name });
};

/**
 * Stores on the sandbox host each of `packages`' files it lacks, read by
 * their reader one after the other. Throws what a read threw,
 * `version.artifact_corrupt` for a file missing or whose bytes the
 * supervisor refused as not the ones named, and
 * {@link SandboxUnavailableError} for any other refusal.
 */
export const storedOnHost = async (
  host: Fetcher,
  { files, read }: Pick<PackageFiles, "files" | "read">
): Promise<void> => {
  const unique = [
    ...new Map(files.map((file) => [file.sha256, file])).values(),
  ];
  if (unique.length === 0) {
    return;
  }
  const answer = await asked(host, "/files", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(
      unique.map(({ sha256, bytes }) => ({ sha256, size: bytes }))
    ),
  });
  if (answer.status !== 200) {
    await answer.body?.cancel();
    throw refusedWith(answer.status);
  }
  let said: unknown;
  try {
    said = await answer.json();
  } catch {
    said = undefined;
  }
  const parsed = missingSchema.safeParse(said);
  if (!parsed.success) {
    throw new SandboxUnavailableError(
      "The sandbox host answered something else than the files it lacks.",
      { started: false }
    );
  }
  const missing = new Set(parsed.data.missing);
  for (const file of unique.filter(({ sha256 }) => missing.has(sha256))) {
    // oxlint-disable-next-line no-await-in-loop -- one file after another, what a failure stops is the rest
    const bytes = await read(file.sha256, file.bytes);
    if (bytes === undefined || bytes.byteLength !== file.bytes) {
      throw corrupt(file);
    }
    // oxlint-disable-next-line no-await-in-loop -- see above
    const stored = await asked(host, `/files/${file.sha256}`, {
      method: "PUT",
      body: bytes,
    });
    // oxlint-disable-next-line no-await-in-loop -- see above
    await stored.body?.cancel();
    if (stored.status === 422) {
      throw corrupt(file);
    }
    if (stored.status !== 200) {
      throw refusedWith(stored.status);
    }
  }
};

/**
 * Links `packages`, stored on the sandbox host already
 * ({@link storedOnHost}), into the folder of session `id`'s process,
 * before a call that names them is sent in it.
 */
export const linkedOnHost = async (
  host: Fetcher,
  id: string,
  packages: readonly PackageRef[]
): Promise<void> => {
  if (packages.length === 0) {
    return;
  }
  const answer = await asked(host, `/link/${id}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify([...new Set(packages.map(({ sha256 }) => sha256))]),
  });
  await answer.body?.cancel();
  if (answer.status !== 200) {
    throw refusedWith(answer.status);
  }
};

/** The call on the sandbox host, through the supervisor. */
const onHost = async (
  host: Fetcher,
  deadlineMs: number,
  worker: SandboxedWorker,
  entrypoint: string,
  method: string
): Promise<unknown> => {
  // Only the code, its package files by reference, stored first, and
  // whether it gets `AsyncLocalStorage`: the sandbox host sets everything
  // else itself.
  if (worker.packages !== undefined) {
    await storedOnHost(host, worker.packages);
  }
  const request = JSON.stringify({
    worker: {
      mainModule: worker.mainModule,
      modules: worker.modules,
      packages: refsOf(worker.packages?.files ?? []),
    },
    entrypoint,
    method,
    args: [],
    asyncContext: worker.asyncContext === true,
  });
  let response: Response;
  try {
    response = await host.fetch("http://sandbox/call", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [sandboxDeadlineHeader]: String(deadlineMs),
        [sandboxWaitHeader]: String(sandboxWaitMs),
      },
      body: request,
      signal: AbortSignal.timeout(sandboxWaitMs + deadlineMs + backstopMs),
    });
  } catch (error) {
    throw new SandboxUnavailableError("The sandbox host didn't answer.", {
      cause: error,
    });
  }
  // Only the supervisor's own answer speaks for the App's code: anything
  // else (its refusals, a proxy's 504) is the sandbox being unavailable.
  // Unstarted only where the supervisor says it refused before the call
  // started; its process failing as the call ran, or a proxy, may come
  // after.
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new SandboxUnavailableError(
      `The sandbox host answered ${response.status}.`,
      {
        status: response.status,
        started: !response.headers.has(sandboxUnstartedHeader),
      }
    );
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    throw new SandboxUnavailableError("The sandbox host's answer isn't JSON.", {
      cause: error,
    });
  }
  return answerOf(body);
};

/**
 * Refuses, with {@link SandboxUnavailableError}, to run `what` (App code
 * core loads itself and no sandbox bounds yet: a workflow's run, an App's
 * server object) except where the runtime bounds its CPU
 * (`RUNTIME_PROFILE` `cloudflare`) or the deployment accepts that nothing
 * does (`SANDBOX_IN_PROCESS=unbounded`). A bound `SANDBOX_HOST` doesn't
 * allow it: nothing runs this code on the sandbox host.
 */
export const requireBoundedHere = (
  env: Pick<Env, "RUNTIME_PROFILE" | "SANDBOX_IN_PROCESS">,
  what: string
): void => {
  if (
    env.RUNTIME_PROFILE !== "cloudflare" &&
    env.SANDBOX_IN_PROCESS !== "unbounded"
  ) {
    throw new SandboxUnavailableError(
      `No sandbox bounds ${what} here yet, not even with SANDBOX_HOST bound: run on Cloudflare, or set SANDBOX_IN_PROCESS=unbounded to accept that nothing bounds it.`,
      { started: false }
    );
  }
};

/**
 * The sandbox supervisor an isolate that reaches back into core runs on
 * (sandbox-session.ts), or undefined where the caller loads it itself: on
 * Cloudflare, whose runtime bounds its CPU, or where the deployment
 * accepts that nothing does (`SANDBOX_IN_PROCESS=unbounded`). Anywhere
 * else it refuses with {@link SandboxUnavailableError}, as for inspection.
 */
export const sessionHost = (
  env: Pick<Env, "RUNTIME_PROFILE" | "SANDBOX_HOST" | "SANDBOX_IN_PROCESS">
): Fetcher | undefined => {
  if (env.SANDBOX_HOST !== undefined) {
    return env.SANDBOX_HOST;
  }
  if (
    env.RUNTIME_PROFILE !== "cloudflare" &&
    env.SANDBOX_IN_PROCESS !== "unbounded"
  ) {
    throw new SandboxUnavailableError(
      "No sandbox bounds App code here: bind SANDBOX_HOST to the sandbox supervisor.",
      { started: false }
    );
  }
  return undefined;
};

/**
 * What `method` of `entrypoint` answers in an isolate of `worker`'s code,
 * with no env and no network: on the sandbox host where `SANDBOX_HOST` is
 * bound, within {@link sandboxDeadlineMs}; otherwise in a Loader isolate of
 * core's own, only where the runtime bounds its CPU (`RUNTIME_PROFILE`
 * `cloudflare`) or the deployment accepts that nothing does
 * (`SANDBOX_IN_PROCESS=unbounded`). Throws what the App's code threw, an
 * error saying why the sandbox ended it, or {@link SandboxUnavailableError}
 * if the sandbox didn't answer or can't run here.
 */
export const callSandboxed = async (
  env: SandboxedEnv,
  worker: SandboxedWorker,
  entrypoint: string,
  method: string
): Promise<unknown> => {
  const host = env.SANDBOX_HOST;
  if (host !== undefined) {
    return await onHost(host, deadlineOf(env), worker, entrypoint, method);
  }
  if (
    env.RUNTIME_PROFILE !== "cloudflare" &&
    env.SANDBOX_IN_PROCESS !== "unbounded"
  ) {
    throw new SandboxUnavailableError(
      "No sandbox bounds App code here: bind SANDBOX_HOST to the sandbox supervisor.",
      { started: false }
    );
  }
  const { mainModule, modules, asyncContext } = worker;
  const load = await worker.packages?.load();
  try {
    const stub = quietLoader(env.LOADER, { tracing, purpose: "sandbox" })
      .get(null, () => {
        const started = {
          ...sandbox,
          compatibilityFlags: [
            ...sandbox.compatibilityFlags,
            ...(asyncContext === true ? ["nodejs_als"] : []),
          ],
          mainModule,
          // The Loader's own copy: answered to it, the texts are its, and
          // the load lets go of its own (`handOver`), keeping its slot
          // until the call returned (`giveBack`).
          modules: {
            ...(load === undefined ? modules : load.modulesWith(modules)),
          },
          env: {},
        };
        load?.handOver();
        return started;
      })
      .getEntrypoint(entrypoint);
    return await callStub(stub, method);
  } finally {
    load?.giveBack();
  }
};
