import {
  attachmentsMetaKey,
  confirmedMetaKey,
  effectKeyMetaKey,
  findMetaKey,
  isNeverDispatch,
  isNeverTool,
  maxRetryAfterSeconds,
  stampMetaKey,
  webAddressesIn,
} from "@grasp-os/runtime/connector";
import type { RecoveryMode } from "@grasp-os/runtime/connector";
import type { CapabilityClaims } from "@grasp-os/shared/capability";
import {
  connectErrors,
  toolClassOf,
  homeSignatureRead,
  homeReadPermission,
} from "@grasp-os/shared/connect";
import type {
  ConnectCall,
  ConnectResult,
  HeldOutcome,
  PendingReference,
} from "@grasp-os/shared/connect";
import {
  attachmentsMatch,
  attachmentsProperty,
  attachmentsSchema,
} from "@grasp-os/shared/connector-attachments";
import type { AttachmentBytes } from "@grasp-os/shared/connector-attachments";
import { toBase64 } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import { maxCallInputBytes } from "@grasp-os/shared/held-edits";
import type { Json } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import type { BatchItem } from "drizzle-orm/batch";
import { z } from "zod";

import { admitGeneration, checkAutonomous } from "./autonomous.ts";
import { changeOf } from "./changes.ts";
import type { CallChange } from "./changes.ts";
import { usableConnection } from "./connections.ts";
import type { Connection } from "./connections.ts";
import type { Manifests } from "./connector-lookup.ts";
import { nativeAction, nativeServer } from "./connectors.ts";
import type { BuildRan } from "./connectors.ts";
import { readHomeSignature } from "./home-signature.ts";
import {
  effectKeyOf,
  hashCall,
  idempotencyStore,
  keptOf,
  recoveryWaitMs,
  replay,
  scopeOf,
} from "./idempotency.ts";
import type { Repeat, Row, StoredAnswer } from "./idempotency.ts";
import { mailboxOfCall, requirePointedMailbox } from "./mailboxes.ts";
import type { CallMailbox } from "./mailboxes.ts";
import { connectorAction } from "./mcp-connectors.ts";
import { McpError } from "./mcp.ts";
import type { McpServer, McpTool, McpToolResult } from "./mcp.ts";
import {
  declinedAs,
  heldFilesOf,
  hold,
  keyMadeFor,
  waitingUnder,
} from "./pending.ts";
import type { HeldAction } from "./pending.ts";
import {
  checkResourceScope,
  didNothing,
  hasSideEffect,
  isAccessDenied,
  isRemote,
  uncertainFailure,
  withProvenance,
} from "./policy.ts";
import { markIfGrantLacks, pauseFor, requireUnpaused } from "./tokens.ts";
import type { RefusedCall } from "./tokens.ts";
import {
  asChosen,
  onlyReads,
  requireChosen,
  requireSuiteUnblocked,
} from "./tool-choices.ts";

/** What a call's server is used for: calling its tool. */
type CallServer = Pick<McpServer, "call">;

const retryAfterSchema = z.object({
  error: z.object({
    code: z.string().optional(),
    retryAfterSeconds: z.number().nonnegative(),
  }),
});

/**
 * `connect.server_unavailable` for a call its tool says did nothing, with
 * the wait the tool passed on, if it did (`{ error: { retryAfterSeconds } }`,
 * as runtime/connector reports a provider's `retry-after`). A native
 * connector's tool that says its provider rate limited it (`{ error: {
 * code: "throttled" } }`, for a 429 or what its `isThrottled` says is a
 * rate limit) pauses the connection for the wait first, so every other
 * caller waits with it (`connect.rate_limited`), and names what the pause
 * has left: the egress already paused it for a 429 it saw, and told the
 * connector how long for.
 */
const notPerformed = async (
  env: Env,
  { id, serverKind: kind }: Connection,
  { output }: McpToolResult
): Promise<Error> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    parsed = undefined;
  }
  const error = retryAfterSchema.safeParse(parsed).data?.error;
  // A vendor's 429 the egress saw is paused already; its time left comes
  // back here and is stored again from now, longer by the call's latency
  // at most, as the pause keeps the later end.
  let wait: number | undefined;
  if (kind === "native" && error?.code === "throttled") {
    wait = await pauseFor(env.DB, id, error.retryAfterSeconds);
  } else if (error !== undefined) {
    wait = Math.min(Math.ceil(error.retryAfterSeconds), maxRetryAfterSeconds);
  }
  return connectErrors.create(
    "connect.server_unavailable",
    wait === undefined ? undefined : { retryAfterSeconds: wait }
  );
};

/**
 * Whether a native connector's tool was refused access because the
 * connection's grant lacks a right of the tool's own class while that
 * class is on (`classesOn`, as core signed it), which marks it for its
 * person to reconnect, in place (tokens.ts `markIfGrantLacks`). Any other
 * refusal is the provider's to tell, with its reason: the connection stays
 * connected, its tokens kept. The tool is weighed as the call found it
 * (`Refusable.rights`), never looked up again: a client connector's live
 * version may have changed, or gone, since the call went out.
 */
const refusedForRights = async (
  { env, connection, rights, classesOn }: Refusable,
  result: McpToolResult
): Promise<boolean> => {
  if (rights === undefined || !isAccessDenied(connection.serverKind, result)) {
    return false;
  }
  return await markIfGrantLacks(env, connection.id, { ...rights, classesOn });
};

/**
 * A call connect carried out, or answered from its stored answer: its
 * result, or the tool's error (`failed`), which goes back to the caller as
 * `connect.action_failed` once it is audited.
 */
