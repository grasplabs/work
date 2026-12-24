import { isBrainWrite } from "@grasp-os/runtime/brain";
import { declaredBinding } from "@grasp-os/runtime/host";
import type {
  FunctionManifest,
  WorkflowQueryName,
} from "@grasp-os/runtime/host";
import { versionErrors } from "@grasp-os/shared/app-releases";
import { actorOf, delegateActorOf } from "@grasp-os/shared/audit";
import type { AuditActor } from "@grasp-os/shared/audit";
import { internalErrors, isExpectedError } from "@grasp-os/shared/errors";
import { functionRequestMaxBytes } from "@grasp-os/shared/function-limits";
import {
  categoryOf,
  isRetryableCode,
  functionErrors,
} from "@grasp-os/shared/functions";
import type {
  AppErrorPayload,
  FunctionResult,
} from "@grasp-os/shared/functions";
import { agentIdSchema, storeIdSchema } from "@grasp-os/shared/ids";
import type { AppId, StoreId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Authority } from "@grasp-os/shared/permissions";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import type { Identity } from "@grasp-os/shared/rpc";
import type { WriterRoles } from "@grasp-os/shared/stores";
import { waitUntil } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { decidedFunctionRoles, functionRoleReads } from "./app-access.ts";
import type { FunctionRoles } from "./app-access.ts";
import { appPeopleNotifications } from "./app-notifications.ts";
import {
  answerPeople,
  isPeoplePath,
  memberPeople,
  peopleReadOf,
} from "./app-people.ts";
import type { Release } from "./app-releases.ts";
import {
  formHeard,
  formIntents,
  formSubmissionOf,
} from "./app-webhook-queue.ts";
import { releaseFunctionsOf } from "./apps.ts";
import { keepAuditEvent } from "./audit-outbox.ts";
import { appMemoryEpoch } from "./brain/index.ts";
import {
  admitCall,
  admittedRelease,
  requireAdmitted,
  rolesAdmitted,
} from "./call-admission.ts";
import type { AdmittedCall } from "./call-admission.ts";
import { listedStore } from "./data-stores.ts";
import { hostFunctionCall } from "./function-host.ts";
import type { Invocation, ProgressSink, UseRefusal } from "./function-host.ts";
import {
  answerWorkflowMutation,
  isWorkflowMutationPath,
} from "./page-workflows.ts";
import { releaseRevocationRead, requireInForceIn } from "./release-in-force.ts";
import { hostedRelease, noStore } from "./release-runner.ts";
import { invocationSources } from "./resource-adapter.ts";
import type {
  InvocationOrigin,
  InvocationProvenance,
  InvocationSources,
} from "./resource-adapter.ts";
import { resourceBindingsFor } from "./resource-bindings.ts";
import { keptSensitiveReads } from "./sensitive-reads.ts";
import { appWorkflowEventSends } from "./workflow-event-sends.ts";
import {
  callWorkflowQuery,
  isDecisionQueryPath,
  isWorkflowQueryPath,
  workflowQueryOf,
} from "./workflow-reference-queries.ts";
import type {
  ResolvedWorkflowQuery,
  WorkflowQueryCaller,
} from "./workflow-reference-queries.ts";
import { appWorkflowStarts } from "./workflow-start-intents.ts";
import type { CallingAgent } from "./workflow-start-intents.ts";

// Calling an App's server functions (spec 6, 8, 16, 32.6): who a call is
// for, which release it runs and what it may reach, resolved by core and
// never by a request. The release runs as release-runner.ts runs it; its
// threat model is there.

/** What core resolved of the caller, for an invocation. */
interface FunctionCaller {
  readonly by: Pick<Identity, "userId" | "role"> &
    Partial<Pick<Identity, "teams" | "staff">>;
  /** Where the call comes from (`InvocationOrigin`), as core resolved it. */
  readonly origin: InvocationOrigin;
  /** Only a page action with a declared Brain write can change memories. */
  readonly kind: FunctionManifest["kind"];
  /** The call as core admitted it (call-admission.ts), of this release. */
  readonly admitted: AdmittedCall;
  readonly requestId: string;
  readonly deadline: number;
  /**
   * What else must still hold before every protected step, for a caller
   * whose call core admitted on more than the person's role (an agent's
   * permission, agent-apps.ts): throws once it doesn't.
   */
  readonly stillAllowed?: () => Promise<void>;
  /** What the invocation reads through its resources is noted here. */
  readonly sources?: InvocationSources;
  /**
   * The agent whose call this is (a chat's code, agent-apps.ts): named on
   * the workflows the call starts, and whose permission on the App a start
   * it stages needs again when it is dispatched.
   */
  readonly agent?: CallingAgent;
  /**
   * The refused uses a live query's subscription kept already, for one of
   * its reads (`Invocation.refusalsKept`).
   */
  readonly refusalsKept?: Set<string>;
}

/**
 * Whose call a refused use's evidence names (`keptUseRefusals`): the
 * App's server code acting for `person`.
 */
interface UseRefusalContext {
  readonly app: AppId;
  readonly version: number;
  readonly requestId: string;
  readonly runId: string | null;
  readonly person: string;
}

