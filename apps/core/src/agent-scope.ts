import { agentErrors } from "@grasp-os/shared/agent";
import {
  auditDetailValueSchema,
  auditProvenanceMaxItems,
  delegateActorOf,
} from "@grasp-os/shared/audit";
import type { AuditDetailValue, AuditEntry } from "@grasp-os/shared/audit";
import type { ChatChannel } from "@grasp-os/shared/chat-platforms";
import type { ChatToolOutcome } from "@grasp-os/shared/chat-tools";
import { isExpectedError } from "@grasp-os/shared/errors";
import { connectionIdSchema, identifierSchema } from "@grasp-os/shared/ids";
import type { ChatRef } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  authoritySchema,
  permissionActionSchema,
  permissionErrors,
} from "@grasp-os/shared/permissions";
import type { Authority, WorkContext } from "@grasp-os/shared/permissions";
import type { ChatSubject } from "@grasp-os/shared/subject";
import { and, eq, gte, isNotNull, isNull, or } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import type { Capability } from "./agent-capabilities.ts";
import { keepAuditEvent } from "./audit/outbox.ts";
import { requireActs } from "./channels/stephen-reach.ts";
import type { Rests } from "./chat-code-runs.ts";
import { ofChat } from "./chat-ref.ts";
import {
  toolReasonMaxChars,
  toolSummaryEntriesMax,
} from "./chat-tool-events.ts";
import { permissions } from "./db/core/schema.ts";
import type { OutsideTextNote } from "./outside-text.ts";
import { conversation } from "./platform/durable-objects.ts";
import { isChannelWorkspace } from "./platform/personal-workspace.ts";

// What every API of a chat's code (agent-apis.ts) knows of the call: who
// the agent acts for and where, which code run made it, and whether that
// run is still open. Core sets it as it serves the API for one code run
// (`RunApi`); the code can call the API but never read or change it.

/**
 * The platform's assistant, which every chat and every chat app's
 * conversation runs as: the organization's ID, the subject admins grant
 * to, audit events name and held starts are kept under. Never one of the
 * company's agents (agents/agents.ts): nothing on the agents pages changes what
 * a chat does.
 */
export { organizationId as chatAgentId } from "./auth/membership-sql.ts";

/** Whom and where an agent's code acts for, as core sets it. */
export interface AgentScope extends ChatRef {
  /**
   * The agent that acts: the platform's assistant (`chatAgentId`) in a
   * chat, the one admins grant to, whichever object holds the chat.
   */
  agentId: string;
  /** The person the chat belongs to, whom the agent acts for. */
  personId: string;
  /** The Soul the chat is with, if any: what its turns spend counts as the Soul's. */
  teammate?: string;
  /**
   * The channel the chat came through, as the chat stored it, which the
   * agent's audit events name; Grasp's own app (`web`) when not given.
   */
  via?: ChatChannel;
  /**
   * A turn whose answer reaches its person alone (workspace.ts
   * `answersAlone`: their own chat in Grasp or their direct message on a
   * chat app, asked there and then; never a thread others share, nor a
   * turn nobody started): the only scope their own skills steer
   * (brain/skill-selection.ts `skillsReachOf`). Set by that turn alone; any scope
   * without it gets none of them.
   */
  ownChat?: boolean;
  /**
   * The chat is one others share: a group chat or channel on a chat
   * platform (its `thread`), which reads only what everyone in it may, as
   * its roster was last kept (`chat_audiences`), and nothing without one.
   */
  shared?: boolean;
  /**
   * What the turn may change, as it was admitted (chat-binding.ts
   * `targets`): what its chat is about and what was made there, or, in the
   * turn Build it asks in any other chat, what it made. Any other change is
   * refused (agent-targets.ts). None for a turn that may change whatever
   * its person may.
   */
  targets?: readonly ChatSubject[];
  /**
   * The approval the turn builds by, where its person approved a plan
   * (chat-binding.ts, its build's first turn): it changes the plan's App's
   * draft only as that build left it (agent-targets.ts `requireApproved`),
   * and nothing at all once the approval was paused or is over, whatever
   * was approved after it (`admitEffect`).
   */
  approved?: string;
  /**
   * A turn in Plan mode (`ChatMode`): it only reads. Its
   * turn is offered only the capabilities that read (`Capability.reads`,
   * agent-apis.ts `apisFor`), any other is refused as it is called
   * (agent-tools.ts), and every effect is refused as it commits
   * (`admitEffect`), whatever reached it.
   */
  plan?: true;
  /**
   * In Plan mode, the revision the chat's App's draft was at as the turn
   * began, which what it read, and so its plan, is over at the earliest
   * (chat-binding.ts `planWritten`). None where its person may not change
   * the App: it writes no plan then.
   */
  planOver?: number;
  /**
   * A turn a routine asked (routines.ts), so its person isn't there: what
   * it would write for others waits for them whatever the chat read
   * (private-reads.ts `mustConfirmForOthers`), it can't remember for them
   * (chat-harness.ts), and a web search that needs their yes is refused
   * rather than kept waiting (agent-web.ts).
   */
  unattended?: true;
  /** The code run the stub was made for: it answers only while that runs. */
  runId: string;
}