export interface CallDone extends StoredAnswer {
  sideEffect: boolean;
  replayed: boolean;
  /** Stores a side effect's answer, in one batch with its audit events. */
  commit?: BatchItem<"sqlite">;
  /** Spends the key if that batch fails: the effect happened, unrecorded. */
  spend?: () => Promise<unknown>;
  /** Held for the person to confirm, not carried out. */
  pending?: PendingReference;
  /** How a call of unknown outcome was recovered, if it was. */
  recovery?: RecoveryMode;
  /** Its effect was found (recovery `find`): the answer is the original's. */
  reconciled?: boolean;
  /** What it changed, as its native connector said: kept with its answer. */
  change?: CallChange;
  /** A read core may keep as a source (`ConnectResult.keep`). */
  keep?: ConnectResult["keep"];
}

/** What a held call answers: nothing done yet. */
const heldAnswer: StoredAnswer = {
  result: { output: "null", provenance: [] },
  failed: false,
};

/**
 * How far a call got: whether its action has a side effect (once found),
 * whether it was answered as a repeat of an earlier call (`replayed`), and
 * whether it claimed its key to go out (`claimed`): from then on, an error
 * leaves its outcome unknown.
 */
export interface CallProgress extends Repeat, BuildRan {
  sideEffect?: boolean;
  claimed?: boolean;
  /** Set once a call of unknown outcome was taken up again to recover it. */
  recovery?: RecoveryMode;
  /** Set once its connection is found: its connector, as the catalog names it. */
  provider?: string;
  /** Set once its tool is found: the mailbox a mail tool's call named. */
  mailbox?: CallMailbox;
}

type Input = Record<string, Json>;

const isInput = (input: Json): input is Input =>
  typeof input === "object" && input !== null && !Array.isArray(input);

/**
 * A call's input as its tool takes it: an object of arguments, as MCP
 * tools take, of at most `maxCallInputBytes`.
 */
const inputOf = (input: Json): Input => {
  if (!isInput(input)) {
    throw connectErrors.create("connect.invalid");
  }
  if (
    new TextEncoder().encode(JSON.stringify(input)).byteLength >
    maxCallInputBytes
  ) {
    throw connectErrors.create("connect.input_too_large");
  }
  return input;
};

/** The tool's answer, as connect stores and returns it. */
const answerOf = ({
  output,
  provenance,
  isError,
}: McpToolResult): StoredAnswer => ({
  result: { output, provenance },
  failed: isError,
});

/**
 * The tool a call names, and how to reach its server. A native connector's
 * tool comes from its manifest, and its server (an isolate, with the
 * connection's token for its egress) is only opened once the call passed
 * every check. A connector's server is asked for the tool, which is what
 * the rules and its choice make of it.
 */
const actionFor = async (
  env: Env,
  connection: Connection,
  claims: CapabilityClaims,
  action: string,
  input: Input,
  ran: BuildRan
): Promise<{
  tool: McpTool;
  recovery: RecoveryMode;
  /** The native connector build that serves it (`Connector.release`). */
  release: string | null;
  /** It attaches files (GRA-887): only a native connector's write does. */
  takesFiles: boolean;
  /** A native connector's tool's own class, as declared: `Refusable.rights`. */
  rights?: Refusable["rights"];
  open: () => Promise<CallServer>;
  openLookup: () => Promise<CallServer>;
}> => {
  // Never, whatever is allowed: before anything else is looked up. Nor
  // a tool's input that names it as what to do (`isNeverDispatch`), so
  // a harmless name can't carry it; the tool stays callable otherwise.
  if (isNeverTool(action) || isNeverDispatch(input)) {
    throw connectErrors.create("connect.never");
  }
  // The chat's agent's call of a connector's or a suite's tool goes by the
  // choice stored for it now (tool-choices.ts): refused before anything
  // is sent when nobody chose one, or it is Never; a suite's once its
  // connector declares it, a connector's after its admin's block.
  const chosenNow = async () =>
    await requireChosen(env.DB, claims, connection, action);
  if (connection.serverKind === "native") {
    const native = await nativeAction(env, connection, action, ran);
    // An admin's block on the suite is the last word, whoever calls.
    await requireSuiteUnblocked(env.DB, connection, action);
    const chosen = await chosenNow();
    return {
      tool: asChosen(
        native.tool,
        chosen,
        onlyReads(toolClassOf(native.declared))
      ),
      recovery: native.declared.recovery,
      takesFiles: native.declared.takesFiles === true,
      rights: {
        toolClass: toolClassOf(native.declared),
        readOnly: native.declared.readOnly,
      },
      release: native.connector.release,
      open: async () => await nativeServer(env, connection, native, claims),
      openLookup: async () =>
        await nativeServer(
          env,
          connection,
          native,
          claims,
          native.declared.routes.filter(({ method }) => method === "GET")
        ),
    };
  }
  // A tool its server lists now, taken to be what the rules make of it.
  const { tool, choice, open } = await connectorAction(
    env,
    connection,
    action,
    claims.toolClass,
    chosenNow
  );
  // A remote server's call of unknown outcome is never recovered.
  return {
    tool: asChosen(tool, choice),
    recovery: "none",
    release: null,
    takesFiles: false,
    open,
    openLookup: open,
  };
};

/**
 * The web addresses a read of `tool` on `connection` would visit with
 * `input` (`webAddressesIn`), made by a chat's agent: those its person
 * didn't type in the chat (`ConnectCall.typedAddresses`). Such a read is a
 * side effect (policy.ts `hasSideEffect`), held for its person in every
 * chat: whoever an address names gets what the call sends, so an address
 * the agent wrote may carry anything the chat read, and the person
 * decides on the address itself. Only a read of a remote server visits: a
 * native connector's reads reach its own vendor's hosts, and a change
 * waits for its person anyway (R7). An App's or a workflow run's own
 * calls aren't held for it: their code is their builders', reviewed as
 * such (an App's call made with a chat's arguments is GRA-2220).
 */
const visitsOf = (
  claims: CapabilityClaims,
  connection: Connection,
  tool: McpTool,
  input: Input,
  typedAddresses: readonly string[] = []
): string[] => {
  const byChatAgent =
    claims.authority.subject.type === "agent" &&
    claims.origin.context.type === "chat";
  if (!byChatAgent || !tool.readOnly || !isRemote(connection.serverKind)) {
    return [];
  }
  const typed = new Set(typedAddresses);
  return webAddressesIn(input).filter((address) => !typed.has(address));
};