/** Writes `refusal` as `app.use.refused` for `context`; never throws (`keepAuditEvent`). */
const writeUseRefusal = async (
  env: Env,
  context: UseRefusalContext,
  refusal: UseRefusal
): Promise<void> => {
  const { app, version, requestId, runId, person } = context;
  await keepAuditEvent(env, drizzle(env.DB), {
    actor: { type: "app", appId: app, part: "server" },
    action: "app.use.refused",
    target: { type: "app", id: app },
    requestId,
    detail: {
      version,
      person,
      runId,
      function: refusal.function,
      useKind: refusal.use.kind,
      useName: refusal.use.name,
      reason: refusal.reason,
      errorCode: refusal.errorCode,
    },
  });
};

/**
 * How a real call of App `app`'s version `version` keeps the evidence of a
 * use its code asked for that its sealed manifest doesn't allow
 * (function-host.ts, `Invocation.refusedUse`; GRA-279): `app.use.refused`,
 * naming whose call it was as `UseRefusalContext` says, every field core's
 * own.
 * The write is the request's own work until it is kept: the host waits for
 * it only so long (`useEvidenceWaitMs`), and one it stopped waiting for
 * still finishes rather than ending with the call. One that can't be kept
 * is logged; the refusal stands either way.
 */
const keptUseRefusals =
  (env: Env, context: UseRefusalContext) =>
  async (refusal: UseRefusal): Promise<void> => {
    const writing = writeUseRefusal(env, context, refusal);
    waitUntil(writing);
    await writing;
  };

/**
 * Who makes a call core resolved for `person`, as the audit log names
 * them: the agent acting for them, else the person.
 */
const callerActor = (
  person: Pick<Identity, "userId"> & Partial<Pick<Identity, "staff">>,
  agent?: CallingAgent
): AuditActor =>
  agent === undefined
    ? actorOf({ userId: person.userId, staff: person.staff === true })
    : { type: "agent", agentId: agent.agentId, onBehalfOf: person.userId };

/**
 * What `by` may do through the functions of `release` now, for a gate
 * that reads again (`authorize` past a call's start), in one round trip:
 * refused unless the release is in force (`requireInForceIn`), then as
 * `functionRoles` refuses, then, last, by the caller's own check
 * (`stillAllowed`, an agent's permission, its code run still open and its
 * approval not paused), with nothing awaited after it but the step it
 * lets in.
 */
const rolesNow = async (
  env: Env,
  by: Pick<Identity, "userId" | "role" | "guest">,
  release: Release,
  stillAllowed?: () => Promise<void>
): Promise<FunctionRoles> => {
  // SAFETY: a release's resource ID is the App it was sealed for.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const app = release.manifest.resourceId as AppId;
  const version = release.manifest.resourceVersion;
  const db = drizzle(env.DB);
  const [standing, ...roles] = await db.batch([
    releaseRevocationRead(db, app, version),
    ...functionRoleReads(env, db, by.userId, app),
  ]);
  requireInForceIn(standing);
  const decided = await decidedFunctionRoles(env, by, app, roles);
  await stillAllowed?.();
  return decided;
};

/**
 * The invocation of `release` for `caller`: the store from the release
 * alone, the principal and roles from core's identity of the caller,
 * never from a request.
 */
export const invocationFor = (
  env: Env,
  release: Release,
  {
    by,
    origin,
    kind,
    admitted: admission,
    requestId,
    deadline,
    stillAllowed,
    sources = invocationSources(),
    agent,
    refusalsKept,
  }: FunctionCaller
): Invocation => {
  // SAFETY: a release's resource ID is the App it was sealed for.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const app = release.manifest.resourceId as AppId;
  const authority: Authority = {
    subject: { type: "app", appId: app },
    onBehalfOf: by.userId,
    mode: "interactive",
    appVersion: release.manifest.resourceVersion,
  };
  // Before every protected step: the call starts, each mutation commits
  // and each resource request (the function host's one gate, `admit`).
  // A release revoked, a role lost or an agent's permission withdrawn
  // meanwhile stops a call already running. The first, the call's start,
  // is decided on what the call was admitted on, read in the same request
  // with the release it runs (call-admission.ts); every later one reads
  // again.
  requireAdmitted(admission, by, release);
  let starting = true;
  // The roles the gate read last, which who calls is told (`people`).
  let admitted: WriterRoles | undefined;
  // Whether any admission so far let them in as a builder.
  let built = false;
  let writerEpoch: number | undefined;
  const authorize = async () => {
    const first = starting;
    const fromAdmission = first
      ? rolesAdmitted(admission, release, stillAllowed)
      : undefined;
    starting = false;
    admitted =
      fromAdmission ?? (await rolesNow(env, by, release, stillAllowed));
    built ||= admitted.appBuilder;
    // Before even the first read. Later gates and nested actions must
    // never renew a call that ran across an erasure.
    if (
      first &&
      origin === "page" &&
      kind === "action" &&
      declaredBinding(release.app, "brain", "brain")?.operations.some(
        isBrainWrite
      ) === true
    ) {
      writerEpoch = await appMemoryEpoch(env, app);
    }
    return admitted;
  };
  const bindings = resourceBindingsFor(env, {
    app,
    origin,
    builtInCall: () => built,
    writerEpoch: () => writerEpoch,
    authority,
    context: { type: "app", appId: app },
    sources,
    actor: delegateActorOf(authority),
    admit: authorize,
  });
  const store =
    release.store === null
      ? noStore()
      : listedStore(env, release.store.storeId, admission.storeListed);
  const actor = callerActor(by, agent);
  return {
    principal: by.userId,
    origin,
    actor,
    sensitiveReads: keptSensitiveReads(env, {
      actor,
      target: { type: "app", id: app },
      version: release.manifest.resourceVersion,
      principal: by.userId,
      requestId,
      runId: null,
    }),
    consumer: {
      resourceId: app,
      resourceVersion: release.manifest.resourceVersion,
    },
    // Who calls: the person core resolved, their roles in the App read as
    // the gate reads them.
    people: memberPeople(env, {
      app,
      userId: by.userId,
      roles: async () => admitted ?? (await authorize()),
      declared: declaredBinding(release.app, "people", "people") !== undefined,
      actor: delegateActorOf(authority),
      requestId,
    }),
    store,
    requestId,
    deadline,
    runId: null,
    authorize,
    refusedUse: keptUseRefusals(env, {
      app,
      version: release.manifest.resourceVersion,
      person: by.userId,
      requestId,
      runId: null,
    }),
    ...(refusalsKept === undefined ? {} : { refusalsKept }),
    // The App's approved bindings, read again on every request, acting
    // for the App and the person calling, with the person there. The
    // function host admits each request through `authorize` first, as it
    // admits each commit, so nothing else is checked here.
    resources: bindings,
    // The workflows the App binds, started as the App for the person
    // calling: each start admitted on the App's own grant and the
    // person's role in the App, read again as it is admitted.
    workflows: appWorkflowStarts(env, authority, agent ?? null),
    // The events a mutation sends the App's runs, likewise.
    eventSends: appWorkflowEventSends(env, authority, release, agent ?? null),
    // The people the App tells, through the platform's notifications, as
    // the App for the person calling.
    notifyPeople: appPeopleNotifications(env, authority, agent ?? null),
  };
};

