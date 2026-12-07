import {
  droppedEventsMetaKey,
  eventErrorCodes,
  eventPollResultSchema,
  eventsPollMethod,
  maxRetryAfterSeconds,
  syncDetailsMethod,
  syncDetailsResultSchemaOf,
  syncPageLimits,
  syncModeMetaKey,
  syncPollResultSchemaOf,
} from "@grasp-os/runtime/connector";
import type {
  ActionManifest,
  EventManifest,
  EventPollResult,
  SyncDetailsResult,
  SyncMode,
  SyncPollResult,
} from "@grasp-os/runtime/connector";
import { isRecord } from "@grasp-os/shared/json";

import { nativeConnector, nativeConnectors } from "./bundled-connectors.ts";
import type { NativeConnector } from "./bundled-connectors.ts";
import type { Connection } from "./connections.ts";
import { detailsServer, eventServer } from "./connectors.ts";
import { declaredTypeSeparator, typesDeclaredBy } from "./declared-types.ts";
import { SourceError } from "./event-kinds.ts";
import type {
  PollAnswer,
  PollRequest,
  ReadEvent,
  RequestBudget,
} from "./event-kinds.ts";
import { McpError } from "./mcp.ts";

// Events a release's connector declares (MCP's Events extension,
// SEP-3415; runtime/connector's event.ts), listened for as connect's own
// types are (events.ts), each poll run in a fresh isolate of the
// connector, as a call of the event's read action is. The type of one is
// `<connector>/<event>`: a connector's name has no `/`, nor has an event's.
// Only the release's connectors declare events, so their manifests are
// read from the release itself, not through `connectorFor`.
//
// The ways it can go wrong, which the tests start from:
//
// - Hearing more than the permission covers: the event's read action is
//   the manifest's, never the isolate's word, and the release's manifests
//   are checked when they are built (`connectorManifestSchema`: a
//   read-only action of the connector's own, none Grasp never runs). Core
//   sends a listener only where the permission allows an action, and
//   says which (`EventListener.action`): connect listens only where that
//   is the event's (events.ts `mayListen`), on a native connection to the
//   very connector that declares it, for its provider, with a resource
//   exactly where the action has one. Each event outboxed names the
//   manifest's action, which core checks the permission against again as
//   it delivers it. A connector made from a URL, kept in connect's own
//   tables, declares nothing connect listens for: only the release's do.
// - A poll reaching past the action: the egress lets through only the
//   action's routes, with its resource's path segment bound to the
//   permission's resource, which is also the poll's one argument: an
//   event requires no other (`connectorManifestSchema`). The connection's
//   credential goes only where a call of the action's would
//   (`credentialHosts`).
// - A hostile or broken answer: it is read as the shared shape strictly
//   (`eventPollResultSchema`: at most 100 events of 16 KiB, IDs of at most
//   512 characters, a cursor of at most 4 KiB, no `reason`), read up to
//   `maxAnswerBytes`, or refused whole, as a failed poll. Every event must
//   be of the event polled; a poll from no cursor answers no events, no
//   more and no gap (no backfill). Its data is checked against the event's
//   payload by the connector's own server, which every release connector
//   is built on (runtime/connector's event.ts), not again here. An event
//   ID answered twice in one page is passed on once; one longer than an
//   event is delivered under is hashed, as connect's own types' are
//   (events.ts `eventIdOf`).
// - One record that doesn't fit stopping its source for good: a refused
//   answer keeps its cursor, so the next poll would answer the same
//   record again. The connector's server leaves out an occurrence that
//   isn't what its event declares, alone, and counts it in the answer
//   (`droppedEventsMetaKey`, at most what the poll could answer); the
//   rest is kept, its cursor too, and the count goes into the poll's
//   audit event (events.ts `keepRead`). The count is the server's, which
//   builds the answer itself: the vendor can't set it, only send records
//   that don't fit, and connect bounds it either way (a whole number, at
//   most what a poll answers with the events kept, none from no cursor).
//   The owners of the source's triggers are told once its records begin
//   to be left out (events.ts `keepRead`), so a connector that matches
//   nothing, or someone outside who makes their own record unfit, is not
//   left out unseen.
// - A poll that never ends, or a connector that takes the sync: a poll has
//   `pollTimeoutMs`, its isolate's egress closing with it; a connector's
//   polls together take at most about that much of a sync before its
//   other sources wait for the next (events.ts `connectorShareMs`); and a
//   sync starts no poll once its own time is spent (events.ts
//   `syncTimeMs`).
// - Its refusals: the vendor's rate limit waits as asked, from a minute
//   to an hour, and counts as a failure, as connect's own types' 429s do;
//   its refusal of the connection's access is a failure, read daily only
//   after `failedLimit` in a row, as connect's own types' are; any other
//   failure backs off.