/**
 * Whether the call is an agent's of a paid tool (`McpTool.paid`), which
 * spends the company's money: it runs only once its person confirmed it.
 * An App's or a workflow run's call of one isn't held: its admin approved
 * the binding it comes through.
 */
const agentSpends = ({ authority }: CapabilityClaims, tool: McpTool): boolean =>
  tool.paid === true && authority.subject.type === "agent";

/**
 * Whether a call of `tool` waits for its person though it only reads: one
 * that visits addresses they didn't type (`visitsOf`), and an agent's every
 * call of a paid tool (`agentSpends`).
 */
const asksFirst = (
  claims: CapabilityClaims,
  tool: McpTool,
  visits: readonly string[]
): boolean => visits.length > 0 || agentSpends(claims, tool);

/** Whether the call is made on its person's own Home (core's home-calls.ts). */
const onHome = ({ origin }: CapabilityClaims): boolean =>
  origin.context.type === "home";

/**
 * Whether a side effect waits for its person. One a person is there for
 * (`interactive`) waits for them to confirm it on a view of the exact
 * input (R7), a read that asks first too (`asksFirst`). A
 * workflow run's side effects come from reviewed code or pass a decision,
 * and run. The held action a person just confirmed (`held`) runs, and so
 * does what they pressed on their own Home (`onHome`): core signs a side
 * effect there only for that press, on exactly what they were shown.
 */
const mayDispatch = (
  claims: CapabilityClaims,
  held: HeldAction | undefined
): boolean => {
  const { mode, autonomous } = claims.authority;
  if (mode === "workflow") {
    return true;
  }
  if (mode === "interactive") {
    return held !== undefined || onHome(claims);
  }
  if (mode !== "autonomous" || !autonomous) {
    return false;
  }
  return (
    autonomous.trust === "bounded" ||
    autonomous.trust === "notify" ||
    (autonomous.trust === "ask_first" &&
      autonomous.approvedHash === autonomous.proposalHash)
  );
};

const mustHold = (claims: CapabilityClaims, held?: HeldAction): boolean =>
  !mayDispatch(claims, held);

/**
 * The connection a call may use, as `usableConnection` says; for a held
 * action, only while it reaches the account it reached when the action was
 * held (CN15). A call no grant allows may change something only through a
 * shared connection (core's ungranted-reads.ts): through a personal one,
 * it may only read. A call of the person's own Home reaches their own
 * personal connections alone, and may change something there
 * (`mustHold`).
 */
export const connectionFor = async (
  env: Env,
  claims: CapabilityClaims,
  connectionId: string,
  held?: HeldAction
): Promise<Connection> => {
  const connection = await usableConnection(
    env.DB,
    connectionId,
    claims.authority.onBehalfOf
  );
  if (held !== undefined && connection.accountId !== held.accountId) {
    throw connectErrors.create("connect.connection_changed");
  }
  if (
    claims.authority.mode === "autonomous" &&
    (connection.ownerUserId !== null ||
      connection.scope !== "shared" ||
      held !== undefined ||
      claims.origin.context.type !== "teammate")
  ) {
    throw connectErrors.create("connect.connection_not_found");
  }
  if (onHome(claims)) {
    if (connection.ownerUserId === null) {
      throw connectErrors.create("connect.connection_not_found");
    }
    return connection;
  }
  if (
    claims.origin.permissionId === null &&
    !claims.readOnly &&
    connection.ownerUserId !== null
  ) {
    throw connectErrors.create("connect.read_only");
  }
  return connection;
};

/**
 * How the held call `claims` name stands (`HeldOutcome`), for a caller
 * whose capability for that call is verified: authorised now as the call
 * itself would be, on a connection it may use now, and for the resource
 * the call was for. Read from connect's one record of it: the held action
 * while it waits, else its key's row, which its confirmation claimed in
 * the same write that took it (pending.ts `takeToSend`), so it is never
 * between the two. Throws `connect.pending_not_found` when no such call
 * was held or stored. `pendingActionId` is the held action, while it
 * waits.
 */
export const heldOutcome = async (
  env: Env,
  claims: CapabilityClaims
): Promise<{ outcome: HeldOutcome; pendingActionId?: string }> => {
  const { authority, connectionId, resource, action, idempotencyKey } = claims;
  if (idempotencyKey === null) {
    throw connectErrors.create("connect.invalid");
  }
  await connectionFor(env, claims, connectionId);
  const pendingActionId = await waitingUnder(env, claims);
  if (pendingActionId !== undefined) {
    return { outcome: { state: "waiting" }, pendingActionId };
  }
  const row = await idempotencyStore(
    env.DB,
    {
      subject: authority.subject,
      onBehalfOf: authority.onBehalfOf,
      connectionId,
      action,
      idempotencyKey,
      resource,
    },
    ""
  ).find();
  // Only the call for the resource this capability was checked for.
  if (row === undefined || row.resource !== resource) {
    throw connectErrors.create("connect.pending_not_found");
  }
  let answer: StoredAnswer;
  try {
    answer = replay(row, row.inputHash, Date.now());
  } catch (error) {
    const reason = connectErrors.codeOf(error);
    // Declined by its person, ended with its day, or dropped unsent.
    if (reason === "connect.declined") {
      return { outcome: declinedAs(row.output) };
    }
    // Confirmed, and being sent now.
    if (reason === "connect.call_in_progress") {
      return { outcome: { state: "sending" } };
    }
    if (reason === undefined) {
      throw error;
    }
    // Sent, and nobody can tell whether it took effect: never "failed",
    // which would read as "not done".
    if (reason === "connect.outcome_unknown") {
      return { outcome: { state: "unknown", reason } };
    }
    // Its person said what became of it: as they said, never more.
    if (
      reason === "connect.resolved_done" ||
      reason === "connect.resolved_not_done"
    ) {
      return { outcome: { state: "resolved", reason } };
    }
    // Its answer is no longer kept.
    return { outcome: { state: "failed", reason, output: null } };
  }
  return {
    outcome: answer.failed
      ? {
          state: "failed",
          reason: "connect.action_failed",
          output: answer.result.output,
        }
      : { state: "done", result: answer.result },
  };
};

