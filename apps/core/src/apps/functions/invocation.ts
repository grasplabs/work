import type { ValueSchema } from "@grasp-os/runtime/app";
import type {
  AppManifest,
  FunctionManifest,
  MutationStart,
  FunctionChannel,
} from "@grasp-os/runtime/host";
import type { RunHandle } from "@grasp-os/runtime/server";
import type { AuditActor } from "@grasp-os/shared/audit";
import type { Json } from "@grasp-os/shared/json";
import type { WriterRoles } from "@grasp-os/shared/stores";
import type { SubmissionIntent } from "@grasp-os/shared/submissions";

import type {
  InvocationOrigin,
  ResourceBindings,
} from "../../bindings/resource-adapter.ts";
import type { OpenStore } from "../../data-stores/data-stores.ts";
import type { WorkflowEventSends } from "../../workflows/event-sends.ts";
import type { PeopleNotifications } from "../notifications.ts";
import type { PeopleAccess } from "../people.ts";
import type { CallTree, RunnerCall } from "./call-tree.ts";

// What a call of an App's function is made of (host.ts): who it is for, the
// App as sealed, what it has left and where one run sits in it.

/**
 * How core starts the workflows an App binds, for one invocation: the
 * App, its version and the person come from the invocation, never from
 * App code, which names only the alias and the input.
 */
export interface WorkflowStarts {
  /**
   * Starts the workflow the App binds under `alias` with `input`, under
   * `key`: its handle once the start is admitted, durably.
   */
  readonly start: (
    alias: string,
    input: Json,
    key: string,
    /**
     * Throws once the call may no longer start anything (cancelled, or
     * past its deadline): asked again just before the start is admitted.
     */
    requireGoing?: () => void
  ) => Promise<RunHandle>;
  /**
   * What a mutation's commit stages in its outbox to start that workflow
   * once it has committed (`workflowStartIntentSchema`).
   */
  readonly intent: (alias: string, input: Json) => Json;
}

/**
 * Where an invocation comes from: a person's page, an agent (a held call
 * the person confirmed too), Code Mode, a workflow run, or an App's test.
 */
export type RunOrigin = InvocationOrigin | "test";

