/**
 * The calls the supervisor serves: which may run now, each on a process of
 * its own (processes.ts), held to its bounds (guard.ts), and what core and
 * the App are told of how it ended.
 */
import { once } from "node:events";
import { IncomingMessage, request as httpRequest } from "node:http";
import type { ServerResponse } from "node:http";
import { connect } from "node:net";
import type { Socket } from "node:net";

import { z } from "zod";

import {
  sandboxCallIdHeader,
  sandboxCpuHeader,
  sandboxDeadlineHeader,
  sandboxMemoryHeader,
  sandboxOwnerHeader,
  sandboxParentHeader,
  sandboxSubOwnerHeader,
  sandboxVerdictHeader,
  sandboxWaitHeader,
} from "../../../apps/core/src/sandbox/headers.ts";
import { guardCall } from "./guard.ts";
import type { Guard } from "./guard.ts";
import {
  ignore,
  millisOf,
  parsedAs,
  readBytes,
  refusal,
  send,
  unstarted,
} from "./http.ts";
import { keptKeyOf, ownerPattern, subOwnerOf } from "./names.ts";
import { OwnerPlaces } from "./owner-places.ts";
import {
  exitWaitMs,
  minExitWaitMs,
  hostDeathOf,
  waitForExit,
} from "./process.ts";
import type { HostProcess } from "./process.ts";
import { SandboxProcesses } from "./processes.ts";
import { MIB } from "./settings.ts";
import type { Settings } from "./settings.ts";
import {
  abortOf,
  answerHead,
  closeFrameWatcher,
  closeOf,
  withHeader,
} from "./socket.ts";
import { filesAsked } from "./store.ts";
import type { PackageStore } from "./store.ts";
import { Verdicts } from "./verdicts.ts";
import type { Verdict } from "./verdicts.ts";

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
  /** The package files kept (store.ts): how many, their bytes, how many in use, how many taken in. */
  store: { files: number; bytes: number; inUse: number; received: number };
}

/**
 * What the App is told when its call ended its own process: as for its
 * memory, which is what V8 ends one for.
 */
const endedMessage =
  "The App's code ended its sandbox's process, as V8 does at its heap limit.";

/** How a call on a process ended. */
type Ending =
  | { kind: "answered"; status: number; body: Buffer }
  | { kind: "too_large" }
  | {
      kind: "deadline" | "memory" | "exited" | "cpu" | "abandoned" | "crashed";
    }
  | { kind: "failed"; error: unknown }
  | { kind: "unreadable"; why: string };

/** A call ID as core makes them: a random UUID. */
const callIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/**
 * What the supervisor reads of a one-shot call: the package files it names.
 * Whether the rest is a call is the sandbox host's to judge.
 */
const callNaming = z.object({
  worker: z.object({ packages: filesAsked.default([]) }),
});

/** The pool of sandbox processes, and the calls it serves. */
export class SandboxPool {
  readonly #settings: Settings;
  readonly #processes: SandboxProcesses;
  readonly #owners: OwnerPlaces;
  readonly #verdicts = new Verdicts();
  #inFlight = 0;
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
  /** The child each parent runs now, by the parent's call ID: one each. */
  readonly #children = new Map<string, string>();
  /** Every child's call ID while it runs or waits: never a parent itself. */
  readonly #childIds = new Set<string>();
  /** Each parent's children being admitted, as how to refuse each. */
  readonly #admissions = new Map<string, Set<AbortController>>();
  /** Parents with a child waiting for their one child place, at most one each. */
  readonly #childWaiting = new Set<string>();

  constructor(settings: Settings, dir: string) {
    this.#settings = settings;
    this.#processes = new SandboxProcesses(settings, dir);
    this.#owners = new OwnerPlaces(settings);
  }

  get pids(): number[] {
    return this.#processes.pids;
  }

  /** The package files its calls load (store.ts). */
  get store(): PackageStore {
    return this.#processes.store;
  }

  /** How the pool is: every process serving, some, or none. */
  get health(): SandboxProcesses["health"] {
    return this.#processes.health;
  }

  get stats(): SandboxStats {
    const { waiting, programs, releases } = this.#processes.stats;
    const { owners, subOwners } = this.#owners.held;
    return {
      ...this.#counts,
      waiting,
      inFlight: this.#inFlight,
      waitingForOwners: this.#owners.waiting,
      ownerPlaces: owners,
      subOwnerPlaces: subOwners,
      children: this.#children.size,
      waitingForParents: this.#childWaiting.size,
      programProcesses: programs,
      releaseProcesses: releases,
      store: this.store.stats,
    };
  }

  /** Starts the pool's processes, all of them. */
  async start(): Promise<void> {
    await this.#processes.start();
  }

  /** Kills every process; no call is served after. */
  async stop(): Promise<void> {
    // Every session waiting in an owner's line is refused.
    this.#owners.stop();
    await this.#processes.stop();
  }