const encoder = new TextEncoder();

/** Whether `text` is more than `max` bytes as UTF-8, read no further than needed. */
const isOverBytes = (text: string, max: number): boolean =>
  text.length > max ||
  (text.length * 3 > max && encoder.encode(text).byteLength > max);

/** A call's request, as a page or agent sends it (spec 32.6). */
const functionRequestSchema = z.strictObject({
  // A function's name and kind, nothing more: resolved in the release
  // that answers the call, the App's current one for a page.
  reference: z.strictObject({
    name: z.string().min(1).max(256),
    kind: z.enum(["query", "mutation", "action"]),
  }),
  args: z.unknown(),
  idempotencyKey: z.string().optional(),
});

/** A call's request, read. */
export type FunctionRequest = z.infer<typeof functionRequestSchema>;

/**
 * The call `request` (its JSON text, as its caller sent it), bounded
 * before it is read: `contract.input_too_large` past the bound, and
 * `contract.invalid_request` for anything that isn't a call.
 */
export const readFunctionRequest = (request: unknown): FunctionRequest => {
  if (typeof request !== "string") {
    throw functionErrors.create("contract.invalid_request");
  }
  if (isOverBytes(request, functionRequestMaxBytes)) {
    throw functionErrors.create("contract.input_too_large", {
      maxBytes: functionRequestMaxBytes,
    });
  }
  try {
    return functionRequestSchema.parse(JSON.parse(request));
  } catch {
    throw functionErrors.create("contract.invalid_request");
  }
};

/**
 * The path of the public function `reference` names in `release`, the
 * release that answers the call: refused as one that doesn't exist
 * (`function.not_found`) when there is none or it is internal, and
 * `function.kind_mismatch` for another kind. A page's calls always name
 * the App's current release, whatever build it runs (its mark only says
 * what core served), so an old page, a replayed mark or a forged name
 * reaches only the current code's public
 * functions, with what their own validators accept; a page whose
 * function is gone hears so and switches to the new version.
 */
export const publicFunctionOf = (
  release: Release,
  reference: FunctionRequest["reference"]
): string => {
  const fn = Object.hasOwn(release.app.functions, reference.name)
    ? release.app.functions[reference.name]
    : undefined;
  // An internal function is refused as one that doesn't exist.
  if (fn === undefined || fn.visibility !== "public") {
    throw functionErrors.create("function.not_found");
  }
  if (fn.kind !== reference.kind) {
    throw functionErrors.create("function.kind_mismatch");
  }
  return fn.path;
};

/** What a call answers (spec 32.6). */
export interface FunctionAnswer {
  readonly result: FunctionResult;
  /**
   * Where what the call read through its resources comes from (spec
   * 32.3): each connection read from with the resources its connector
   * named. Null when no function ran.
   */
  readonly provenance: InvocationProvenance | null;
  /** The release that ran, when one did. */
  readonly manifestHash: string | null;
  /**
   * A page's mutation's: its store, and the generation each table its
   * commit changed moved to (`Committed.generations`). Core answers the
   * page once its live queries that read those tables include it
   * (query-subscriptions.ts `settled`), and never hands it on.
   */
  readonly commit?: Commit;
}

/** What a commit moved: its store, and each changed table's generation. */
export interface Commit {
  readonly storeId: StoreId;
  readonly generations: Readonly<Record<string, number>>;
}

/**
 * `error`, a call's failure outside its function's own code, as the caller
 * may see it; one nobody expects is logged under `requestId`, the reference
 * the caller gets.
 */