type Store = ReturnType<typeof idempotencyStore>;

/**
 * When `replay` found the call of unknown outcome (`refusal` says so), the
 * row read again: its answer, if another call stored one in between (a
 * recovery that finished), as any repeat gets it; the row itself, for
 * recovery, only while it is still of unknown outcome. Undefined when
 * `refusal` says otherwise, or the row went.
 */
const unknownRow = async (
  store: Store | undefined,
  refusal: unknown,
  progress: CallProgress
): Promise<{ stored?: StoredAnswer; recovering?: Row } | undefined> => {
  if (
    store === undefined ||
    connectErrors.codeOf(refusal) !== "connect.outcome_unknown"
  ) {
    return undefined;
  }
  const row = await store.find();
  if (row === undefined) {
    return undefined;
  }
  try {
    return { stored: store.replayRow(row, progress) };
  } catch (error) {
    if (connectErrors.codeOf(error) === "connect.outcome_unknown") {
      return { recovering: row };
    }
    throw error;
  }
};

/**
 * What an earlier call under the same key says of this one: its answer,
 * for a repeat; the row of a call of unknown outcome a native connector's
 * call may recover (`recovering`); nothing, for a first call. Any other
 * refusal of the repeat is thrown. Only a native connector's call
 * recovers: a remote server's stays unknown, and isn't even asked for its
 * tools.
 */
const earlierCall = async (
  store: Store | undefined,
  connection: Connection,
  progress: CallProgress,
  autonomous: boolean,
  /** The call holds its claim already: no earlier call to answer it. */
  claimed = false
): Promise<{ stored?: StoredAnswer; recovering?: Row }> => {
  if (claimed) {
    return {};
  }
  try {
    return { stored: await store?.replay(progress) };
  } catch (error) {
    // A company action of uncertain delivery needs sponsor reconciliation.
    const read =
      !autonomous && connection.serverKind === "native"
        ? await unknownRow(store, error, progress)
        : undefined;
    if (read === undefined) {
      throw error;
    }
    return read;
  }
};

/**
 * Whether the call `row` records may be recovered now by `recovery`, or
 * else the `connect.outcome_unknown` to answer: with the wait until it may
 * be (`retryAfterSeconds`), or without, when it never may (no recovery, a
 * call its person must confirm, one another connector release claimed,
 * past the horizon). Another release may tag, find or repeat differently:
 * one that didn't tag yet would look for a tag that isn't there, and send.
 */
const requireRecoverable = (
  row: Row,
  {
    recovery,
    release,
    mustConfirm,
  }: { recovery: RecoveryMode; release: string | null; mustConfirm: boolean }
): void => {
  const recoverable =
    recovery !== "none" &&
    !mustConfirm &&
    release !== null &&
    row.connectorVersion === release;
  const waitMs = recoverable ? recoveryWaitMs(row, Date.now()) : null;
  if (waitMs === null) {
    throw connectErrors.create("connect.outcome_unknown");
  }
  if (waitMs > 0) {
    throw connectErrors.create("connect.outcome_unknown", {
      retryAfterSeconds: Math.min(
        Math.ceil(waitMs / 1000),
        maxRetryAfterSeconds
      ),
    });
  }
};

/**
 * Refuses a tool that isn't a read for work that may only read
 * (`readOnly`), before it is held or run: a read can't turn into a change
 * further on, whatever the code that called it asks. A read it holds only
 * because it asks first (`asksFirst`) is still a read, and waits for its
 * person. An agent's call of a paid tool (`agentSpends`) that is neither
 * the held action its person confirmed (`held`) nor will wait for them
 * (`mustHold`) is refused (`connect.tool_paid`), whatever core signed: it
 * would be paid for with nobody asked. So is every one from the person's
 * Home, looked up or pressed, as Home says nowhere what a press costs.
 */
const requireAllowedEffect = (
  claims: CapabilityClaims,
  tool: McpTool,
  held: HeldAction | undefined
): void => {
  if (claims.readOnly && !tool.readOnly) {
    throw connectErrors.create("connect.read_only");
  }
  if (
    agentSpends(claims, tool) &&
    held === undefined &&
    !mustHold(claims, held)
  ) {
    throw connectErrors.create("connect.tool_paid");
  }
};

/**
 * Whether core may keep what a read answered as sources in the Brain
 * (`ConnectResult.keep`): only when its server named the items it read (a
 * name `withProvenance` makes up from the tool is no item).
 * An error answer goes back as `connect.action_failed`, never as a result.
 */
const keepOf = (answered: McpToolResult): ConnectResult["keep"] =>
  answered.provenance.length > 0 ? true : undefined;

/** What a refused call is weighed with (`refusedForRights`). */
interface Refusable {
  env: Env;
  connection: Connection;
  tool: McpTool;
  input: Input;
  /**
   * A native connector's tool's own class and whether it only reads, as
   * the call found it (`actionFor`); none for any other server's.
   */
  rights: Pick<RefusedCall, "toolClass" | "readOnly"> | undefined;
  /** The classes on for anyone: `CapabilityClaims.classesOn`. */
  classesOn: CapabilityClaims["classesOn"];
}

/**
 * What a call whose session didn't start answers (`error`, mcp.ts
 * `unsent`): an error of connect's own thrown as it started, as it is;
 * after a 429, which paused the connection (mcp-connectors.ts), that
 * pause's wait (`connect.rate_limited`); otherwise
 * `connect.server_unavailable`.
 */
const unsentAnswer = async (
  env: Env,
  connection: Connection,
  error: McpError
): Promise<Error> => {
  if (isExpectedError(error.cause)) {
    return error.cause;
  }
  if (error.status === 429) {
    await requireUnpaused(env.DB, connection.id);
  }
  return connectErrors.create("connect.server_unavailable");
};