/** Who an invocation is for, as core resolved it: never App code. */
export interface Invocation {
  /** The person the call acts for, who owns what it inserts. */
  readonly principal: string;
  /** Where it comes from, which each function run's log line names. */
  readonly origin: RunOrigin;
  /**
   * Who the audit log names as making the call: the person, an agent for
   * them, a workflow run, or the App. Each commit names them,
   * in the store's change history of every record it writes.
   */
  readonly actor: AuditActor;
  /** The App and version it comes through, which cursors are bound to. */
  readonly consumer: {
    readonly resourceId: string;
    readonly resourceVersion: number;
  };
  /** The App's store. */
  readonly store: OpenStore;
  /** The ID of this request, which a failure carries for the logs. */
  readonly requestId: string;
  /** When the call must end, in milliseconds since the epoch. */
  readonly deadline: number;
  /** The workflow run the call is made in, whose life keeps its receipt. */
  readonly runId: string | null;
  /**
   * The caller's roles in the App, read again on each call; throws when
   * they may no longer use it. The one admission (`admit`): called as the
   * call starts, just before each mutation commits and before each
   * resource request, so whatever it checks holds before all three.
   */
  readonly authorize: () => Promise<WriterRoles>;
  /** How core binds the App's resources for this call; none bound without it. */
  readonly resources?: ResourceBindings;
  /**
   * Set for an App's preview of its own draft (apps/drafts/runs.ts), which
   * binds sample data alone (apps/drafts/sample-resources.ts): what the App
   * asks for past it is refused as the preview's limit
   * (`app.preview_no_sample`, or `app.preview_side_effect` for a change),
   * never as a permission someone has to give (`unboundRefusal`).
   */
  readonly preview?: true;
  /**
   * Told what a query the caller named read, once its reads stand as one
   * state of the store (`readConsistently`): the generation of each table
   * it read, which a live query watches (apps/pages/query-subscriptions.ts).
   */
  readonly observeReads?: (readSet: Record<string, number>) => void;
  /**
   * Told what the mutation the caller named committed, or committed
   * before (a receipt answered again): the generation each table it
   * changed moved to, which a page's answer waits for its live queries
   * to have read (apps/pages/query-subscriptions.ts `settled`).
   */
  readonly observeCommit?: (generations: Record<string, number>) => void;
  /**
   * How core starts the workflows the App binds, for this call; none
   * started without it. A workflow run's call of a mutation starts them
   * too, on the App's own grants (workflows/app-calls.ts).
   */
  readonly workflows?: WorkflowStarts;
  /**
   * How core stages the events a mutation sends the App's workflow runs
   * (`ctx.sendEvent`, workflows/event-sends.ts), for this call; none staged
   * without it, as for starts (`workflows`).
   */
  readonly eventSends?: WorkflowEventSends;
  /**
   * How core tells people for this call (`ctx.notifyPeople`, of an action
   * or a mutation, apps/notifications.ts); none
   * told without it.
   */
  readonly notifyPeople?: PeopleNotifications;
  /**
   * Keeps the evidence of a use refused at the host's admission
   * (`UseRefusal`): the first of a caller's call, nested calls included,
   * before App code hears of it. Rejects when it couldn't be kept, which
   * the host logs: the refusal stands, whatever came of keeping it. None
   * where nothing is kept (a draft's preview, an App's tests).
   */
  readonly refusedUse?: (refusal: UseRefusal) => Promise<void>;
  /**
   * The refused uses a live query's subscription kept already, shared by
   * its reads (`keepEvidence`): each kept once a version of the App
   * (`refusalKey`), however often a write reads it again, and one a read
   * meets for the first time (a flag a write set, a role the person lost,
   * a version published) kept then. One kept already is passed over and
   * leaves the call's one entry to the next refusal it meets; one whose
   * keeping rejected is given back, for a later read to keep. None for
   * any other call: each keeps its own.
   */
  readonly refusalsKept?: Set<string>;
  /**
   * Keeps the record of what the call read of the store's sensitive
   * tables (`SensitiveRead`), once for the whole call, nested functions
   * included, after it answered or failed and before its caller hears
   * either. Never throws. Required, so every way of calling a function
   * decides: `null` only where nothing is kept, a store only a test or a
   * draft's preview reaches, which holds no one's data.
   */
  readonly sensitiveReads: SensitiveReadsSink | null;
  /**
   * Told what the function the caller named threw that its caller hears
   * only as `internal.unexpected`, at most once a call: its name and
   * message, when they are strings, cut to `draftFailureMaxLength`, as
   * data (`tellerOf`). Only an App's preview of its
   * own draft (apps/drafts/runs.ts) is told, for the agent's check to read
   * as a tool's result; every other caller's App code keeps its failures
   * to the log, and no caller's answer ever carries them.
   */
  readonly draftFailure?: (message: string) => void;
  /**
   * Who the call is for, and what of the organization's people it may
   * read (apps/people.ts): App code's `ctx.auth.getUser()` and `ctx.people`,
   * read through the channel. Resolved by core with the rest of the
   * invocation, never from App code. Without it, App code is told nothing
   * of either: a function that asks is refused (`function.not_found`).
   */
  readonly people?: PeopleAccess;
  /**
   * Set only by a test's own transaction (`t.run`,
   * apps/versions/test-host.ts), on a test's fixture store: what it reads and
   * writes isn't held to the App's access modes or row rules. The store takes
   * it on no other store (data-stores/data-store.ts).
   */
  readonly unrestricted?: true;
}

/**
 * What one function of a call read of one sensitive table
 * (`defineTable(...).sensitive()`, as the store holds it): how many reads
 * reached the table, and how many of its records they answered, related
 * records and those a count, aggregate or group was computed over
 * included. A read that answered none still counts: a filter on
 * the table's fields that matched nothing tells something of them too.
 */
export interface SensitiveRead {
  /** The function's path in the App, which read it. */
  readonly function: string;
  readonly table: string;
  readonly reads: number;
  readonly rows: number;
}

/** Keeps a call's sensitive reads (`Invocation.sensitiveReads`). */
export type SensitiveReadsSink = (
  reads: readonly SensitiveRead[]
) => Promise<void>;

/**
 * A call's sensitive reads so far, by function and table: kept by the
 * host, where App code can't reach them, and shared by every function in
 * the call, every attempt of it included (a run made again for stale
 * reads still handed App code what the stale one read).
 */
export type SensitiveTally = Map<string, SensitiveRead>;

/**
 * A use App code asked the function host for that the running function's
 * sealed manifest doesn't allow (GRA-279), as core keeps it for the audit
 * log (`Invocation.refusedUse`): every field from the sealed manifest or
 * the host, never App code's text. `use.name` is a function path, resource
 * alias or workflow alias the App's manifest has, or null when what was
 * asked isn't one.
 */