/** A connector's declared event, as connect listens for it. */
export interface DeclaredEvent {
  connector: NativeConnector;
  /** Its name, as its connector declares it. */
  name: string;
  declared: EventManifest;
  /** Its read action, as the manifest declares it. */
  action: ActionManifest;
}

/**
 * The event or sync `type` names, as `sync` says, if this release's
 * connector declares it. A lookup by name is `Object.hasOwn`, so
 * `constructor` names nothing.
 */
const declaredOf = (type: string, sync: boolean): DeclaredEvent | undefined => {
  const parts = type.split(declaredTypeSeparator);
  const [connectorName, name] = parts;
  if (parts.length !== 2 || connectorName === undefined || name === undefined) {
    return undefined;
  }
  const connector = nativeConnector(connectorName);
  const events = connector?.manifest.events ?? {};
  const declared = Object.hasOwn(events, name) ? events[name] : undefined;
  if (
    connector === undefined ||
    declared === undefined ||
    (declared.sync === true) !== sync
  ) {
    return undefined;
  }
  const { actions } = connector.manifest;
  const action = Object.hasOwn(actions, declared.action)
    ? actions[declared.action]
    : undefined;
  return action === undefined
    ? undefined
    : { connector, name, declared, action };
};

/**
 * The declared event `type` names, if this release's connector declares
 * it: none of its syncs (`declaredSyncOf`).
 */
export const declaredEventOf = (type: string): DeclaredEvent | undefined =>
  declaredOf(type, false);

/**
 * The declared sync `type` names, if this release's connector declares
 * it: polled where a listener names it (declared-syncs.ts), but offered as
 * no trigger's event (`declaredTypesOf`) until a sync's page can reach a
 * run (GRA-2311's step 6).
 */
export const declaredSyncOf = (type: string): DeclaredEvent | undefined =>
  declaredOf(type, true);

/** The type of every sync the release's connectors declare. */
export const declaredSyncTypes = (): string[] =>
  nativeConnectors().flatMap(({ manifest }) =>
    Object.entries(manifest.events ?? {}).flatMap(([name, { sync }]) =>
      sync === true ? [`${manifest.name}${declaredTypeSeparator}${name}`] : []
    )
  );

/**
 * Whether `connection` reports the declared `event`: a native connection
 * to the connector that declares it, for its provider. Which listeners
 * connect listens for there is events.ts's to say.
 */
export const reportsDeclared = (
  { connector }: DeclaredEvent,
  connection: Connection
): boolean =>
  connection.serverKind === "native" &&
  connection.server === connector.manifest.name &&
  connection.provider === connector.manifest.provider;

/**
 * The types of the events the release's connector `name` declares, if it
 * has one: none of its syncs (`declaredEventOf`).
 */
export const declaredTypesOf = (name: string): string[] => {
  const connector = nativeConnector(name);
  return connector === undefined ? [] : typesDeclaredBy(connector.manifest);
};

/**
 * How long a poll's call of its isolate may take, the isolate's requests
 * and all, its egress closing with it. Reading, and maybe refreshing, the
 * connection's credential comes before, outside it. A poll begun just
 * before a sync's time ends (events.ts `syncTimeMs`) overruns that by
 * both.
 */
export const pollTimeoutMs = 10_000;