  /** Kills every process at once, without waiting: for the process's exit. */
  killAll(): void {
    this.#processes.killAll();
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
      sandboxDeadlineHeader,
      settings.maxDeadlineMs
    );
    const waitMs =
      millisOf(request, sandboxWaitHeader, settings.maxWaitMs) ??
      settings.maxWaitMs;
    if (deadlineMs === undefined) {
      send(
        response,
        400,
        refusal(`A call needs ${sandboxDeadlineHeader}.`),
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
    const host = await this.#processes.acquire(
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
      this.#processes.putBack(host);
      return;
    }
    // Its package files in its process's folder, all or none: one let go
    // of since core stored it leaves the call unstarted.
    const packages = parsedAs(callNaming, body)?.worker.packages ?? [];
    let linked = false;
    try {
      linked = this.#processes.link(
        host,
        packages.map(({ sha256 }) => sha256)
      );
    } catch {
      // Not linked: as a file not stored, the call never starts.
    }
    if (!linked) {
      this.#processes.putBack(host);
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
    this.#processes.topUp();
    try {
      const ending = await this.#run(host, body, deadlineMs, caller.signal);
      this.#answer(response, host, ending, deadlineMs);
    } finally {
      await this.#processes.afterCall(host, undefined, false);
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
    const guard = guardCall(this.#settings, host, { deadlineMs }, caller);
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
    if (host.gone && !this.#processes.stopping) {
      return { kind: await hostDeathOf(host) };
    }
    if (reason === "unreadable") {
      return { kind: "unreadable", why: guard.unreadable() };
    }
    return { kind: "failed", error };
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
      send(response, 200, refusal(message), { [sandboxVerdictHeader]: kind });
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
   * capabilities core passes in it (apps/core/src/sandbox/host-client.ts). The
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
    const deadlineMs = millisOf(
      request,
      sandboxDeadlineHeader,
      settings.maxSessionMs
    );
    const cpuLimitMs = millisOf(request, sandboxCpuHeader, settings.maxCpuMs);
    const waitMs =
      millisOf(request, sandboxWaitHeader, settings.maxWaitMs) ??
      settings.maxWaitMs;
    const callId = request.headers[sandboxCallIdHeader];
    const owner = request.headers[sandboxOwnerHeader];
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
        `A session needs ${sandboxDeadlineHeader}, ${sandboxCpuHeader}, ${sandboxCallIdHeader} and ${sandboxOwnerHeader}.`
      );
      return;
    }

    // A child of a session running now (an App function a Code Mode run
    // calls, which the run waits for): one at a time for each parent, on a
    // process past the pool's size, so it never waits for the process its
    // own parent holds. Only a top-level session may be a parent: a child's
    // child is refused, so the pool runs at most twice its size. A parent
    // that isn't running gives nothing.
    const parentOf = request.headers[sandboxParentHeader];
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
   * (`sandboxMemoryHeader`), at most `maxMemoryLimitBytes`, for a top-level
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
    const mib = Number(request.headers[sandboxMemoryHeader]);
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
      refuse(400, `A session's ${sandboxSubOwnerHeader} names no sub-owner.`);
      return;
    }
    const parentEnded = (): boolean =>
      parent !== undefined && (orphaned.aborted || !this.#running.has(parent));
    // One owner holds at most its share of the pool, waiting or running: a
    // session past it waits, as for a process, then is refused. Its place
    // first, then its parent's child place.
    const ownerRoom = await this.#owners.take(
      owner,
      subOwner,
      waitMs,
      client,
      orphaned
    );
    if (!ownerRoom || parentEnded()) {
      if (ownerRoom) {
        this.#owners.giveBack(owner, subOwner);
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
        this.#owners.giveBack(owner, subOwner);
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
        this.#processes.wake();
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
      /** The platform program it runs, by its key, if it is one (`sandboxProgramHeader`). */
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
    const host = await this.#processes.acquire(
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
      this.#processes.putBack(host);
      if (orphaned?.aborted === true) {
        refuse(409, "This session's parent has ended.");
      }
      return;
    }
    this.#processes.topUp();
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
    const guard = guardCall(
      this.#settings,
      host,
      { deadlineMs, cpuLimitMs, memoryLimitBytes },
      cancelled.signal
    );
    const upstream = connect(host.socket);
    upstream.on("error", ignore);
    // How it ended, once it did: a program's process whose call core said
    // was over, with no bound passed, is kept for the program's next
    // (`afterCall`).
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
      client.write(
        withHeader(answered.head, sandboxCpuHeader, String(cpuLimitMs))
      );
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
      await this.#processes.afterCall(host, program, endedWell);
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
    if (host.gone && !this.#processes.stopping) {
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
      this.#verdicts.keep(callId, { verdict, message, at: Date.now() });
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

  /**
   * Whether the pool takes no more calls or sessions: those running and
   * waiting for a process, and the sessions waiting for their owner's room,
   * which hold a connection each just the same.
   */
  #full(): boolean {
    const { processes, maxWaiting } = this.#settings;
    return (
      this.#inFlight + this.#owners.waiting + this.#childWaiting.size >=
      processes + maxWaiting
    );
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
          await this.#processes.woken(signal);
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
      this.#verdicts.keep(child, {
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
   * Links package files `wanted` into the folder of session `callId`'s
   * process, before core sends a call naming them in it: 200, 404 for no
   * such session, 409 for a file the store lacks.
   */
  link(callId: string, wanted: readonly string[]): number {
    const host = this.#running.get(callId)?.host;
    if (host === undefined || host.gone) {
      return 404;
    }
    return this.#processes.link(host, wanted) ? 200 : 409;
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
    const kept = this.#verdicts.of(callId);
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
}