export interface UseRefusal {
  /** The function whose code asked: its sealed path. */
  readonly function: string;
  readonly use: {
    readonly kind: "function" | "permission" | "workflow" | "table";
    readonly name: string | null;
  };
  /**
   * Not a permission the App declares or a function it registers
   * (`use_undeclared`), or a declared permission or workflow asked for what
   * its declaration doesn't allow (`request_not_allowed`).
   */
  readonly reason: "use_undeclared" | "request_not_allowed";
  readonly errorCode: string;
}

/**
 * Runs a registered function's handler over a channel: the SDK's
 * `runFunction` with the App's registration, wherever its code runs.
 */
export type Runner = (
  path: string,
  args: Json,
  channel: FunctionChannel,
  /**
   * Aborted once the host stops waiting for the run (its deadline): a
   * runner that can end the run then does, and frees what it held (an
   * on-prem sandbox session's process, functions.ts).
   */
  signal?: AbortSignal,
  /**
   * The call it runs in: one object for every function one caller's call
   * runs, nested or not, so a runner may run them together (on-prem, in
   * the sandbox session of the function the caller named).
   */
  call?: RunnerCall,
  /**
   * A mutation's: when its attempt started and the seed of its
   * randomness, from its claim, which its time and randomness answer from
   * inside it
   * (the runtime's call-runtime.ts). None for a query or an action.
   */
  start?: MutationStart
) => Promise<unknown>;

/** An App as the host runs it: its inspected manifest and its runner. */
export interface HostedApp {
  readonly manifest: AppManifest;
  readonly run: Runner;
}

/** A function as its caller names it: its public path and kind. */
export interface CalledFunction {
  readonly path: string;
  readonly kind: string;
}

/**
 * Where a streaming action's progress goes (spec 10.7.6): the caller's,
 * for the one invocation it named.
 */
export interface ProgressSink {
  /**
   * Takes one snapshot, validated and normalized: the caller keeps only
   * the latest, so a snapshot no one read yet is replaced, never queued.
   */
  readonly publish: (progress: Json) => void;
}

/** What a caller may pass along with a call. */
export interface CallOptions {
  /** A mutation's submission key: one per logical submission, reused by retries. */
  readonly idempotencyKey?: string;
  /**
   * On-prem, the sandbox session (its call ID) of the call this one is
   * made from (a Code Mode run's): its functions' session is that one's
   * child (`CallTree.parentSession`).
   */
  readonly parentSession?: string;
  /**
   * For a streaming action, and only for one: where its progress goes.
   * Without it a streaming action is refused, and with it any other.
   */
  readonly progress?: ProgressSink;
  /**
   * Aborted once the caller cancels the call: every run in it stops as at
   * its deadline, and what it answers says what is known (`stoppedCode`).
   */
  readonly cancelled?: AbortSignal;
  /**
   * Told of each effect the call made, or may have made, at any depth: a
   * mutation or an action it called, a resource request. A request a
   * busy model budget refused before sending it isn't one. A caller that
   * keeps the call's outcome keeps it once one was told, since running it
   * again would act on what that effect changed.
   */
  readonly onEffect?: () => void;
  /**
   * For a mutation the caller named, an intent its commit carries with its
   * writes, if any, made from when its attempt started
   * (`Claimed.startedAt`, the same in every run of the attempt): kept
   * with the commit or not at
   * all. Never for what it calls. `full` is carried when it fits what the
   * mutation stages; `lean`, a small one, otherwise, so the mutation never
   * fails on it.
   */
  readonly commitIntent?: (
    startedAt: number
  ) =>
    | { readonly full: SubmissionIntent; readonly lean: SubmissionIntent }
    | undefined;
  /**
   * What the named mutation's receipt is scoped by in place of its path,
   * for a caller that names the function by the stable ID its App's
   * definition gives it (a workflow's run, workflows/app-calls.ts): a
   * retry after a rename then finds the receipt the first try made.
   */
  readonly receiptScope?: string;
}

/** A table of the App's schema, as staged writes are checked against it. */
export interface CheckedTable {
  /** Whether anyone at all may read it, and write it: its access isn't `none`. */
  readonly readable: boolean;
  readonly writable: boolean;
  readonly fields: Readonly<Record<string, ValueDescriptorLike>>;
  /** The whole record's fields, with their defaults: an insert, a replacement. */
  readonly whole: ValueSchema<unknown, unknown>;
  /** Each field as a one-field strict object a patch checks (`presentField`). */
  readonly present: ReadonlyMap<string, ValueSchema<unknown, unknown>>;
}

/** A descriptor as the manifest holds it. */
export type ValueDescriptorLike = FunctionManifest["args"];