/**
 * Most bytes of a poll's answer connect reads: a valid one is at most 100
 * events of 16 KiB of data each and a 4 KiB cursor, under 2 MiB as JSON
 * however its text is escaped. A sync's page is at most 100 records of 16
 * KiB as JSON (1,600 KiB), 100 IDs deleted or left out of at most 512
 * characters (at most 3,075 bytes each, escaped), and its cursor: some
 * 1.98 MB at most, under it too.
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

/** The vendor's rate limit's wait, in seconds: at least a minute, at most an hour. */
export const rateLimitWait = (data: unknown): number => {
  const asked =
    isRecord(data) && typeof data.retryAfterSeconds === "number"
      ? data.retryAfterSeconds
      : 0;
  return Math.min(Math.max(Math.ceil(asked), 60), maxRetryAfterSeconds);
};

/**
 * What a poll its isolate refused or failed fails with: the vendor's rate
 * limit (SEP-3415's ResourceExhausted) as a throttled read, which waits as
 * long as it asks, held to a minute to an hour, and counts, as a 429 of
 * connect's own types does; its refusal of the connection's access
 * (Forbidden) as a refused read, which counts; a sync's checkpoint it
 * can't go on from (`restart`) as one the source has lost, which lists
 * again from the start (declared-syncs.ts); a host that is unavailable
 * and says for how long (`unavailable`, which a rate limit from a host the
 * connection's credential doesn't go to is too) as a failure that waits as
 * asked, held as a rate limit is; and anything else, an error the isolate
 * made up or no answer at all, as a failure that backs off. Nothing here
 * pauses a connection, but connect's egress pauses it for every caller
 * when the host the credential goes to answers a 403 or 503 with a wait
 * (pause.ts), whatever the isolate then says: the source waits that out
 * as a pause (events.ts `waitedOutPause`) or as the failure says. Nothing
 * the isolate says is logged but its code.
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
  const named = isRecord(data) ? data.code : undefined;
  if (named === "restart") {
    return new SourceError("The sync can't read on from its checkpoint", {
      resync: true,
    });
  }
  if (
    named === "unavailable" &&
    isRecord(data) &&
    typeof data.retryAfterSeconds === "number"
  ) {
    return new SourceError("The vendor is unavailable for a while", {
      retryAfterMs: rateLimitWait(data) * 1000,
      status: 503,
    });
  }
  // A service not switched on for Grasp: the connector's `service_off`;
  // one the company's own settings switched off: its `org_blocked`.
  return new SourceError(`The poll failed (${code})`, {
    serviceOff: named === "service_off",
    orgBlocked: named === "org_blocked",
  });
};

/** An answer refused whole: the poll failed, and its cursor isn't kept. */
const notDeclared = (why: string): SourceError =>
  new SourceError(`The connector's poll answer ${why}`);