export const refusalOf = (
  error: unknown,
  requestId: string
): AppErrorPayload => {
  const known = isExpectedError(error);
  if (!known) {
    log.error("app_function.failed", { requestId, ...errorFields(error) });
  }
  const expected = known
    ? error
    : internalErrors.create("internal.unexpected", { requestId });
  // Of its details, only how long to wait before asking again: what a
  // caller needs to wait for its budget.
  const details: unknown = Reflect.get(expected, "details");
  const retryAfterMs: unknown =
    typeof details === "object" && details !== null
      ? Reflect.get(details, "retryAfterMs")
      : undefined;
  return {
    code: expected.code,
    message: expected.message,
    category: categoryOf(expected.code),
    retryable: isRetryableCode(expected.code),
    requestId,
    ...(typeof retryAfterMs === "number" ? { details: { retryAfterMs } } : {}),
  };
};

/**
 * Which App a call is of: the admission its caller made of it (a page's,
 * page-calls.ts), or the App it names, which the call admits itself
 * (`admitCall`).
 */
export type CallOf =
  | { readonly admitted: AdmittedCall }
  | { readonly app: unknown };

/** The admission of the call `of` names (`CallOf`). */
const admissionOf = async (
  env: Env,
  by: Pick<Identity, "userId" | "role">,
  of: CallOf
): Promise<AdmittedCall> =>
  "admitted" in of ? of.admitted : await admitCall(env, by, of.app);

/** How a call of an App's function is made, beyond who and what. */
interface FunctionCallOptions {
  readonly deadline: number;
  /**
   * Whether a keyed mutation's call is a page's form, told to the App's
   * webhooks: its commit carries it (`CallOptions.commitIntent`), so it is
   * told once it committed, once per submission, and never unless it did.
   * A query, an action or what the mutation calls is never told.
   */
  readonly tellsForm?: boolean;
  /**
   * Where the call comes from, as its entry point names it: a person's
   * page (or what follows it live), an agent, a Code Mode run, a workflow
   * run. Only a page reads a run of a workflow reference (`run`,
   * `canStart`, page-workflows.ts), as only a page starts or controls one.
   */
  readonly origin: InvocationOrigin;
  readonly stillAllowed?: () => Promise<void>;
  /** The sandbox session (its call ID) of the Code Mode run that calls. */
  readonly parentSession?: string;
  /** Only this kind of function may be called (a live query's). */
  readonly kind?: FunctionRequest["reference"]["kind"];
  /** Told the store a query read and its read set (`Invocation.observeReads`). */
  readonly observeReads?: (
    storeId: StoreId,
    readSet: Record<string, number>
  ) => void;
  /** The agent whose call this is (`FunctionCaller.agent`). */
  readonly agent?: CallingAgent;
  /** What a mutation's receipt is scoped by (`CallOptions.receiptScope`). */
  readonly receiptScope?: string;
  /** A live query's kept refusals (`FunctionCaller.refusalsKept`). */
  readonly refusalsKept?: Set<string>;
}

/** A call's request as `readCall` read it: the call, or why it isn't one. */
type CallRead =
  | { readonly call: FunctionRequest }
  | { readonly refusal: unknown };

/** `request` read once (`readFunctionRequest`), its refusal kept. */
const readCall = (request: unknown): CallRead => {
  try {
    return { call: readFunctionRequest(request) };
  } catch (error) {
    return { refusal: error };
  }
};

/**
 * The call `read` read, refused as it was refused, or as
 * `contract.invalid_request` when it isn't of `kind` (when given).
 */
const callAllowed = (
  read: CallRead,
  kind?: FunctionRequest["reference"]["kind"]
): FunctionRequest => {
  if ("refusal" in read) {
    throw read.refusal;
  }
  const { call } = read;
  if (kind !== undefined && call.reference.kind !== kind) {
    throw functionErrors.create("contract.invalid_request");
  }
  return call;
};

/**
 * What `reference` names in `release`: a public function's path, or a
 * workflow reference's query, which is core's to answer, never the App's
 * (workflow-reference-queries.ts). No App function shadows one: the SDK
 * keeps the top-level `workflows` segment for the platform, so a release
 * that registers a function there never seals.
 */
const referenceIn = (
  release: Release,
  reference: FunctionRequest["reference"]
): {
  path: string;
  workflowQuery: ResolvedWorkflowQuery | undefined;
} => {
  if (isWorkflowQueryPath(reference.name)) {
    return {
      path: reference.name,
      workflowQuery: workflowQueryOf(release, reference),
    };
  }
  return {
    path: publicFunctionOf(release, reference),
    workflowQuery: undefined,
  };
};

/**
 * The gate a call core answers itself passes before it reads, its start:
 * the person's role in the App as the call was admitted (`rolesAdmitted`),
 * or else the release not revoked and that role read again, then, last,
 * the caller's own check (an agent's permission, say: `rolesNow`); and the
 * call's deadline, as its invocation would hold it. Answers their roles.
 */
const coreAnsweredGate = async (
  env: Env,
  {
    by,
    admitted,
    release,
    stillAllowed,
    deadline,
  }: {
    by: Pick<Identity, "userId" | "role">;
    admitted: AdmittedCall;
    release: Release;
    stillAllowed: FunctionCallOptions["stillAllowed"];
    deadline: number;
  }
): Promise<FunctionRoles> => {
  requireAdmitted(admitted, by, release);
  let roles = rolesAdmitted(admitted, release, stillAllowed);
  if (roles === undefined) {
    // Check before reading standing/roles so a concurrent revocation or removal
    // is caught by `rolesNow`, and again inside `rolesNow` after roles are read
    // so a pause arriving during role resolution still stops the call.
    await stillAllowed?.();
    roles = await rolesNow(env, by, release, stillAllowed);
  }
  if (Date.now() >= deadline) {
    throw functionErrors.create("function.deadline_exceeded");
  }
  return roles;
};