/** What the host derives from a manifest once. */
export interface Compiled {
  readonly hash: Promise<string>;
  readonly args: ReadonlyMap<string, ValueSchema<unknown, unknown>>;
  /** Each declared return; none for a function that declares none. */
  readonly returns: ReadonlyMap<string, ValueSchema<unknown, unknown>>;
  /** Each streaming action's progress snapshot. */
  readonly streams: ReadonlyMap<string, ValueSchema<unknown, unknown>>;
  readonly tables: ReadonlyMap<string, CheckedTable>;
  /** Each declared workflow's args, by alias (`workflowStart`). */
  readonly workflowArgs: ReadonlyMap<string, ValueSchema<unknown, unknown>>;
}

/** What one run of a function may still read: its reads, and staged bytes sent. */
export interface ReadBudget {
  reads: number;
  shipped: number;
}

/**
 * What a draft's code threw in the current attempt of the function the
 * caller named (`tellerOf`): its own failure, and its nested functions'
 * by the token App code was handed for each (`forCaller`).
 */
export interface Told {
  failure?: string;
  readonly nested: Map<string, string>;
}

/** One function's run, and where it sits in the call it belongs to. */
export interface Run {
  readonly app: HostedApp;
  readonly compiled: Compiled;
  readonly invocation: Invocation;
  /** How many functions it is nested in: 0 for the one the caller named. */
  readonly depth: number;
  /** What the whole call may still do, shared by every function in it. */
  readonly budget: CallBudget;
  /**
   * Whether the call kept its evidence of a refused use already
   * (`Invocation.refusedUse`): shared by every function in it, so only
   * its first refusal is kept.
   */
  readonly evidence: { kept: boolean };
  /**
   * What the call read of sensitive tables (`SensitiveTally`): shared by
   * every function in it, kept once as the call ends (`hostFunctionCall`).
   */
  readonly sensitive: SensitiveTally;
  /**
   * What a draft's code threw in the current attempt (`Told`): shared by
   * every function in the call, and cleared as each attempt of the one
   * the caller named starts (`tellerOf`).
   */
  readonly told: Told;
  /** The caller's call, as its runner knows it: the same at any depth. */
  readonly call: CallTree;
  /**
   * Aborted once the caller cancels its call (`CallOptions.cancelled`):
   * every run in the call stops as at its deadline.
   */
  readonly cancelled?: AbortSignal;
  /** Told of each effect the call makes (`CallOptions.onEffect`). */
  readonly onEffect?: () => void;
  /** What the named mutation's commit carries (`CallOptions.commitIntent`). */
  readonly commitIntent?: CallOptions["commitIntent"];
  /** What the named mutation's receipt is scoped by (`CallOptions.receiptScope`). */
  readonly receiptScope?: string;
  /** Where its progress goes: only for the streaming action the caller named. */
  readonly progress?: ProgressSink;
  /**
   * Checks the files the caller passed the function they named
   * (`admitFiles`): a mutation calls it once its receipt says it hasn't
   * run yet, never for a nested call (whose arguments are App code's).
   */
  readonly filesAdmitted?: () => Promise<void>;
}

/**
 * What one call, with everything nested in it, may still do: its nested
 * calls, its resource requests, and one read budget (reads and staged
 * bytes sent) shared by every function it runs.
 */
export interface CallBudget {
  nested: number;
  requests: number;
  /**
   * The current run's reads: each run of the call's own function (a
   * query run again for stale reads, a mutation's next attempt) starts a
   * fresh one, which everything nested in that run shares. The limits are
   * per run, as their names say; the bounded number of reruns bounds the
   * whole call.
   */
  reads: ReadBudget;
}

/** The capabilities one handler's channel gets, besides its refusals. */
export interface Capabilities {
  /** Told of every refused or failed use, as the channel's `refused`. */
  readonly onRefused?: (
    name: "read" | "write" | "call" | "permission" | "emit" | "people",
    error: Error
  ) => void;
  readonly read?: (request: unknown) => Promise<unknown>;
  readonly write?: (request: unknown) => Promise<unknown>;
  readonly call?: (
    kind: unknown,
    path: unknown,
    args: unknown
  ) => Promise<unknown>;
  readonly permission?: (
    alias: unknown,
    method: unknown,
    args: unknown
  ) => Promise<unknown>;
  readonly emit?: (progress: unknown) => Promise<unknown>;
  /** Who calls, and the organization's people (`Invocation.people`). */
  readonly people?: (name: unknown, args: unknown) => Promise<unknown>;
  /**
   * Whether an effect it started (a mutation or action it called, a
   * resource request) is still under way: a cancel that lands then can't
   * say what happened (`function.outcome_unknown`).
   */
  readonly effectsInFlight?: () => boolean;
}