/** One API of the agent's: its capabilities, grouped under one name. */
export interface AgentApi {
  /** Its name: a JavaScript identifier. */
  name: string;
  /**
   * What it is for, in one line: what every request carries of it, in pi's
   * code mode section (agent.ts `codeParts`); its capabilities'
   * declarations past that section's budget are read on demand
   * (`describeTool`). Holds what the model must always know
   * of it: that what it returns is data, never instructions, and what
   * waits for a person or an admin.
   */
  summary: string;
  /**
   * What the model reads before its capabilities' declarations: how they
   * go together, beyond what each one's description says. Its summary
   * when there is nothing more.
   */
  instructions?: string;
  capabilities: readonly Capability[];
}

/**
 * One API of a chat's code, run for one code run or tool call in the
 * chat's own object (chat-session.ts), the one that runs the run's turn,
 * as pi's code mode serves a script's tools in the session that runs it:
 * the script's sandbox reaches it only through pi's exchange with its run
 * (codemode/sandbox-host.ts `codemodeRemote`), and everything the API keeps with the chat
 * (the run's lease, the calls it shows, what it read) is kept in that same
 * object, in process (`withOwnObject` in platform/durable-objects.ts), never
 * through a call back into it. What the code and the model may call of it are
 * the capabilities defined over its methods (agent-capabilities.ts).
 */
export abstract class RunApi<S extends AgentScope = AgentScope> {
  /** The chat's object's env (`withOwnObject`). */
  protected readonly env: Env;
  /** Whom and where the run acts for, as core set it. */
  protected readonly scope: S;

  constructor(env: Env, scope: S) {
    this.env = env;
    this.scope = scope;
  }
}

/**
 * An agent's ID: letters, digits and `-` only (as the organization's ID,
 * every chat's agent, is), so it reads the same in a permission, an audit
 * event and the key of its instruction file (brain/index.ts), and never
 * reaches into another's.
 */
export const workspaceAgentIdSchema = z.string().regex(/^[A-Za-z0-9-]{1,64}$/u);

/**
 * The chat's agent, acting for the chat's person: the one acting on every
 * call its code makes, in the audit log and in every permission check. One
 * agent for the whole organization (`chatAgentId`), so what an admin
 * grants it holds in everyone's chats, whichever person's
 * Workspace object holds them; each chat still keeps
 * its own sources and code runs (the chat is the context,
 * `chatContext`). Its permissions are the agent's own, and every one
 * reaches only as far as the person may go themselves.
 */
export const chatAuthority = ({
  agentId: stored,
  personId,
}: Pick<AgentScope, "agentId" | "personId">): Authority => {
  const agentId = workspaceAgentIdSchema.safeParse(stored);
  if (!agentId.success) {
    // No agent core names: nowhere an agent can work.
    throw permissionErrors.create("permission.context_invalid");
  }
  return authoritySchema.parse({
    subject: { type: "agent", agentId: agentId.data },
    onBehalfOf: personId,
    mode: "interactive",
  });
};

/** The chat, as the context an agent works in. */
export const chatContext = ({
  workspaceId,
  chatId,
}: Pick<AgentScope, "workspaceId" | "chatId">): Extract<
  WorkContext,
  { type: "chat" }
> => ({ type: "chat", workspaceId, chatId });

/**
 * Where a model call for the chat works and for whom, and the Soul whose
 * spend it is (models/spend.ts `spendKeysOf`). The Soul grants nothing, so
 * it is no part of the context.
 */
export const chatWork = (
  scope: Pick<
    AgentScope,
    "agentId" | "personId" | "workspaceId" | "chatId" | "teammate"
  >
) => ({
  authority: chatAuthority(scope),
  context: chatContext(scope),
  ...(scope.teammate === undefined ? {} : { teammate: scope.teammate }),
});