/** One call of a read, its answer as the tool gave it. */
const readOnce = async (
  called: Refusable,
  open: () => Promise<CallServer>
): Promise<Omit<CallDone, "sideEffect">> => {
  const { env, connection, tool, input } = called;
  // Every refusal is behind: only now may a token be read.
  const server = await open();
  let answered: McpToolResult;
  try {
    answered = await server.call(tool.name, input);
  } catch (error) {
    // Too much to read is the caller's to fix by asking for less (a page,
    // fields), not a server that is down.
    if (error instanceof McpError && error.answerTooLarge) {
      throw connectErrors.create("connect.answer_too_large");
    }
    if (error instanceof McpError && error.unsent) {
      throw await unsentAnswer(env, connection, error);
    }
    throw error instanceof McpError
      ? connectErrors.create("connect.server_unavailable")
      : error;
  }
  const read = withProvenance(connection, tool.name, answered);
  if (didNothing(connection.serverKind, read)) {
    throw await notPerformed(env, connection, read);
  }
  // Refused for a right its grant lacks: answered as on any connection
  // that needs connecting again, once marked so.
  if (await refusedForRights(called, read)) {
    throw connectErrors.create("connect.connection_inactive");
  }
  const keep = keepOf(answered);
  return {
    ...answerOf(read),
    replayed: false,
    ...(keep === undefined ? {} : { keep }),
  };
};

/**
 * What a write that went through changed, as its native connector says;
 * one it reports in a way that can't be kept leaves the call of unknown
 * outcome, as an answer that can't be read does: never kept without it.
 */
const changeAfterWrite = async (
  connection: Connection,
  done: McpToolResult,
  store: Store
): Promise<CallChange | undefined> => {
  try {
    return changeOf(connection, done);
  } catch {
    await store.spend();
    throw connectErrors.create("connect.outcome_unknown");
  }
};

/** A side effect about to go out under its claimed key. */
interface Sent extends Refusable {
  /** The call's capability ID, for what is logged of it. */
  callId: string;
  /** The call's `_meta`: its effect key, for a native connector. */
  meta: Record<string, Json> | undefined;
  /**
   * The bytes of the files it attaches, checked against its input's
   * digests: sent with the call itself, never with a lookup, and kept
   * nowhere.
   */
  files: AttachmentBytes;
  store: Store;
  open: () => Promise<CallServer>;
  /** Its server for a lookup (`find`): the action's GET routes only. */
  openLookup: () => Promise<CallServer>;
}

/**
 * `meta` with the files a call attaches (`attachmentsMetaKey`): their
 * bytes in base64 by digest, for the tool to check against its input's.
 * `meta` itself when there are none.
 */
const withFiles = (
  meta: Record<string, Json> | undefined,
  files: AttachmentBytes
): Record<string, Json> | undefined => {
  const parts = Object.entries(files);
  if (meta === undefined || parts.length === 0) {
    return meta;
  }
  return {
    ...meta,
    [attachmentsMetaKey]: Object.fromEntries(
      parts.map(([sha256, bytes]) => [sha256, toBase64(bytes)])
    ),
  };
};

/** The error `made` makes, or the one it throws making it. */
const errorOf = async (made: Promise<Error>): Promise<unknown> => {
  try {
    return await made;
  } catch (error) {
    return error;
  }
};

/**
 * Sends a side effect whose key this call claimed, once, and reads how it
 * ended: its answer, stored with its audit events; the key spent when the
 * outcome is unknown; freed only when the call certainly did nothing.
 */
const sendClaimed = async (
  sent: Sent,
  server: CallServer,
  recovering = false
): Promise<Omit<CallDone, "sideEffect">> => {
  const { env, connection, tool, input, meta, files, store } = sent;
  let done: McpToolResult;
  try {
    done = withProvenance(
      connection,
      tool.name,
      await server.call(tool.name, input, withFiles(meta, files))
    );
  } catch (error) {
    // Refused by connect itself before anything went out (a tool an admin
    // blocked meanwhile, set to Never, or chosen otherwise than the call
    // was prepared under, or a server whose handshake says it no longer
    // speaks the version the tool was read in: mcp-connectors.ts): nothing
    // was sent, so the key is free, as for a call that did nothing (below).
    const refusal = connectErrors.codeOf(error);
    if (
      refusal === "connect.tool_blocked" ||
      refusal === "connect.tool_off" ||
      refusal === "connect.class_changed" ||
      refusal === "connect.server_changed"
    ) {
      await (recovering ? store.spend() : store.release(refusal));
      throw error;
    }
    // ...or the session the call needed (an older revision's handshake, a
    // native connector's isolate) didn't start, so its tool was never
    // called (mcp.ts `unsent`).
    if (error instanceof McpError && error.unsent) {
      const unsent = await errorOf(unsentAnswer(env, connection, error));
      await (recovering
        ? store.spend()
        : store.release(connectErrors.codeOf(unsent)));
      throw unsent;
    }
    // However the request failed, it may have reached the tool, and the
    // tool may have acted (mcp.ts `McpError`): the key is spent. Only a
    // native connector that says it did nothing frees it (below).
    await store.spend();
    throw connectErrors.create("connect.outcome_unknown");
  }
  // Its error is kept as the answer to every repeat, unless it leaves open
  // whether the write took effect (the tool says so, or it is a remote
  // server's, which can't tell): then, as for an answer lost on its way to
  // connect, the key is spent, and the error isn't kept, which would tell
  // every repeat the action failed when it may have happened.
  if (uncertainFailure(connection.serverKind, tool, done)) {
    await store.spend();
    throw connectErrors.create("connect.outcome_unknown");
  }
  // ...or the tool is one connect trusts to say it did nothing: then the
  // key is free, and the caller may try again. A recovery's send leaves
  // the call as it was, unknown, instead: the earlier send may still have
  // happened, and freeing the key would start the horizon of its first
  // claim (and its connector build) afresh.
  if (didNothing(connection.serverKind, done)) {
    const refused = await errorOf(notPerformed(env, connection, done));
    await (recovering
      ? store.spend()
      : store.release(connectErrors.codeOf(refused)));
    throw refused;
  }
  // ...or the provider refused it access, and the connection's grant lacks
  // a right of the tool's class: it is marked for its person to reconnect,
  // in place, and the call answered as on any connection that needs it. A
  // native connector's refusal comes before it acts (policy.ts
  // `uncertainFailure`), so the key is freed, as for a call that did
  // nothing: the same call goes through once they have reconnected.
  if (await refusedForRights(sent, done)) {
    await (recovering
      ? store.spend()
      : store.release("connect.connection_inactive"));
    throw connectErrors.create("connect.connection_inactive");
  }
  const answer = answerOf(done);
  return {
    ...answer,
    replayed: false,
    commit: store.completion(answer),
    spend: store.spend,
    change: await changeAfterWrite(connection, done, store),
  };
};

