import { Validator } from "@cfworker/json-schema";
import {
  eventErrorCodes,
  eventNameSchema,
  eventPollResultSchema,
  eventsPollMethod,
  isNeverTool,
  maxRetryAfterSeconds,
} from "@grasp-os/runtime/connector";
import type {
  ActionManifest,
  EventManifest,
  EventPollResult,
} from "@grasp-os/runtime/connector";
import { connectErrors } from "@grasp-os/shared/connect";
import type { EventListener } from "@grasp-os/shared/connect";
import { isRecord } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";

import { nativeConnector } from "./bundled-connectors.ts";
import type { NativeConnector } from "./bundled-connectors.ts";
import type { Connection } from "./connections.ts";
import { eventServer, nativeAction } from "./connectors.ts";
import { SourceError } from "./event-kinds.ts";
import type {
  GapAnswer,
  PollAnswer,
  PollRequest,
  ReadEvent,
  RequestBudget,
} from "./event-kinds.ts";
import { McpError } from "./mcp.ts";
import { checkResourceScope } from "./policy.ts";

// Events a release's connector declares (MCP's Events extension,
// SEP-3415; runtime/connector's event.ts), listened for as connect's own
// types are (events.ts), each poll run in a fresh isolate of the
// connector, as a call of the event's read action is. The type of one is
// `<connector>/<event>`: a connector's name has no `/`, nor has an event's.
//
// The ways it can go wrong, which the tests start from:
//
// - Hearing more than the permission covers: the event's read action is
//   the manifest's, never the isolate's word; it must be one of the
//   connector's own read-only actions, and none Grasp never runs
//   (`isNeverTool`, as a call of it is refused): the manifest's own
//   checks, made again here. Core sends a listener only where the permission allows
//   an action, and says which (`EventListener.action`): connect listens
//   only where that is the event's, on a native connection to the very
//   connector that declares it, for its provider, with a resource exactly
//   where the action has one. Each event outboxed names the manifest's
//   action, which core checks the permission against again as it
//   delivers it. A connector made from a URL, kept in connect's own
//   tables, declares nothing connect listens for: only the release's do.
// - A poll reaching past the action: the egress lets through only the
//   action's routes, with its resource's path segment bound to the
//   permission's resource, and the poll's own resource argument is that
//   resource (`checkResourceScope`, as a call's is held to it). The
//   connection's credential goes only where a call of the action's would
//   (`credentialHosts`).
// - A hostile or broken answer: it is read as the shared shape strictly
//   (`eventPollResultSchema`: at most 100 events of 16 KiB, a cursor of at
//   most 4 KiB, no `reason`), read up to `maxAnswerBytes`, or refused
//   whole, as a failed poll. Every event must be of the event polled and
//   fit its declared payload, its ID one an event is delivered under as
//   it is (`maxEventIdLength`, and never `sha256:`, which connect's own
//   types' hashed IDs begin with); a poll from no cursor answers no
//   events, no more and no gap (no backfill). An event ID answered twice
//   in one page is passed on once.
// - A source kept due for ever: a poll that says more is waiting is polled
//   again at once only `maxRepolls` times in a row (events.ts).
// - A poll that never ends: it has `pollTimeoutMs`, its isolate's egress
//   closing with it, and a sync starts no poll once its own time is spent
//   (events.ts `syncTimeMs`), connect's own types first.
// - Its refusals: the vendor's rate limit waits as asked, from a minute
//   to an hour, and counts as a failure, as connect's own types' 429s do,
//   so one that never ends is recorded as failing; its refusal of the
//   connection's access is a failure, read daily only after `failedLimit`
//   in a row, as connect's own types' are; any other failure backs off.

/** A connector's declared event, as connect listens for it. */
export interface DeclaredEvent {
  /** Its type: `<connector>/<event>`. */
  type: string;
  connector: NativeConnector;
  /** Its name, as its connector declares it. */
  name: string;
  declared: EventManifest;
  /** Its read action, as the manifest declares it. */
  action: ActionManifest;
}

/**
 * What separates a declared event's connector from its name in its type:
 * no type of connect's own has it.
 */
export const declaredTypeSeparator = "/";