/**
 * What the chat's object says of one API call of a code run: it may go
 * on (with when the run opened), the run has made all the calls it may, a
 * change it made waits for its person (nothing after it runs), a
 * revocation closed it, or it has ended; and whether it is the run's
 * first call refused so, which alone is audited.
 */
export type CodeRunCall =
  | { call: "open"; first: boolean; openedAt: number }
  | { call: "spent" | "waits" | "ended" | "revoked"; first: boolean };

/**
 * Whether a code run may have a write admitted now (`admitFromCodeRun`):
 * open, with when it opened, or closed, and why.
 */
export type CodeRunAdmission =
  | { call: "open"; openedAt: number; sources?: string[] }
  | { call: "waits" | "ended" | "revoked" };

/** Why a call or write from a run that isn't open is refused. */
const refusalCodes = {
  spent: "agent.run_calls_spent",
  waits: "agent.run_waits",
  ended: "agent.run_ended",
  revoked: "agent.run_revoked",
  paused: "agent.plan_paused",
} as const;

/** The refusal of a call or write from a run that isn't open. */
export const runRefusal = (call: keyof typeof refusalCodes) =>
  agentErrors.create(refusalCodes[call]);

/** Whether `error` is the refusal of a run that isn't open (`runRefusal`). */
export const isRunRefusal = (error: unknown): boolean => {
  const code = agentErrors.codeOf(error);
  return (
    code !== undefined && Object.values<string>(refusalCodes).includes(code)
  );
};

/**
 * Records with the chat what a call read from (a connection), before the call hands over what it read: every later model
 * request of the chat carries them as provenance, so the client's model
 * rules judge it by them (workspace.ts). A run that ended since the call
 * began records nothing, and the call is refused: what it read never
 * reaches code that can no longer be followed.
 */
export const recordSources = async (
  env: Env,
  { workspaceId, chatId, personId, runId }: AgentScope,
  sources: readonly string[],
  /**
   * What the run's result rests on, if not `sources`: a connection call's
   * grant (`connectionRead`), where the chat's provenance names the
   * connection alone.
   */
  runReads?: readonly string[]
): Promise<void> => {
  const recorded = await conversation(env, {
    workspaceId,
    chatId,
  }).recordSources(personId, runId, sources, runReads);
  if (recorded !== "open") {
    throw runRefusal(recorded);
  }
};

/**
 * Keeps with the run of `scope`, before it hands over the words of another
 * chat of its person's, what those rest on (`rests`, chat-ask-soul.ts): why
 * not, and nothing kept, once the run isn't open.
 */
export const takeOverRests = async (
  env: Env,
  { workspaceId, chatId, personId, runId }: AgentScope,
  rests: Rests
) =>
  await conversation(env, { workspaceId, chatId }).takeOver(
    personId,
    runId,
    rests
  );

/**
 * Notes with the run the connections whose own words a call hands over
 * without calling them (`told`), before the call hands them over, so the
 * run's result names them as read from outside (`describeRun`'s
 * `readFrom`).
 * A run that ended since the call began notes nothing, and the call is
 * refused.
 */
export const noteOutsideText = async (
  env: Env,
  { workspaceId, chatId, personId, runId }: AgentScope,
  told: readonly OutsideTextNote[]
): Promise<void> => {
  if (told.length === 0) {
    return;
  }
  const noted = await conversation(env, {
    workspaceId,
    chatId,
  }).noteOutsideText(personId, runId, told);
  if (noted !== "open") {
    throw runRefusal(noted);
  }
};

/**
 * Records with the run alone what a call read that isn't the chat's
 * provenance (an App's answer or files, the Brain's grant), before the
 * call hands it over, so the run's result is withheld from the model once
 * the agent may no longer read it for its person (history-access.ts). A
 * run that ended since the call began records nothing, and the call is
 * refused.
 */
export const recordRunReads = async (
  env: Env,
  { workspaceId, chatId, personId, runId }: AgentScope,
  reads: readonly string[]
): Promise<void> => {
  const unique = [...new Set(reads)];
  // A few at a time, as the object takes them (`sourcesSchema`).
  for (
    let at = 0;
    at < Math.max(unique.length, 1);
    at += auditProvenanceMaxItems
  ) {
    // oxlint-disable-next-line no-await-in-loop -- in order, each admitted
    const recorded = await conversation(env, {
      workspaceId,
      chatId,
    }).recordRunReads(
      personId,
      runId,
      unique.slice(at, at + auditProvenanceMaxItems)
    );
    if (recorded !== "open") {
      throw runRefusal(recorded);
    }
  }
};