/**
 * Looks up the effect of a recovered call (recovery `find`) under its
 * retaken claim: its answer if it happened; undefined if the tool says it
 * certainly didn't, so the call may go out. Anything else (no answer, an
 * error, an outcome it can't tell) spends the key again, as unknown, with
 * a new claim time, so the next recovery waits a window of its own.
 */
const findEffect = async (
  connection: Connection,
  tool: McpTool,
  input: Input,
  meta: Record<string, Json>,
  server: CallServer,
  store: Store
): Promise<(StoredAnswer & { change?: CallChange }) | undefined> => {
  let found: McpToolResult;
  try {
    found = withProvenance(
      connection,
      tool.name,
      await server.call(tool.name, input, meta)
    );
  } catch {
    await store.spend();
    throw connectErrors.create("connect.outcome_unknown");
  }
  if (!found.isError) {
    return {
      ...answerOf(found),
      change: await changeAfterWrite(connection, found, store),
    };
  }
  // Only "certainly not there", never "the lookup did nothing" (a
  // throttled GET), lets the call go out again.
  if (connection.serverKind === "native" && found.effectAbsent) {
    return undefined;
  }
  await store.spend();
  throw connectErrors.create("connect.outcome_unknown");
};

/**
 * Recovers a side effect of unknown outcome that `requireRecoverable`
 * let through: takes its key again (`retake`, so of two recoveries one
 * goes out), then sends it again (`repeat`), or looks its effect up first
 * (`find`): found, its answer is the call's; certainly absent, it is sent
 * under the same claim, with a new egress window for the send.
 */
const recover = async (
  sent: Sent,
  row: Row,
  recovery: RecoveryMode,
  progress: CallProgress
): Promise<Omit<CallDone, "sideEffect">> => {
  // Every refusal is behind: only now may a token be read. A lookup's
  // server lets only the action's GET routes out: a `find` that tried to
  // write would be refused at the egress, before anything left.
  const server = await (recovery === "find" ? sent.openLookup() : sent.open());
  await sent.store.retake(row);
  // A recovery may go out again: no repeat answered from the stored row.
  progress.replayed = undefined;
  progress.claimed = true;
  progress.recovery = recovery;
  if (recovery === "find") {
    const found = await findEffect(
      sent.connection,
      sent.tool,
      sent.input,
      { ...sent.meta, [findMetaKey]: true },
      server,
      sent.store
    );
    if (found !== undefined) {
      return {
        ...found,
        replayed: false,
        recovery,
        reconciled: true,
        commit: sent.store.completion(found),
        spend: sent.store.spend,
      };
    }
    // Claimed anew, while this call still holds it, right before it goes
    // out: a lookup that ran long sends nothing under a claim another took.
    // Its credential refused meanwhile, the call stays unknown, its key
    // spent as a failed lookup leaves it. A pause or an inactive
    // connection is answered as itself, to wait out or connect again;
    // anything else as unknown.
    let fresh: CallServer;
    try {
      fresh = await sent.open();
    } catch (error) {
      await sent.store.spend();
      const code = connectErrors.codeOf(error);
      if (
        code === "connect.rate_limited" ||
        code === "connect.connection_inactive"
      ) {
        throw error;
      }
      log.error("call.recovery_failed", errorFields(error));
      throw connectErrors.create("connect.outcome_unknown");
    }
    await sent.store.restamp();
    return { ...(await sendClaimed(sent, fresh, true)), recovery };
  }
  return { ...(await sendClaimed(sent, server, true)), recovery };
};

/**
 * The `_meta` a side effect is sent with: for a native connector, its
 * effect key, a workflow run's mail stamp (`stamp`), and whether it is
 * the held action its person just confirmed (`confirmed`); nothing for
 * any other server, whose tools are code we don't review, and where
 * nothing is recovered.
 */
const nativeMetaOf = async (
  connection: Connection,
  scope: Parameters<typeof effectKeyOf>[0],
  stamp: string | null,
  confirmed: boolean
): Promise<Record<string, Json> | undefined> =>
  connection.serverKind === "native"
    ? {
        [effectKeyMetaKey]: await effectKeyOf(scope),
        ...(stamp === null ? {} : { [stampMetaKey]: stamp }),
        ...(confirmed ? { [confirmedMetaKey]: true } : {}),
      }
    : undefined;

/**
 * The files a call attaches (GRA-887), checked before it is held or sent:
 * only a native write that takes files is given any, its input names them
 * all by digest (`attachments`, exactly the platform's schema), and the
 * bytes beside it are those and no others, of the length and the SHA-256
 * each digest says. Refused as invalid otherwise, with nothing held or
 * sent. What is held keeps the digests only; the bytes are dropped here.
 */