/** The shared shape of `answer`, if it has it; reading it may throw on one nested deep. */
const resultOf = (answer: unknown): EventPollResult | undefined => {
  try {
    return eventPollResultSchema.safeParse(answer).data;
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
const checkedAnswer = (
  event: DeclaredEvent,
  request: PollRequest,
  answer: unknown
): PollAnswer => {
  const result = resultOf(answer);
  if (result === undefined) {
    throw notDeclared("isn't one connect reads");
  }
  const { events: answered, cursor, hasMore, truncated, _meta: meta } = result;
  const dropped = meta[droppedEventsMetaKey];
  if (
    request.cursor === null &&
    (answered.length > 0 || dropped > 0 || hasMore || truncated)
  ) {
    throw notDeclared("from now says more than where now is");
  }
  const events = new Map<string, ReadEvent>();
  for (const { eventId, name, data } of answered) {
    if (name !== event.name) {
      throw notDeclared("has an event of another name");
    }
    if (!events.has(eventId)) {
      events.set(eventId, { id: eventId, payload: data });
    }
  }
  return truncated
    ? { events: [...events.values()], cursor, hasMore, truncated, dropped }
    : { events: [...events.values()], cursor, hasMore, dropped };
};

/**
 * What `declared`'s isolate answers to a poll of `request`'s source on
 * `connection`, from its cursor, held to the read action and the resource
 * the source is held to, counted against the sync's budget; a failure as
 * `pollFailure` says.
 */
const sendPoll = async (
  env: Env,
  declared: DeclaredEvent,
  request: { cursor: string | null; resource: string },
  connection: Connection,
  budget: RequestBudget,
  meta: Record<string, string> = {}
): Promise<unknown> => {
  for (let spent = 0; spent < requestsPerPoll; spent += 1) {
    budget.spend();
  }
  const field = declared.action.resource;
  const resource = field === null ? null : request.resource;
  const server = await eventServer(
    env,
    connection,
    declared.connector,
    declared,
    resource,
    maxAnswerBytes,
    pollTimeoutMs
  );
  try {
    return await server.send(eventsPollMethod, {
      name: declared.name,
      arguments: field === null ? {} : { [field]: request.resource },
      cursor: request.cursor,
      ...(Object.keys(meta).length === 0 ? {} : { _meta: meta }),
    });
  } catch (error) {
    throw pollFailure(error);
  }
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
): Promise<PollAnswer> =>
  checkedAnswer(
    event,
    request,
    await sendPoll(env, event, request, connection, budget)
  );

/** A sync's page, read in `mode` from `cursor`, of `resource` ("" for none). */
export interface SyncPollRequest {
  mode: SyncMode;
  cursor: string | null;
  resource: string;
}

/**
 * Reads one page of `sync` on `connection`, as `request` says, in a fresh
 * isolate of its connector, as an event's poll is; its answer checked as
 * outside input (`syncPollResultSchemaOf`: its shape, its IDs and sizes,
 * no deletions in a listing, more only from another checkpoint), or
 * refused whole as a failed poll.
 */
export const pollDeclaredSync = async (
  env: Env,
  sync: DeclaredEvent,
  request: SyncPollRequest,
  connection: Connection,
  budget: RequestBudget
): Promise<SyncPollResult> => {
  const answer = await sendPoll(env, sync, request, connection, budget, {
    [syncModeMetaKey]: request.mode,
  });
  let page: SyncPollResult | undefined;
  try {
    page = syncPollResultSchemaOf(request).safeParse(answer).data;
  } catch {
    // Reading it may throw on one nested deep.
    page = undefined;
  }
  if (page === undefined) {
    throw notDeclared("isn't a page of the sync connect reads");
  }
  return page;
};

/**
 * Reads the details of the records `ids` of a page of the sync of Brain
 * items `sync` (declared-syncs.ts `readSyncPage`), in a fresh isolate of
 * its connector held to its read action, its own routes and its details
 * routes, those bound to `ids` (`detailsServer`), counted against the
 * sync's budget as a poll is. A failure is the poll's (`pollFailure`: a
 * rate limit waits, the vendor's refusal of the connection fails it); an
 * answer that isn't every one of `ids`, each once, is refused whole as a
 * failed poll (`syncDetailsResultSchemaOf`), never taken in part.
 */
export const readSyncDetails = async (
  env: Env,
  sync: DeclaredEvent,
  request: { resource: string; ids: readonly string[] },
  connection: Connection,
  budget: RequestBudget
): Promise<SyncDetailsResult["details"]> => {
  if (request.ids.length === 0) {
    return [];
  }
  // One request each, within what one call of the isolate may send.
  if (request.ids.length > syncPageLimits.requests) {
    throw notDeclared(
      `lists more than the ${syncPageLimits.requests} records a page its details read may have`
    );
  }
  for (let spent = 0; spent < requestsPerPoll; spent += 1) {
    budget.spend();
  }
  const field = sync.action.resource;
  const server = await detailsServer(
    env,
    connection,
    sync.connector,
    sync,
    field === null ? null : request.resource,
    request.ids,
    maxAnswerBytes,
    pollTimeoutMs
  );
  let answer: unknown;
  try {
    answer = await server.send(syncDetailsMethod, {
      name: sync.name,
      arguments: field === null ? {} : { [field]: request.resource },
      ids: [...request.ids],
    });
  } catch (error) {
    throw pollFailure(error);
  }
  let details: SyncDetailsResult["details"] | undefined;
  try {
    details = syncDetailsResultSchemaOf(request.ids).safeParse(answer).data
      ?.details;
  } catch {
    // Reading it may throw on one nested deep.
    details = undefined;
  }
  if (details === undefined) {
    throw notDeclared("isn't the details of every record of the page");
  }
  return details;
};