/**
 * The declared event `type` names, if this release's connector declares
 * it, carried by one of its own read-only actions that Grasp runs
 * (`isNeverTool`). A lookup by name is
 * `Object.hasOwn` or a Map's, so `constructor` names nothing.
 */
export const declaredEventOf = (type: string): DeclaredEvent | undefined => {
  const parts = type.split(declaredTypeSeparator);
  const [connectorName, name] = parts;
  if (
    parts.length !== 2 ||
    connectorName === undefined ||
    name === undefined ||
    !eventNameSchema.safeParse(name).success
  ) {
    return undefined;
  }
  const connector = nativeConnector(connectorName);
  const events = connector?.manifest.events ?? {};
  const declared = Object.hasOwn(events, name) ? events[name] : undefined;
  if (connector === undefined || declared === undefined) {
    return undefined;
  }
  const { actions } = connector.manifest;
  const action = Object.hasOwn(actions, declared.action)
    ? actions[declared.action]
    : undefined;
  return action?.readOnly === true && !isNeverTool(declared.action)
    ? { type, connector, name, declared, action }
    : undefined;
};

/**
 * Whether connect may listen on `connection`, active or not, for
 * `listener`'s declared `event`, as far as the event says: on a native
 * connection to the connector that declares it, for its provider, where
 * the listener's permission allows its read action, and on the one
 * resource it names if the action has a resource, on the whole
 * connection if it hasn't. Who may listen on the connection at all is
 * events.ts's to say.
 */
export const mayListenDeclared = (
  listener: EventListener,
  { connector, declared, action }: DeclaredEvent,
  connection: Connection
): boolean =>
  connection.serverKind === "native" &&
  connection.server === connector.manifest.name &&
  connection.provider === connector.manifest.provider &&
  listener.action === declared.action &&
  (action.resource === null) === (listener.resource === null);

/**
 * How long one poll may take, its isolate's requests and all: a sync
 * reads a source after another, within its own time (events.ts
 * `syncTimeMs`), which a poll begun just before it ends overruns by this
 * at most.
 */
export const pollTimeoutMs = 10_000;

/**
 * Most bytes of a poll's answer connect reads: a valid one is at most 100
 * events of 16 KiB of data each and a 4 KiB cursor, under 2 MiB as JSON
 * however its text is escaped.
 */
const maxAnswerBytes = 2 * 1024 * 1024;

/**
 * Requests a poll counts against the sync's request budget: the
 * connection's credential, which may be refreshed, and the call of its
 * isolate, the requests the sync's own invocation sends. What the isolate
 * sends goes out through the egress, each request its own invocation of
 * it, at most as many as the isolate is loaded with
 * (`connectorIsolateRequests`): not counted here. What bounds a sync's
 * polls is its time (events.ts `syncTimeMs`) and `pollTimeoutMs`.
 */
const requestsPerPoll = 2;

/**
 * Longest ID an event is delivered under (core's `connectorEventSchema`).
 * Connect's own types hash a longer one (`sha256:`, events.ts); a
 * declared event's is taken as it is, its payload being only its data.
 */
const maxEventIdLength = 200;

/** The prefix of an ID connect hashed: no declared event's ID has it. */
const hashedIdPrefix = "sha256:";

/** The vendor's rate limit's wait, in seconds: at least a minute, at most an hour. */
const rateLimitWait = (data: unknown): number => {
  const asked =
    isRecord(data) && typeof data.retryAfterSeconds === "number"
      ? data.retryAfterSeconds
      : 0;
  return Number.isFinite(asked)
    ? Math.min(Math.max(Math.ceil(asked), 60), maxRetryAfterSeconds)
    : 60;
};

/**
 * What a poll its isolate refused or failed fails with: the vendor's rate
 * limit (SEP-3415's ResourceExhausted) as a throttled read, which waits as
 * long as it asks, held to a minute to an hour, and counts, as a 429 of
 * connect's own types does; its refusal of the connection's access
 * (Forbidden) as a refused read, which counts; and anything else, an
 * error the isolate made up or no answer at all, as a failure that backs
 * off. Nothing the isolate says is logged but its code.
 */