const requireFiles = async (
  takesFiles: boolean,
  input: Input,
  supplied: AttachmentBytes | undefined
): Promise<AttachmentBytes> => {
  if (!takesFiles) {
    if (supplied !== undefined) {
      throw connectErrors.create("connect.invalid");
    }
    return {};
  }
  const named = Object.hasOwn(input, attachmentsProperty)
    ? attachmentsSchema.safeParse(input[attachmentsProperty])
    : undefined;
  if (named?.success === false) {
    throw connectErrors.create("connect.invalid");
  }
  const bytes = supplied ?? {};
  if (!(await attachmentsMatch(named?.data ?? [], bytes))) {
    throw connectErrors.create("connect.invalid");
  }
  return bytes;
};

/**
 * Refuses the confirmation of a held action unless the bytes it comes
 * with (`supplied`) are those of the files its input attaches, by the
 * digests its person was shown (`connect.files_changed`); and unless it
 * comes with none when it attaches none. Asked before the action is taken,
 * so a refusal leaves it waiting.
 */
export const requireHeldFiles = async (
  manifests: Manifests,
  connection: Connection,
  call: Pick<ConnectCall, "action" | "input">,
  supplied: AttachmentBytes | undefined
): Promise<void> => {
  const entries = await heldFilesOf(manifests, call, connection);
  if (entries === undefined) {
    if (supplied !== undefined) {
      throw connectErrors.create("connect.invalid");
    }
    return;
  }
  if (
    entries === "unreadable" ||
    !(await attachmentsMatch(entries, supplied ?? {}))
  ) {
    throw connectErrors.create("connect.files_changed");
  }
};

/** The idempotency store of a call of `scope`, if it has a key. */
const storeOf = (
  env: Env,
  scope: ReturnType<typeof scopeOf>,
  inputHash: string,
  autonomous: CapabilityClaims["authority"]["autonomous"]
): Store | undefined =>
  scope === undefined
    ? undefined
    : idempotencyStore(env.DB, scope, inputHash, autonomous);

/**
 * Tells `progress` what `ran` says of the build a call found: all of it
 * for a first call. A call taken up to recover `recovering` is the one
 * the build that claimed it made, so its event names that build (as the
 * earlier call's row told `progress`), whichever is live now, and why a
 * version isn't run only of that build.
 */
const tellBuild = (
  progress: CallProgress,
  ran: BuildRan,
  recovering: Row | undefined
): void => {
  if (
    recovering === undefined ||
    recovering.connectorVersion === null ||
    recovering.connectorVersion === ran.connectorVersion
  ) {
    Object.assign(progress, ran);
  }
};

/** Only a signed Home read of the owner's native Gmail can use the
 * mailbox permission for a signature. Other calls keep their own gate. */
const permissionForCall = (
  claims: CapabilityClaims,
  connection: Connection
) => {
  if (!onHome(claims) || claims.action !== homeSignatureRead) {
    return { permission: claims.action, signature: false };
  }
  if (
    !claims.readOnly ||
    connection.serverKind !== "native" ||
    connection.provider !== "google" ||
    connection.scope !== "personal"
  ) {
    throw connectErrors.create("connect.invalid");
  }
  return { permission: homeReadPermission(claims.action), signature: true };
};

const needsKey = (claims: CapabilityClaims) =>
  claims.idempotencyKey === null && claims.authority.mode !== "interactive";
const previewAutonomous = async (
  env: Env,
  claims: CapabilityClaims,
  input: Input,
  tool: McpTool,
  sideEffect: boolean
): Promise<CallDone | undefined> => {
  const { autonomous } = claims.authority;
  if (autonomous) {
    if (
      tool.inputProperties !== undefined &&
      Object.keys(input).some(
        (key) => tool.inputProperties?.includes(key) !== true
      )
    ) {
      throw connectErrors.create("connect.invalid");
    }
    if (sideEffect && mustHold(claims)) {
      // The office parks the proposal. A new signed capability must
      // carry the approval, never a chat confirmation of this call.
      const state = autonomous.trust === "shadow" ? "shadow" : "held";
      return {
        sideEffect: false,
        replayed: false,
        failed: false,
        result: {
          output: JSON.stringify({
            state,
            proposalHash: autonomous.proposalHash,
          }),
          provenance: [],
        },
      };
    }
    if (sideEffect) {
      await admitGeneration(env, autonomous);
    }
  }
  return undefined;
};
/**
 * `carryOut`, under the claim `taken` holds when given: then the call
 * answers no earlier call, claims nothing again, and always goes out
 * under it.
 */