/** A workflow reference's query, answered as `callFunction` answers a call. */
const answeredWorkflowQuery = async (
  env: Env,
  {
    by,
    caller,
    query,
    call,
    admitted,
    release,
    refused,
    stillAllowed,
    deadline,
  }: {
    by: Pick<Identity, "userId" | "role">;
    deadline: number;
    caller: WorkflowQueryCaller;
    query: ResolvedWorkflowQuery;
    call: FunctionRequest;
    admitted: AdmittedCall;
    release: Release;
    refused: (error: unknown) => FunctionAnswer;
    stillAllowed: FunctionCallOptions["stillAllowed"];
  }
): Promise<FunctionAnswer> => {
  try {
    await coreAnsweredGate(env, {
      by,
      admitted,
      release,
      stillAllowed,
      deadline,
    });
    const result = await callWorkflowQuery(env, caller, query, call.args);
    return {
      result,
      provenance: null,
      manifestHash: release.manifestHash,
    };
  } catch (error) {
    return refused(error);
  }
};

/**
 * A read of who calls or of the organization's people (app-people.ts),
 * as a page of App `app` makes it, answered as `callFunction` answers a
 * call: for the App the call came through (never one its reference
 * names), once the caller passes the gate a call core answers itself
 * passes.
 */
const answeredPeople = async (
  env: Env,
  {
    by,
    of,
    call,
    refused,
    stillAllowed,
    deadline,
    requestId,
    agent,
  }: {
    by: Pick<Identity, "userId" | "role" | "teams"> &
      Partial<Pick<Identity, "staff">>;
    of: CallOf;
    call: FunctionRequest;
    refused: (error: unknown) => FunctionAnswer;
    stillAllowed: FunctionCallOptions["stillAllowed"];
    deadline: number;
    requestId: string;
    /** The chat's agent making the read, when it is one's. */
    agent: CallingAgent | undefined;
  }
): Promise<FunctionAnswer> => {
  try {
    const read = peopleReadOf(call.reference);
    // Anyone without a role in the App learns nothing of it.
    const admitted = await admissionOf(env, by, of);
    const app = admitted.app.id;
    const release = await admittedRelease(env, admitted);
    const roles = await coreAnsweredGate(env, {
      by,
      admitted,
      release,
      stillAllowed,
      deadline,
    });
    const value = await answerPeople(
      memberPeople(env, {
        app,
        userId: by.userId,
        roles: async () => await Promise.resolve(roles),
        declared:
          declaredBinding(release.app, "people", "people") !== undefined,
        // An agent's read is the agent's, for its person; any other is the
        // App's page's.
        actor:
          agent === undefined
            ? { type: "app", appId: app, part: "page" }
            : delegateActorOf({
                subject: {
                  type: "agent",
                  agentId: agentIdSchema.parse(agent.agentId),
                },
                onBehalfOf: by.userId,
                mode: "interactive",
              }),
        requestId,
      }),
      read,
      call.args
    );
    return {
      result: { ok: true, value },
      provenance: null,
      manifestHash: release.manifestHash,
    };
  } catch (error) {
    return refused(error);
  }
};

/**
 * `invocation`, telling `observeReads` what a query read of `release`'s
 * store, where given.
 */
const observedInvocation = (
  invocation: Invocation,
  release: Release,
  observeReads: FunctionCallOptions["observeReads"]
): Invocation => {
  const { store } = release;
  return {
    ...invocation,
    ...(observeReads === undefined || store === null
      ? {}
      : {
          observeReads: (readSet: Record<string, number>) => {
            observeReads(storeIdSchema.parse(store.storeId), readSet);
          },
        }),
  };
};

/**
 * What `call` names in the current release of the App `admitted` let the
 * caller into, the release that answers every page's call: refused while
 * no version is current.
 */
const currentResolution = async (
  env: Env,
  admitted: AdmittedCall,
  call: FunctionRequest
) => {
  const release = await admittedRelease(env, admitted);
  const resolved = referenceIn(release, call.reference);
  return { release, admitted, ...resolved };
};

/**
 * `call` of the public function at `path` of `release` (App `appId`'s),
 * as `callFunction` resolved it, run through the function host for `by`:
 * the tail every call of a function shares, by name or by ID.
 */