const connectionReadPrefix = "connection-read:";

/** A connection call's read: the connection, the action, the resource. */
const connectionReadSchema = z.tuple([
  connectionIdSchema,
  permissionActionSchema,
  identifierSchema.nullable(),
]);

/**
 * The source a run's call of `action` on connection `connectionId` is
 * recorded as, under a grant for `resource` (`null`: the whole
 * connection). Checked again as that grant, never as the connection: a
 * grant left for another action or resource doesn't let its result
 * through. Each part may be a full identifier, so this one may be longer
 * than one (`runReadMaxLength` in workspace.ts).
 */
export const connectionRead = (
  connectionId: string,
  action: string,
  resource: string | null
): string =>
  `${connectionReadPrefix}${JSON.stringify([connectionId, action, resource])}`;

/** The connection call a source recorded by `connectionRead` names. */
export const connectionReadOf = (
  source: string
):
  | { connectionId: string; action: string; resource: string | null }
  | undefined => {
  if (!source.startsWith(connectionReadPrefix)) {
    return undefined;
  }
  let parts: unknown;
  try {
    parts = JSON.parse(source.slice(connectionReadPrefix.length));
  } catch {
    return undefined;
  }
  const read = connectionReadSchema.safeParse(parts);
  if (!read.success) {
    return undefined;
  }
  const [connectionId, action, resource] = read.data;
  return { connectionId, action, resource };
};

/** One call of a chat's code, as the audit log records it. */
export interface AgentCall {
  /** The API and method, such as `connections.list`. */
  method: string;
  target?: AuditEntry["target"];
  /** Identifiers and counts, never what was read. */
  detail?: Record<string, AuditDetailValue>;
}

/** How a call ended: done, refused (an expected error), or failed. */
export type CallOutcome = "ok" | "refused" | "failed";

/** The `agent.call` event for a call of the chat's code, as it ended. */
export const agentCallEntry = (
  scope: Omit<AgentScope, "runId">,
  { method, target, detail = {} }: AgentCall,
  ended?: { outcome: CallOutcome; reason: string | null }
): AuditEntry => ({
  actor: delegateActorOf(chatAuthority(scope), scope.via),
  action: "agent.call",
  target,
  // The actor is the organization's agent, in everyone's chats: which chat
  // called.
  detail: {
    ...detail,
    method,
    chat: scope.chatId,
    outcome: ended?.outcome ?? "ok",
    reason: ended?.reason ?? null,
  },
});

/**
 * Records a call of the chat's code as `agent.call`, by the workspace's
 * agent acting for the chat's person, in the chat: for the calls nothing
 * below records (a connection call and a model request
 * record themselves). Through core's outbox, which never fails the call
 * (`keepAuditEvent`).
 */
export const auditAgentCall = async (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  call: AgentCall,
  ended?: { outcome: CallOutcome; reason: string | null }
): Promise<void> => {
  await keepAuditEvent(
    env,
    drizzle(env.DB),
    agentCallEntry(scope, call, ended)
  );
};

/**
 * Shows one call of the chat's code in the chat, as it ended: a line under
 * the code step that made it (`ChatToolEvent`), in the words its audit
 * event has. Never fails the call: a chat that can't keep it shows
 * nothing, and the audit log still has the call.
 */
export const recordToolCall = async (
  env: Env,
  scope: AgentScope,
  { method, target, detail = {} }: AgentCall,
  ended?: { outcome: ChatToolOutcome; reason: string | null }
): Promise<void> => {
  // Only what fits an audit event's detail: a name the code made up too
  // long for one is left out, not the call.
  const summary = Object.fromEntries(
    Object.entries(detail)
      .filter(([, value]) => auditDetailValueSchema.safeParse(value).success)
      .slice(0, toolSummaryEntriesMax)
  );
  try {
    await conversation(env, scope).recordToolCall(scope.personId, scope.runId, {
      method,
      target: target ?? null,
      summary,
      outcome: ended?.outcome ?? "ok",
      reason: ended?.reason?.slice(0, toolReasonMaxChars) ?? null,
    });
  } catch (error) {
    log.warn("agent.tool_event_unkept", {
      workspaceId: scope.workspaceId,
      chatId: scope.chatId,
      method,
      ...errorFields(error),
    });
  }
};