const carryOutCall = async (
  env: Env,
  claims: CapabilityClaims,
  call: Omit<ConnectCall, "capability">,
  progress: CallProgress,
  held?: HeldAction,
  taken?: Store
): Promise<CallDone> => {
  const { resource, idempotencyKey } = claims;
  const connection = await connectionFor(env, claims, call.connectionId, held);
  progress.provider = connection.provider;
  const input = inputOf(call.input);
  // A repeat of a side effect gets its stored result before anything goes
  // out, not even a look at the server's tools.
  const inputHash = await hashCall(resource, input);
  await checkAutonomous(
    env,
    claims,
    inputHash,
    connection.serverKind === "native"
  );
  const scope = scopeOf(claims, call);
  const store =
    taken ?? storeOf(env, scope, inputHash, claims.authority.autonomous);
  // Only a side effect has a stored row: one found makes this a repeat
  // (`progress.replayed`), answered or refused as the earlier call ended.
  // One of unknown outcome may yet be recovered (`recovering`), once its
  // action says how; the same input only, as `replay` checked first. A
  // claim taken over is this call's own.
  const { stored, recovering } = await earlierCall(
    store,
    connection,
    progress,
    claims.authority.mode === "autonomous",
    taken !== undefined
  );
  if (stored !== undefined) {
    progress.sideEffect = true;
    return { ...stored, sideEffect: true, replayed: true };
  }
  // A call of unknown outcome taken up to recover is no repeat on its way
  // there: a refusal before `requireRecoverable` (its action gone from the
  // version live now, its tool turned off) is this call's own.
  if (recovering !== undefined) {
    progress.replayed = undefined;
  }

  const { signature, permission } = permissionForCall(claims, connection);
  const ran: BuildRan = {};
  let found: Awaited<ReturnType<typeof actionFor>>;
  try {
    found = await actionFor(env, connection, claims, permission, input, ran);
  } finally {
    tellBuild(progress, ran, recovering);
  }
  const { tool, recovery, release, takesFiles, rights, open, openLookup } =
    found;
  // The mailbox a mail tool's call names, read once: what its event
  // records, refused or not, and what a chat's agent is held to below.
  const mailbox = mailboxOfCall(claims, connection, tool, input);
  progress.mailbox = mailbox;
  const visits = visitsOf(claims, connection, tool, input, call.typedAddresses);
  const sideEffect = hasSideEffect(tool, asksFirst(claims, tool, visits));
  progress.sideEffect = sideEffect;
  requireAllowedEffect(claims, tool, held);
  checkResourceScope(resource, tool, input);
  requirePointedMailbox(claims, mailbox);
  const files = await requireFiles(takesFiles, input, call.attachments);
  const preview = await previewAutonomous(env, claims, input, tool, sideEffect);
  if (preview) {
    return preview;
  }
  if (recovering !== undefined) {
    // Refused here, it is answered as the repeat it is: the earlier call's
    // outcome, still unknown. A recovery clears it again (`recover`).
    progress.replayed = true;
    // Recovered only as the call itself would run now: every check above
    // has passed again (the capability core signed for this caller now,
    // the connection, the scope), never by a call a person must confirm,
    // which would be held anew instead.
    requireRecoverable(recovering, {
      recovery: sideEffect ? recovery : "none",
      release,
      mustConfirm: mustHold(claims, held),
    });
  }
  if (sideEffect && mustHold(claims, held)) {
    // A call no person is there for (`unattended`) brings its own key,
    // never one connect makes: without one its side effect is refused,
    // not held.
    if (needsKey(claims)) {
      throw connectErrors.create("connect.idempotency_key_required");
    }
    const pending = await hold(env, claims, connection, {
      input,
      inputHash,
      idempotencyKey,
      stamp: call.stamp ?? null,
      visits,
    });
    return { ...heldAnswer, sideEffect, replayed: false, pending };
  }

  if (signature) {
    const value = await readHomeSignature(env, connection.id);
    return {
      result: { output: JSON.stringify(value), provenance: [] },
      failed: false,
      sideEffect: false,
      replayed: false,
    };
  }
  if (!sideEffect && taken === undefined) {
    return {
      ...(await readOnce(
        {
          env,
          connection,
          tool,
          input,
          rights,
          classesOn: claims.classesOn,
        },
        open
      )),
      sideEffect,
    };
  }
  if (store === undefined || scope === undefined) {
    throw connectErrors.create("connect.idempotency_key_required");
  }
  const meta = await nativeMetaOf(
    connection,
    scope,
    call.stamp ?? null,
    held !== undefined
  );
  const sent: Sent = {
    env,
    callId: claims.jti,
    connection,
    tool,
    input,
    rights,
    classesOn: claims.classesOn,
    meta,
    files,
    store,
    open,
    openLookup,
  };
  if (recovering !== undefined) {
    return {
      ...(await recover(sent, recovering, recovery, progress)),
      sideEffect,
    };
  }
  // Every refusal is behind: only now may a token be read.
  const server = await open();
  // A claim taken over is this call's already.
  const earlier =
    taken === undefined
      ? await store.claim(progress, release, keptOf(claims, input))
      : undefined;
  if (earlier !== undefined) {
    return { ...earlier, sideEffect, replayed: true };
  }
  // Claimed: the call may go out now, so whatever fails from here on
  // (spending or freeing the key included) leaves its outcome unknown,
  // but for connect's own refusal before sending (`sendClaimed`).
  progress.claimed = true;
  return { ...(await sendClaimed(sent, server)), sideEffect };
};

/**
 * Ends as of unknown outcome the claim the confirmation that took `held`
 * made at `taken` (`takeToSend`), should the call it sent still hold it as
 * being sent: something unexpected failed after the take. Whether it did:
 * a call that ended any other way left its own end.
 */
export const endTakenUnknown = async (
  env: Env,
  claims: CapabilityClaims,
  call: Omit<ConnectCall, "capability">,
  held: HeldAction,
  taken: Date
): Promise<boolean> => {
  const scope = scopeOf(claims, call);
  if (scope === undefined) {
    return false;
  }
  const store = idempotencyStore(env.DB, scope, held.inputHash);
  store.adopt(taken, keyMadeFor(held));
  return await store.spend();
};

/**
 * Carries out one call whose capability is verified: `claims` say exactly
 * this connection, resource, action and idempotency key, for this subject
 * and person. A side effect a person is there for (a read that asks
 * first too, `asksFirst`) is held for the person instead
 * (`pending`), unless it is the held action `held` they just confirmed.
 * Throws a `connect.*` error when it refuses the call or the call fails;
 * `progress` says how far it got.
 */
export const carryOut = async (
  env: Env,
  claims: CapabilityClaims,
  call: Omit<ConnectCall, "capability">,
  progress: CallProgress,
  held?: HeldAction,
  /** When the confirmation that took `held` claimed its key (`takeToSend`). */
  taken?: Date
): Promise<CallDone> => {
  const scope = scopeOf(claims, call);
  if (held === undefined || taken === undefined || scope === undefined) {
    return await carryOutCall(env, claims, call, progress, held);
  }
  // The claim its confirmation made: this call sends under it, and one
  // refused before it went out ends it with why (`adopt`).
  const store = idempotencyStore(env.DB, scope, held.inputHash);
  store.adopt(taken, keyMadeFor(held));
  try {
    return await carryOutCall(env, claims, call, progress, held, store);
  } catch (error) {
    if (progress.claimed !== true) {
      await store.release(connectErrors.codeOf(error) ?? "internal");
    }
    throw error;
  }
};