const invokedCall = async (
  env: Env,
  {
    by,
    release,
    admitted,
    path,
    call,
    options,
    requestId,
    sources,
    refused,
  }: {
    by: Pick<Identity, "userId" | "role" | "teams"> &
      Partial<Pick<Identity, "staff">>;
    release: Release;
    admitted: AdmittedCall;
    path: string;
    call: FunctionRequest;
    options: FunctionCallOptions;
    requestId: string;
    sources: InvocationSources;
    refused: (error: unknown) => FunctionAnswer;
  }
): Promise<FunctionAnswer> => {
  const {
    deadline,
    stillAllowed,
    parentSession,
    observeReads,
    agent,
    tellsForm,
    receiptScope,
    refusalsKept,
  } = options;
  try {
    const invocation = invocationFor(env, release, {
      by,
      kind: call.reference.kind,
      origin: options.origin,
      admitted,
      requestId,
      deadline,
      ...(stillAllowed === undefined ? {} : { stillAllowed }),
      ...(agent === undefined ? {} : { agent }),
      ...(refusalsKept === undefined ? {} : { refusalsKept }),
      sources,
    });
    // Only a page's answer waits for its commit to be read.
    let commit: Commit | undefined;
    const { store } = release;
    const observed = {
      ...observedInvocation(invocation, release, observeReads),
      ...(options.origin === "page" && store !== null
        ? {
            observeCommit: (moved: Record<string, number>) => {
              commit = {
                storeId: storeIdSchema.parse(store.storeId),
                generations: moved,
              };
            },
          }
        : {}),
    };
    const hosted = hostedRelease(env, release, "live");
    const reference = { path, kind: call.reference.kind };
    // A page's keyed mutation: its form, committed with its writes.
    const submittedCall = call;
    const submittedKey = call.idempotencyKey;
    const submittedApp = admitted.app.id;
    const result = await hostFunctionCall(
      hosted,
      observed,
      reference,
      call.args,
      {
        ...(call.idempotencyKey === undefined
          ? {}
          : { idempotencyKey: call.idempotencyKey }),
        ...(parentSession === undefined ? {} : { parentSession }),
        ...(receiptScope === undefined ? {} : { receiptScope }),
        ...(tellsForm !== true ||
        submittedCall.reference.kind !== "mutation" ||
        submittedKey === undefined
          ? {}
          : {
              // Only for a form some webhook would hear: a receipt
              // whose outbox owes nothing keeps to its own time.
              // Its values left out when the commit wouldn't hold them.
              commitIntent: (startedAt: number) =>
                formHeard(admitted.formsHeardSince, startedAt)
                  ? formIntents(
                      formSubmissionOf({
                        app: submittedApp,
                        userId: by.userId,
                        call: submittedCall,
                        key: submittedKey,
                        path,
                        startedAt,
                      })
                    )
                  : undefined,
            }),
      }
    );
    return {
      result,
      provenance: sources.snapshot(),
      manifestHash: release.manifestHash,
      ...(commit === undefined || !result.ok ? {} : { commit }),
    };
  } catch (error) {
    return refused(error);
  }
};

/** A workflow reference's queries only a page reads (`FunctionCallOptions.page`). */
const isPageOnlyQuery = (name: WorkflowQueryName): boolean =>
  name === "run" || name === "canStart";

/** `callAppFunction`, with all of its options. */
const callFunction = async (
  env: Env,
  by: Pick<Identity, "userId" | "role" | "teams"> &
    Partial<Pick<Identity, "staff">>,
  of: CallOf,
  read: CallRead,
  options: FunctionCallOptions
): Promise<FunctionAnswer> => {
  const { deadline, stillAllowed, kind, agent } = options;
  const sources = invocationSources();
  const requestId = crypto.randomUUID();
  const refused = (error: unknown): FunctionAnswer => ({
    result: { ok: false, error: refusalOf(error, requestId) },
    provenance: null,
    manifestHash: null,
  });
  let call: FunctionRequest;
  try {
    call = callAllowed(read, kind);
  } catch (error) {
    return refused(error);
  }
  // Who calls, and the organization's people: core's own.
  if (isPeoplePath(call.reference.name)) {
    return await answeredPeople(env, {
      by,
      of,
      call,
      refused,
      stillAllowed,
      deadline,
      requestId,
      agent,
    });
  }
  let resolved: Awaited<ReturnType<typeof currentResolution>>;
  try {
    resolved = await currentResolution(
      env,
      await admissionOf(env, by, of),
      call
    );
  } catch (error) {
    return refused(error);
  }
  const { release, path, admitted, workflowQuery } = resolved;
  const appId = admitted.app.id;
  if (workflowQuery !== undefined) {
    if (isPageOnlyQuery(workflowQuery.name) && options.origin !== "page") {
      return refused(functionErrors.create("function.not_found"));
    }
    return await answeredWorkflowQuery(env, {
      by,
      caller: { app: appId, userId: by.userId, staff: by.staff === true },
      query: workflowQuery,
      call,
      admitted,
      release,
      refused,
      stillAllowed,
      deadline,
    });
  }
  return await invokedCall(env, {
    by,
    release,
    admitted,
    path,
    call,
    options,
    requestId,
    sources,
    refused,
  });
};

/**
 * The public function App `app`'s definition gives stable ID `id`, in
 * the release of the App's current version, for `by`: resolved through
 * the definition that release was sealed with (apps.ts,
 * `releaseFunctionsOf`), never by a name a caller holds. `app.not_found`
 * for anyone without a role in the App, `version.not_sealed` while none
 * is current, and `function.not_found` when no public function has the
 * ID.
 */
export const functionById = async (
  env: Env,
  by: Pick<Identity, "userId" | "role" | "teams"> &
    Partial<Pick<Identity, "staff">>,
  app: AppId,
  id: string
): Promise<{
  admitted: AdmittedCall;
  release: Release;
  fn: FunctionManifest;
}> => {
  const admitted = await admitCall(env, by, app);
  const release = await admittedRelease(env, admitted);
  const functions = await releaseFunctionsOf(env, release);
  const path = functions.get(id);
  const fn =
    path !== undefined && Object.hasOwn(release.app.functions, path)
      ? release.app.functions[path]
      : undefined;
  if (fn?.visibility !== "public") {
    throw functionErrors.create("function.not_found");
  }
  return { admitted, release, fn };
};