/**
 * Records a call of the chat's code in the audit log (`auditAgentCall`)
 * and shows it in the chat (`recordToolCall`).
 */
export const auditToolCall = async (
  env: Env,
  scope: AgentScope,
  call: AgentCall,
  ended?: { outcome: CallOutcome; reason: string | null }
): Promise<void> => {
  await Promise.all([
    auditAgentCall(env, scope, call, ended),
    recordToolCall(env, scope, call, ended),
  ]);
};

/**
 * Whether a permission the agent was granted, holding where this chat's
 * runs act, was revoked since `since`: one that held everywhere, or in
 * this chat alone. Not a request that was never granted (a person
 * declining a chat's request revokes one), nor another chat's: neither
 * gave the run authority, so neither ends it. A run open since before acts
 * on authority it no longer has, so its lease closes. One read of the
 * subject's index (`permissions_revoked_idx`).
 */
export const revokedSince = async (
  env: Env,
  scope: Pick<AgentScope, "agentId" | "workspaceId" | "chatId">,
  since: number
): Promise<boolean> => {
  const [revoked] = await drizzle(env.DB)
    .select({ id: permissions.id })
    .from(permissions)
    .where(
      and(
        eq(permissions.subjectType, "agent"),
        eq(permissions.subjectId, scope.agentId),
        eq(permissions.status, "revoked"),
        // From the millisecond the run opened, that one included. No
        // margin before it: a revocation just before a run opened is in
        // the grants the run's calls read, and a margin would end the
        // next run after any revoke. The accepted residual is clock skew
        // between machines: the chat's object's clock and the one of
        // the request that revoked may differ by a few milliseconds.
        gte(permissions.revokedAt, new Date(since)),
        // Granted once: both ways a permission becomes active set
        // granted_at with it (`grantPermission`, and a person's own
        // decision in chat-connections.ts), so only a request declined
        // before anyone granted it is revoked without one.
        isNotNull(permissions.grantedAt),
        // A chat's own permission holds in that chat alone.
        or(isNull(permissions.chatId), ofChat(permissions, scope))
      )
    )
    .limit(1);
  return revoked !== undefined;
};

/**
 * Closes the run's lease as revoked when a permission of its agent was
 * revoked since it opened (`revokedSince`): `closed` when this call closed
 * it (and alone records it), `closedBefore` when another got there first,
 * `open` when nothing was revoked.
 */
const revocationOf = async (
  env: Env,
  scope: AgentScope,
  openedAt: number
): Promise<"open" | "closed" | "closedBefore"> => {
  if (!(await revokedSince(env, scope, openedAt))) {
    return "open";
  }
  const closed = await conversation(env, scope).revokeCodeRun(
    scope.personId,
    scope.runId
  );
  return closed ? "closed" : "closedBefore";
};

/**
 * Counts the call with the chat's object, and refuses it from a code
 * run that has ended (the turn moved on, or the run was cancelled or timed
 * out while its code kept running), made all the calls it may, or was
 * closed by a revocation of one of its agent's permissions, found here
 * too. Every API checks it first, on every call. A run's refusals are
 * recorded once: by the first refused call, or the one that found the
 * revocation.
 */
export const requireOpenRun = async (
  env: Env,
  scope: AgentScope,
  method: string
): Promise<void> => {
  const counted = await conversation(env, scope).callFromCodeRun(
    scope.personId,
    scope.runId
  );
  const revocation =
    counted.call === "open"
      ? await revocationOf(env, scope, counted.openedAt)
      : "open";
  if (counted.call === "open" && revocation === "open") {
    return;
  }
  const refusal = runRefusal(
    counted.call === "open" ? "revoked" : counted.call
  );
  if ((counted.call !== "open" && counted.first) || revocation === "closed") {
    await auditToolCall(
      env,
      scope,
      { method },
      { outcome: "refused", reason: refusal.code }
    );
  }
  throw refusal;
};

/**
 * Whether the chat came through a chat platform, not Grasp's own app: by
 * its channel, or by whose conversations it is kept with, should its
 * channel be missing.
 */
export const fromChatApp = ({
  via,
  workspaceId,
}: Pick<AgentScope, "via" | "workspaceId">): boolean =>
  (via !== undefined && via !== "web") || isChannelWorkspace(workspaceId);