const pollFailure = (error: unknown): unknown => {
  if (!(error instanceof McpError) || error.refusal === undefined) {
    return error;
  }
  const { code, data } = error.refusal;
  if (code === eventErrorCodes.resourceExhausted) {
    return new SourceError("The vendor is rate limiting the poll", {
      retryAfterMs: rateLimitWait(data) * 1000,
      status: 429,
    });
  }
  if (code === eventErrorCodes.forbidden) {
    return new SourceError("The vendor refused the connection's access", {
      status: 403,
    });
  }
  return new SourceError(`The poll failed (${code})`);
};

/** Each declared event's payload validator, made on first use. */
const validators = new Map<string, Validator>();

/** Whether `data` fits what `event` declares its payload is. */
const fitsPayload = (event: DeclaredEvent, data: unknown): boolean => {
  let validator = validators.get(event.type);
  if (validator === undefined) {
    validator = new Validator(event.declared.contract.payload, "2020-12");
    validators.set(event.type, validator);
  }
  return validator.validate(data).valid;
};

/** An answer refused whole: the poll failed, and its cursor isn't kept. */
const notDeclared = (why: string): SourceError =>
  new SourceError(`The connector's poll answer ${why}`);

/** The shared shape of `answer`, if it has it; reading it may throw on one nested deep. */
const resultOf = (answer: unknown): EventPollResult | undefined => {
  try {
    const parsed = eventPollResultSchema.safeParse(answer);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
};

/**
 * What `event`'s isolate answered to `request`, checked as outside input
 * (above): the events, each once, where to poll on from, whether more is
 * waiting, and whether some were skipped. Throws a `SourceError` for any
 * answer that isn't one.
 */
export const checkedAnswer = (
  event: DeclaredEvent,
  request: Pick<PollRequest, "cursor">,
  answer: unknown
): PollAnswer | GapAnswer => {
  const result = resultOf(answer);
  if (result === undefined) {
    throw notDeclared("isn't one connect reads");
  }
  const { events: answered, cursor, hasMore, truncated } = result;
  if (
    request.cursor === null &&
    (answered.length > 0 || hasMore || truncated)
  ) {
    throw notDeclared("from now says more than where now is");
  }
  const seen = new Set<string>();
  const events: ReadEvent[] = [];
  for (const { eventId, name, data } of answered) {
    if (name !== event.name) {
      throw notDeclared("has an event of another name");
    }
    if (
      eventId.length > maxEventIdLength ||
      eventId.startsWith(hashedIdPrefix)
    ) {
      throw notDeclared("has an event ID no event is delivered under");
    }
    let fits = false;
    try {
      fits = fitsPayload(event, data);
    } catch {
      fits = false;
    }
    if (!fits) {
      throw notDeclared("has data its event doesn't declare");
    }
    if (!seen.has(eventId)) {
      seen.add(eventId);
      events.push({ id: eventId, payload: data });
    }
  }
  return truncated
    ? { events, cursor, hasMore, truncated }
    : { events, cursor, hasMore };
};

/**
 * Polls `request`'s source of `event` on `connection`, in a fresh isolate
 * of its connector held to the event's read action, for the resource the
 * source is held to, counted against the sync's budget. Its answer,
 * checked (`checkedAnswer`).
 */
export const pollDeclared = async (
  env: Env,
  event: DeclaredEvent,
  request: PollRequest,
  connection: Connection,
  budget: RequestBudget
): Promise<PollAnswer | GapAnswer> => {
  for (let spent = 0; spent < requestsPerPoll; spent += 1) {
    budget.spend();
  }
  // The action as a call of it finds it: of this connection's connector,
  // for its provider.
  const native = nativeAction(connection, event.declared.action);
  const resource = request.resource === "" ? null : request.resource;
  const field = native.declared.resource;
  if ((field === null) !== (resource === null)) {
    throw connectErrors.create("connect.resource_out_of_scope");
  }
  const args: Record<string, Json> =
    field === null || resource === null ? {} : { [field]: resource };
  checkResourceScope(
    resource,
    { ...native.tool, inputProperties: event.declared.input },
    args
  );
  const server = await eventServer(env, connection, native, resource, {
    timeoutMs: pollTimeoutMs,
    maxBytes: maxAnswerBytes,
  });
  let answer: unknown;
  try {
    answer = await server.send(eventsPollMethod, {
      name: event.name,
      arguments: args,
      cursor: request.cursor,
    });
  } catch (error) {
    throw pollFailure(error);
  }
  return checkedAnswer(event, request, answer);
};