/**
 * Calls the public function App `app`'s definition gives stable ID
 * `id`, for `by` (a workflow's run, workflows/app-calls.ts): resolved in
 * the release of the App's current version, through the definition that
 * release was sealed with (apps.ts, `releaseFunctionsOf`), never by a
 * name the caller holds, so a rename since the caller was bound reaches
 * the same function, and a function removed reaches nothing
 * (`function.not_found`). Then as any call: `by` needs a role in the App,
 * the function's own validator checks `input`, and a mutation is keyed by
 * `idempotencyKey`, so a retry or replay answers its stored receipt.
 * Answers the call's request ID too, which the App's own evidence of it
 * names (its sensitive reads, a use it refused). Never throws.
 */
export const callAppFunctionById = async (
  env: Env,
  by: Pick<Identity, "userId" | "role" | "teams"> &
    Partial<Pick<Identity, "staff">>,
  app: AppId,
  {
    id,
    input,
    idempotencyKey,
  }: { id: string; input: unknown; idempotencyKey: string },
  options: Pick<FunctionCallOptions, "deadline" | "stillAllowed" | "origin"> & {
    /**
     * Told the function's kind once it is resolved, right before it
     * runs: throws to run nothing (an action that can't be tried once).
     */
    readonly running: (
      kind: FunctionRequest["reference"]["kind"]
    ) => Promise<void>;
  }
): Promise<
  FunctionAnswer & { readonly path: string | null; readonly requestId: string }
> => {
  const sources = invocationSources();
  const requestId = crypto.randomUUID();
  const refused = (error: unknown) => ({
    requestId,
    result: { ok: false as const, error: refusalOf(error, requestId) },
    provenance: null,
    manifestHash: null,
    path: null,
  });
  let resolved: {
    admitted: AdmittedCall;
    release: Release;
    path: string;
    call: FunctionRequest;
  };
  try {
    const { admitted, release, fn } = await functionById(env, by, app, id);
    const { path } = fn;
    resolved = {
      admitted,
      release,
      path,
      call: {
        reference: { name: path, kind: fn.kind },
        args: input,
        // Only a mutation keeps a receipt to answer a retry from.
        ...(fn.kind === "mutation" ? { idempotencyKey } : {}),
      },
    };
    await options.running(fn.kind);
  } catch (error) {
    return refused(error);
  }
  const answer = await invokedCall(env, {
    by,
    release: resolved.release,
    admitted: resolved.admitted,
    path: resolved.path,
    call: resolved.call,
    options: {
      deadline: options.deadline,
      origin: options.origin,
      ...(options.stillAllowed === undefined
        ? {}
        : { stillAllowed: options.stillAllowed }),
      // By the ID, never the path a rename changes.
      receiptScope: `function:${id}`,
    },
    requestId,
    sources,
    refused,
  });
  return { ...answer, path: resolved.path, requestId };
};

/**
 * Calls a public function of App `app` for `by` (spec 32.6): `request`
 * is the call as its caller sent it, as text, bounded before it is read.
 * It runs only against the release of the App's current version, and
 * only if its reference names a public function of its kind there
 * (`publicFunctionOf`); then through the function host, which checks
 * its arguments with the function's own validator and decides the rest.
 * Never throws.
 */
export const callAppFunction = async (
  env: Env,
  by: Pick<Identity, "userId" | "role" | "teams"> &
    Partial<Pick<Identity, "staff">>,
  app: unknown,
  request: unknown,
  /** Where the call comes from, as its entry point names it. */
  origin: InvocationOrigin,
  deadline = Date.now() + platformLimits.serverInvocationWallMs,
  stillAllowed?: () => Promise<void>,
  /** The sandbox session (its call ID) of the Code Mode run that calls. */
  parentSession?: string,
  /** The agent whose call this is (`FunctionCaller.agent`). */
  agent?: CallingAgent
): Promise<FunctionAnswer> =>
  await callFunction(env, by, { app }, readCall(request), {
    deadline,
    origin,
    ...(stillAllowed === undefined ? {} : { stillAllowed }),
    ...(parentSession === undefined ? {} : { parentSession }),
    ...(agent === undefined ? {} : { agent }),
  });

/**
 * A page's call of a workflow reference's mutation (page-workflows.ts),
 * answered as a call is.
 */
const workflowMutationAnswer = async (
  env: Env,
  by: Pick<Identity, "userId" | "role" | "teams"> &
    Partial<Pick<Identity, "staff">>,
  admitted: AdmittedCall,
  call: FunctionRequest
): Promise<FunctionAnswer> => {
  const requestId = crypto.randomUUID();
  try {
    const { value, manifestHash } = await answerWorkflowMutation(
      env,
      { ...by, staff: by.staff === true },
      admitted,
      call
    );
    return {
      result: { ok: true, value },
      provenance: null,
      manifestHash,
    };
  } catch (error) {
    return {
      result: { ok: false, error: refusalOf(error, requestId) },
      provenance: null,
      manifestHash: null,
    };
  }
};

/**
 * Calls a public function of the App `admitted` let `by` into, for a page
 * of theirs, as `callAppFunction` calls it, or one of a workflow
 * reference's mutations, which only a page calls. Never throws.
 */
export const callPageFunction = async (
  env: Env,
  by: Pick<Identity, "userId" | "role" | "teams"> &
    Partial<Pick<Identity, "staff">>,
  admitted: AdmittedCall,
  request: unknown,
  deadline: number,
  options: Pick<FunctionCallOptions, "tellsForm"> = {}
): Promise<FunctionAnswer> => {
  // Read once: a workflow reference's mutation is core's to answer, and
  // only for a page (page-workflows.ts); anything else is a call.
  const read = readCall(request);
  return "call" in read && isWorkflowMutationPath(read.call.reference.name)
    ? await workflowMutationAnswer(env, by, admitted, read.call)
    : await callFunction(env, by, { admitted }, read, {
        deadline,
        origin: "page",
        ...options,
      });
};