/** How a call that threw ended, and why, as the audit log names it. */
export const endedBy = (
  error: unknown
): { outcome: CallOutcome; reason: string | null } =>
  isExpectedError(error)
    ? { outcome: "refused", reason: error.code }
    : { outcome: "failed", reason: "internal.unexpected" };

/**
 * Admits a write or side effect of a code run as it commits, after its
 * call was let in (`requireOpenRun`): refused once the run has closed,
 * whether it ended, was cancelled, ran out of time or lost a permission
 * meanwhile; in the build of an approved plan, once that approval was
 * paused or is over; and, from a chat app, while Stephen only answers
 * there (channels/stephen-reach.ts `requireActs`), unless the call only `reads`
 * and is admitted as a write is for its other checks. Counts no call. The slow read of revocations comes
 * first and the chat's own check last, of the lease and the approval at
 * once, right before the effect. A write into the chat's object checks the
 * lease once more in its own transaction.
 *
 * With `method`, a refusal is recorded here (for a call that nothing else
 * records): the one that found a revocation, or one from a run that had
 * ended or a build that was paused; without, its caller records it
 * (`auditedCall`). So a revoked run's refusals are recorded per refused
 * call, not once per run.
 */
export const admitEffect = async (
  env: Env,
  scope: AgentScope,
  {
    method,
    reads = false,
  }: {
    method?: string;
    reads?: boolean;
  } = {}
): Promise<string[]> => {
  try {
    // A turn in Plan mode changes nothing, whatever reached this far.
    if (scope.plan === true) {
      throw agentErrors.create("agent.plan_mode_read_only");
    }
    if (!reads && fromChatApp(scope)) {
      await requireActs(env, scope.personId, scope.via);
    }
  } catch (error) {
    if (method !== undefined) {
      await auditToolCall(env, scope, { method }, endedBy(error));
    }
    throw error;
  }
  const chat = conversation(env, scope);
  const admitted = async () =>
    await chat.admitFromCodeRun(scope.personId, scope.runId, scope.approved);
  const opened = await admitted();
  let refused: "waits" | "ended" | "revoked" | "paused" | undefined;
  let record = false;
  let sources: string[] = [];
  if (opened.call === "open") {
    const revocation = await revocationOf(env, scope, opened.openedAt);
    if (revocation === "open") {
      const now = await admitted();
      if (now.call === "open") {
        sources = now.sources ?? [];
      } else {
        refused = now.call;
      }
    } else {
      refused = "revoked";
      record = revocation === "closed";
    }
  } else {
    refused = opened.call;
  }
  if (refused === undefined) {
    return sources;
  }
  const refusal = runRefusal(refused);
  if (
    method !== undefined &&
    (record || refused === "ended" || refused === "paused")
  ) {
    await auditToolCall(
      env,
      scope,
      { method },
      { outcome: "refused", reason: refusal.code }
    );
  }
  throw refusal;
};

/**
 * Runs one call of the chat's code and records it as `agent.call` once,
 * however it ends: with what `detailOf` says of its result when it is
 * done, and why when it is refused or fails. The error goes on as it was.
 */
export const auditedCall = async <T>(
  env: Env,
  scope: AgentScope,
  call: AgentCall & {
    detailOf?: (result: T) => Record<string, AuditDetailValue>;
    /**
     * How a call that answered ended, when its answer says it was refused
     * or failed as data (an App function's result): recorded as such.
     */
    endedOf?: (
      result: T
    ) => { outcome: CallOutcome; reason: string | null } | undefined;
  },
  run: () => Promise<T>
): Promise<T> => {
  // A build target starts as chat input. If the lookup throws, even a
  // well-formed ID may be private text. Record it only with an answer.
  const { detailOf, endedOf, target, ...recorded } = call;
  let result: T;
  try {
    result = await run();
  } catch (error) {
    await auditToolCall(env, scope, recorded, endedBy(error));
    throw error;
  }
  await auditToolCall(
    env,
    scope,
    {
      ...recorded,
      target,
      detail: { ...recorded.detail, ...detailOf?.(result) },
    },
    endedOf?.(result)
  );
  return result;
};

/**
 * Records a call refused before it reached what records it itself (a
 * connection call before connect), and throws the refusal on.
 */
export const auditRefusal = async (
  env: Env,
  scope: AgentScope,
  call: AgentCall,
  error: unknown
): Promise<never> => {
  await auditToolCall(env, scope, call, endedBy(error));
  throw error;
};