/**
 * Whether `request` calls one of a workflow reference's queries
 * (workflow-reference-queries.ts): they read no store, so a live one is
 * read again when the person's runs of the App change, not on a write.
 */
export const callsWorkflowQuery = (request: unknown): boolean => {
  try {
    return isWorkflowQueryPath(readFunctionRequest(request).reference.name);
  } catch {
    return false;
  }
};

/**
 * Whether `request` calls a workflow reference's query a decision's
 * change may change for people other than its run's (its decision
 * queries, and `run`, which a reviewer reads only while one of its
 * decisions asks them): read again when a decision of one of the App's
 * runs changes, for whomever it asks (run-changes.ts,
 * `tellDecisionFollowers`).
 */
export const callsDecisionQuery = (request: unknown): boolean => {
  try {
    return isDecisionQueryPath(readFunctionRequest(request).reference.name);
  } catch {
    return false;
  }
};

/** What a live query's evaluation answered, and what it read. */
export interface EvaluatedQuery {
  readonly answer: FunctionAnswer;
  /**
   * The store it read and the generation of each table it read, once its
   * reads stood as one state of the store; none when it read no store
   * (it failed before it ran, or its App has none).
   */
  readonly reads:
    | { readonly storeId: StoreId; readonly readSet: Record<string, number> }
    | undefined;
}

/**
 * Evaluates a public query of the App `of` names for `by`, as
 * `callAppFunction` calls it, refusing any other kind (`contract.invalid_request`), and
 * answers what it read with its answer: a live query's evaluation
 * (query-subscriptions.ts). Never throws.
 */
export const evaluateAppQuery = async (
  env: Env,
  by: Pick<Identity, "userId" | "role" | "teams"> &
    Partial<Pick<Identity, "staff">>,
  of: CallOf,
  request: string,
  deadline: number,
  /** What its subscription kept already (`FunctionCaller.refusalsKept`). */
  refusalsKept?: Set<string>
): Promise<EvaluatedQuery> => {
  let reads: EvaluatedQuery["reads"];
  const answer = await callFunction(env, by, of, readCall(request), {
    deadline,
    kind: "query",
    origin: "page",
    ...(refusalsKept === undefined ? {} : { refusalsKept }),
    observeReads: (storeId, readSet) => {
      reads = { storeId, readSet };
    },
  });
  return { answer, reads };
};

/**
 * Runs a public action of App `app` for `by` once, for the invocation
 * object that holds it (action-invocation.ts), as `callAppFunction` runs
 * any call: what it returned, or why it failed, and whether the function
 * host was reached at all (a refusal before it ran nothing of the App's). A streaming action
 * (spec 10.7.6) gets `progress`, where its snapshots go, and only one
 * does; `cancelled` stops either. It runs in `version`, the release the
 * invocation recorded, and only while that is still the App's current
 * one (`version.mismatch` otherwise): what runs is always what the record
 * names, so revoking that release stops its result being handed over.
 * Never throws.
 */
export const invokeAppAction = async (
  env: Env,
  by: Pick<Identity, "userId" | "role" | "teams"> &
    Partial<Pick<Identity, "staff">>,
  app: string,
  call: FunctionRequest,
  {
    version,
    progress,
    cancelled,
    deadline,
  }: {
    /** The release the invocation recorded as the one it runs. */
    readonly version: number;
    readonly progress?: ProgressSink;
    readonly cancelled: AbortSignal;
    readonly deadline: number;
  }
): Promise<{
  readonly result: FunctionResult;
  /** Whether the function host was reached: App code may have run. */
  readonly reached: boolean;
  /** How many effects it made, or may have made (`CallOptions.onEffect`). */
  readonly effects: number;
  /**
   * The public action it ran, as the checked release it ran resolved it:
   * what a page's form sent as it names (action-invocation.ts).
   */
  readonly path?: string;
}> => {
  const requestId = crypto.randomUUID();
  let reached = false;
  let effects = 0;
  let resolved: string | undefined;
  try {
    const admitted = await admitCall(env, by, app);
    const { currentVersion } = admitted.app;
    if (currentVersion !== null && currentVersion !== version) {
      throw versionErrors.create("version.mismatch");
    }
    const release = await admittedRelease(env, admitted);
    const path = publicFunctionOf(release, call.reference);
    resolved = path;
    // Only a person's page starts an action's invocation
    // (action-invocation.ts, through page-calls.ts).
    const invocation = invocationFor(env, release, {
      by,
      kind: call.reference.kind,
      origin: "page",
      admitted,
      requestId,
      deadline,
    });
    reached = true;
    const result = await hostFunctionCall(
      hostedRelease(env, release, "live"),
      invocation,
      { path, kind: call.reference.kind },
      call.args,
      {
        ...(call.idempotencyKey === undefined
          ? {}
          : { idempotencyKey: call.idempotencyKey }),
        ...(progress === undefined ? {} : { progress }),
        cancelled,
        onEffect: () => {
          effects += 1;
        },
      }
    );
    return { result, reached, effects, path };
  } catch (error) {
    return {
      result: { ok: false, error: refusalOf(error, requestId) },
      reached,
      effects,
      ...(resolved === undefined ? {} : { path: resolved }),
    };
  }
};
