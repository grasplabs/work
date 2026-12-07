import { isRecord } from "@grasp-os/shared/json";

import { builtOnce } from "#connector-manifest";

import { jsonSchemaOf } from "../common/json-schema.ts";
import type { ValueSchema } from "../common/value-descriptor.ts";
import { schemaOf } from "../common/value-schema.ts";
import type { AnySchema } from "../common/value-schema.ts";
import type {
  InferInput,
  ObjectOutput,
  ObjectSchema,
  ValueShape,
} from "../common/value-types.ts";
import { v } from "../common/values.ts";
import { apiFor, routeOf } from "./api.ts";
import type { Api, ApiConnector, RouteText } from "./api.ts";
import {
  brainItem,
  fitBrainItem,
  fitContents,
  fitDetails,
} from "./brain-item.ts";
import type { BrainContent, BrainDetails } from "./brain-item.ts";
import { isClosed } from "./closed-schema.ts";
import { maxContentBytes } from "./content.ts";
import type { EventManifest, PlacesManifest, Route } from "./manifest.ts";
import {
  connectorIsolateRequests,
  droppedEventsMetaKey,
  droppedIdsMetaKey,
  eventActionMetaKey,
  eventErrorCodes,
  isEventTimestamp,
  isPlacesCursor,
  isSyncPlace,
  freeRouteIssue,
  itemIdPartNames,
  itemIdTemplatesIssue,
  maxEventCursorBytes,
  maxEventDataBytes,
  maxEventIdLength,
  maxPollEvents,
  maxRetryAfterSeconds,
  pathParameters,
  contentItemParameter,
  placeName,
  routesOverlap,
  syncEventMetaKey,
  syncModeMetaKey,
  syncModes,
  syncReadMillis,
  utf8Bytes,
} from "./protocol.ts";
import {
  contractSchemaOf,
  issuesText,
  outsideSync,
  ToolError,
} from "./server.ts";
import type {
  JsonObject,
  PollAnswer,
  RpcError,
  ServedEvent,
  ToolErrorDetails,
} from "./server.ts";
import { isDeliveringPath } from "./tool-rules.ts";

/**
 * What one page of a sync may take, and one read of its content, so it
 * fits what connect gives a connector's isolate and reads of its answer:
 *
 * - `requests`: every request a connector's isolate may send
 *   (`connectorIsolateRequests`, which connect's isolate is loaded with).
 *   Nothing else in a sync's isolate sends any.
 * - `contentBytes`: its items' content together, as JSON, the same bound a
 *   tool's file read has (`maxContentBytes`, half of the 16 MiB connect
 *   reads, for the rest of the page). A file larger than a tool reads
 *   (`maxReadBytes`) comes without content.
 * - `millis`: how long after it started a page stops taking more, half of
 *   the 30 s connect waits for a connector's answer (`callTimeoutMs`), the
 *   rest for loading the isolate and answering. A request still under way
 *   then is given up, so a page always answers in time with what it has.
 */
export const syncPageLimits = {
  requests: connectorIsolateRequests,
  contentBytes: maxContentBytes,
  millis: syncReadMillis,
} as const;

// An event a connector declares (MCP's Events extension, SEP-3415): what
// a workflow can start on, read by polling. Connect polls it as it calls
// a tool, in a fresh isolate of the connector whose only way out is the
// egress, holding the poll to the routes of the event's read action and
// adding the connection's credential only where that action's calls get
// it. A poll is stateless: everything it needs is in its cursor, which
// connect keeps between polls.
//
// A sync is declared and served the same way, marked as one: its poll
// reads a page of records from a checkpoint (the cursor) rather than what
// happened, and starts from the first record rather than from now.

/** One occurrence a poll answers, as its handler writes it. */
export interface EventOccurrence<Payload extends AnySchema> {
  /** The record it is of, in the vendor's own ID: a deal, a message. */
  id: string;
  /**
   * Which version of the record it is of, where the record changes and
   * each change is an occurrence of its own (an update time, a
   * revision): with it, a later change of the record is a new event,
   * never taken for the same one answered again. Without it, the record's
   * ID alone is the event's.
   */
  version?: string;
  /** When it happened: an RFC 3339 time, with its offset or `Z`. */
  timestamp: string;
  /** What happened, just enough to tell it and name the record. */
  data: InferInput<Payload>;
}

/** What a poll answers. */
export interface EventPoll<Payload extends AnySchema> {
  /** What happened since the cursor, oldest first; none from now. */
  events: EventOccurrence<Payload>[];
  /** Where the next poll goes on from: at most `maxEventCursorBytes`. */
  cursor: string;
  /** More happened already: connect polls again at once, from `cursor`. */
  hasMore: boolean;
  /**
   * It goes on from later than its cursor, skipping what happened in
   * between: the vendor no longer has it (SEP-3415).
   */
  truncated?: boolean;
}

/**
 * An event: what a workflow can start on, read by polling the vendor
 * through one of the connector's own read-only tools (`action`), whose
 * routes are the only requests a poll sends, and whose permission alone
 * hears the event. Its `args` filter what it hears, and must hold that
 * tool's `resource` if it has one; its `payload`, an object, is what
 * each occurrence says.
 */
export interface EventDeclaration<
  Payload extends AnySchema,
  Args extends ValueShape,
> {
  description: string;
  /** The connector's read-only tool whose permission carries the event. */
  action: string;
  /** Strict: a poll with any other argument is refused. */
  args?: Args;
  payload: Payload;
  /**
   * One poll: what happened since `cursor`. A null cursor asks for none
   * of it: the poll answers no events, and where to go on from now, past
   * everything there already is (no backfill).
   *
   * Mail and file events move onto connector polls in step 5 of Phase 3
   * (GRA-2310) with no change to this declaration: connect primes each
   * source with a null poll as soon as its listener exists, and the mail
   * connector keeps the time it last caught up to inside its cursor, so a
   * vendor's 410 for a history position too old restarts the listing
   * from that time and answers its events, rather than `truncated`.
   */
  poll: (
    request: { cursor: string | null; args: ObjectOutput<Args> },
    api: Api
  ) => Promise<EventPoll<Payload>>;
}

/** What an event knows of its connector, and of the tool that carries it. */
export interface EventConnector extends ApiConnector {
  /** The event's read action: its routes, and its resource argument. */
  read: { routes: readonly RouteText[]; resource: string | undefined };
}

/** An event or a sync, as `event` or `sync` declares it and `defineConnector` takes it. */
export interface ConnectorEvent {
  readonly kind: "event" | "sync";
  /** The tool whose permission carries it (`EventDeclaration.action`). */
  readonly action: string;
  /** It as the runtime's server serves it, named `name`. */
  readonly serve: (name: string, connector: EventConnector) => ServedEvent;
}

/** JSON-RPC's own codes for a request that can't be taken, or failed. */
const invalidParams = -32_602;
const internalError = -32_603;

/**
 * The event ID an occurrence goes by: its record's ID, then its version
 * if it names one. Each part is percent-encoded, so `@` is never inside
 * one and two occurrences share an ID only when they share both.
 */
const eventIdOf = (id: string, version: string | undefined): string =>
  version === undefined
    ? encodeURIComponent(id)
    : `${encodeURIComponent(id)}@${encodeURIComponent(version)}`;

/**
 * Whether `value` is non-empty text, well-formed: a lone surrogate is no
 * text, and couldn't be percent-encoded into an event ID or kept as JSON
 * that reads back the same.
 */
const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.isWellFormed();

/** Whether `value` is a cursor an event takes or answers. */
const isCursor = (value: unknown): value is string =>
  isNonEmptyString(value) && utf8Bytes(value) <= maxEventCursorBytes;

/** A refused poll, as JSON-RPC errors say it. */
const refused = (code: number, message: string, data?: JsonObject) => ({
  error: { code, message, ...(data === undefined ? {} : { data }) },
});

/**
 * A `ToolError`'s details as a poll's error passes them on: its wait, if
 * it names one, a whole number of seconds from none to the most any
 * provider's wait is taken for (`maxRetryAfterSeconds`). The connector's
 * code makes these, so a wait it can't mean is dropped.
 */
const detailsOf = ({ code, retryAfterSeconds }: ToolErrorDetails) =>
  retryAfterSeconds === undefined || !Number.isFinite(retryAfterSeconds)
    ? { code }
    : {
        code,
        retryAfterSeconds: Math.min(
          Math.max(Math.ceil(retryAfterSeconds), 0),
          maxRetryAfterSeconds
        ),
      };

/**
 * What a failed poll answers: the vendor's rate limit as SEP-3415's
 * ResourceExhausted, with how long it asks to wait; its refusal of the
 * connection's access as Forbidden; anything else as an internal error,
 * with the connector's message and code where it threw a `ToolError`. A
 * service not switched on for Grasp (`service_off`), or one the company's
 * own settings at the vendor switched off (`org_blocked`), is anything
 * else: no connection fixes it, so it fails the poll, which is tried
 * again, never refuses the connection's access. Its code `restart` only
 * where its caller `restarts`, starting a new listing: elsewhere it failed
 * (`outsideSync`).
 */
const pollFailure = (
  error: unknown,
  restarts: boolean
): { error: RpcError } => {
  if (!(error instanceof ToolError)) {
    return refused(internalError, "The poll failed");
  }
  const given = restarts ? error.details : outsideSync(error.details);
  const details = given === undefined ? undefined : detailsOf(given);
  if (details?.code === "throttled") {
    return refused(eventErrorCodes.resourceExhausted, error.message, {
      limit: "vendor_rate",
      ...details,
    });
  }
  return refused(
    details?.code === "access_denied"
      ? eventErrorCodes.forbidden
      : internalError,
    error.message,
    details
  );
};

/** The answer of a poll that answered what its event or sync doesn't declare. */
const notDeclared = (kind: "event" | "sync") =>
  refused(
    internalError,
    `The connector's poll answer isn't what its ${kind} declares`
  );

/**
 * An occurrence as `events/poll` answers it, from what a handler
 * answered, checked as if it came from anyone: an ID, a version if any,
 * an RFC 3339 time, and data its payload takes, at most
 * `maxEventDataBytes` of it as the JSON it is answered as. Undefined for
 * anything else.
 */
const occurrenceOf = (
  name: string,
  payload: AnySchema,
  each: unknown
): JsonObject | undefined => {
  if (!isRecord(each)) {
    return undefined;
  }
  const { id, version, timestamp, data } = each;
  if (
    !isNonEmptyString(id) ||
    !(version === undefined || isNonEmptyString(version)) ||
    typeof timestamp !== "string" ||
    !isEventTimestamp(timestamp)
  ) {
    return undefined;
  }
  const checked = payload["~standard"].validate(data);
  // A payload's checks are synchronous: one that isn't fails here.
  if (
    checked instanceof Promise ||
    checked.issues !== undefined ||
    !isRecord(checked.value) ||
    utf8Bytes(JSON.stringify(checked.value)) > maxEventDataBytes
  ) {
    return undefined;
  }
  const eventId = eventIdOf(id, version);
  return eventId.length > maxEventIdLength
    ? undefined
    : { eventId, name, timestamp, data: checked.value };
};

/**
 * A poll's answer as `events/poll` answers it, from what its handler
 * answered, checked as if it came from anyone: at most `maxPollEvents`
 * occurrences; a cursor, at most `maxEventCursorBytes`; and from now
 * (`fromNow`), no events and nothing more. Undefined for anything else.
 *
 * An occurrence that isn't what its event declares (`occurrenceOf`) is
 * left out alone, and counted in the answer's `_meta`
 * (`droppedEventsMetaKey`): the vendor's records are outside input, and
 * one that doesn't fit, failing the whole answer, would hold its cursor
 * there for good, every poll answering it again. The answer is built
 * here, field by field, so nothing of the handler's own reaches it but
 * what is checked. The count is this server's: the vendor can't set it,
 * only send records that don't fit, and connect bounds it either way.
 */
const answerOf = (
  name: string,
  payload: AnySchema,
  answer: unknown,
  fromNow: boolean
): JsonObject | undefined => {
  if (!isRecord(answer)) {
    return undefined;
  }
  const { events, cursor, hasMore, truncated = false } = answer;
  if (
    !Array.isArray(events) ||
    events.length > maxPollEvents ||
    !isCursor(cursor) ||
    typeof hasMore !== "boolean" ||
    typeof truncated !== "boolean" ||
    (fromNow && (events.length > 0 || hasMore || truncated))
  ) {
    return undefined;
  }
  // Every index, a hole too: `map` would skip one, and leave it a hole.
  // Reading one runs the connector's own schemas and whatever its values
  // are: one that throws there is left out alone.
  const occurrences = Array.from(events, (each: unknown) => {
    let occurrence: JsonObject | undefined;
    try {
      occurrence = occurrenceOf(name, payload, each);
    } catch {
      occurrence = undefined;
    }
    return occurrence;
  });
  const kept = occurrences.filter((each) => each !== undefined);
  return {
    resultType: "complete",
    events: kept,
    cursor,
    hasMore,
    truncated,
    // Counted from what was read, never from `events.length` again: a
    // list whose length changes as it is read can't make the two differ.
    _meta: { [droppedEventsMetaKey]: occurrences.length - kept.length },
  };
};

/**
 * How a sync's records are read: its `record`, the schema of its `id`
 * (`ids`), and how each is fitted before it is checked (`fit`).
 */
interface RecordReader {
  record: AnySchema;
  ids: AnySchema;
  fit: (each: unknown) => unknown;
}

/** A record a sync's read answered, checked: its ID and its value. */
interface CheckedRecord {
  id: string;
  value: JsonObject;
}

/**
 * A record as `events/poll` answers it for a sync, from what its read
 * answered, checked as if it came from anyone: a value its `record`
 * takes, with an `id` of at most `maxEventIdLength` characters, at most
 * `maxEventDataBytes` of it as the JSON it is answered as. Undefined for
 * anything else.
 */
const recordOf = (
  record: AnySchema,
  each: unknown
): CheckedRecord | undefined => {
  const checked = record["~standard"].validate(each);
  // A record's checks are synchronous: one that isn't fails here.
  if (
    checked instanceof Promise ||
    checked.issues !== undefined ||
    !isRecord(checked.value)
  ) {
    return undefined;
  }
  const { id } = checked.value;
  return isNonEmptyString(id) &&
    id.length <= maxEventIdLength &&
    utf8Bytes(JSON.stringify(checked.value)) <= maxEventDataBytes
    ? { id, value: checked.value }
    : undefined;
};

/** Whether `value` is a record's ID, as a page names one. */
const isRecordId = (value: unknown): value is string =>
  isNonEmptyString(value) && value.length <= maxEventIdLength;

/**
 * `value` as a record's ID, read with the record's own `id` schema
 * (`ids`), so an ID is named as a kept record carries it (trimmed, where
 * the schema trims it). Undefined for one that isn't a record's ID.
 */
const idIn = (ids: AnySchema, value: unknown): string | undefined => {
  const checked = ids["~standard"].validate(value);
  return checked instanceof Promise ||
    checked.issues !== undefined ||
    !isRecordId(checked.value)
    ? undefined
    : checked.value;
};

/**
 * What a sync's read answered as one record, as far as its server can
 * read it: the record, checked (`recordOf`), if it fits; otherwise its
 * `id` (`idIn`), so the page can say it left it out. Neither, for one
 * that throws as it is read.
 */
const readRecord = (
  record: AnySchema,
  ids: AnySchema,
  each: unknown
): { id?: string; value?: JsonObject } => {
  try {
    const checked = recordOf(record, each);
    if (checked !== undefined) {
      return checked;
    }
  } catch {
    // Its ID may still be read, below.
  }
  try {
    const id = isRecord(each) ? idIn(ids, each.id) : undefined;
    return id === undefined ? {} : { id };
  } catch {
    return {};
  }
};

/**
 * A sync's page as `events/poll` answers it, from what its read answered,
 * checked as if it came from anyone: at most `maxPollEvents` records and
 * as many deleted IDs, none in a listing; a checkpoint, at most
 * `maxEventCursorBytes`; and, where it says `hasMore`, a checkpoint other
 * than the one it was read from, or it could never get anywhere.
 * Undefined for anything else.
 *
 * A page says one thing of each record. Of records with one ID, the last
 * is the one it says; a record that doesn't fit is left out alone, as an
 * event's occurrence is (`answerOf`). A record the page both answers and
 * says is deleted is left out of both: which one is so can't be told. A
 * deleted ID that isn't one is left out alone too. The answer's `_meta`
 * counts every record left out (`droppedEventsMetaKey`), and names those
 * whose ID could be read (`droppedIdsMetaKey`), which their reader keeps
 * as it has them. Each record is fitted first (`fit`: a Brain item's,
 * `fitBrainItem`), so a part of it that doesn't fit never leaves out the
 * whole of it.
 */
const pageOf = (
  { record, ids, fit }: RecordReader,
  answer: unknown,
  mode: SyncMode,
  from: string | null
): JsonObject | undefined => {
  if (!isRecord(answer)) {
    return undefined;
  }
  const { records, deleted = [], checkpoint, hasMore } = answer;
  if (
    !Array.isArray(records) ||
    records.length > maxPollEvents ||
    !Array.isArray(deleted) ||
    deleted.length > maxPollEvents ||
    (mode === "listing" && deleted.length > 0) ||
    !isCursor(checkpoint) ||
    typeof hasMore !== "boolean" ||
    (hasMore && checkpoint === from)
  ) {
    return undefined;
  }
  let unnamed = 0;
  // Each ID's last record, where it stands; undefined for one that
  // doesn't fit. Every index is read, a hole too, as `answerOf` reads an
  // event's.
  const last = new Map<string, JsonObject | undefined>();
  for (const { id, value } of Array.from(
    records,
    (each: unknown): { id?: string; value?: JsonObject } => {
      let fitted: unknown;
      try {
        fitted = fit(each);
      } catch {
        // One that throws as it is read is left out, unnamed.
        return {};
      }
      return readRecord(record, ids, fitted);
    }
  )) {
    if (id === undefined) {
      unnamed += 1;
    } else {
      last.delete(id);
      last.set(id, value);
    }
  }
  const gone = new Set<string>();
  for (const each of Array.from(deleted, (id: unknown) => idIn(ids, id))) {
    if (each === undefined) {
      unnamed += 1;
    } else {
      gone.add(each);
    }
  }
  const kept: JsonObject[] = [];
  const droppedIds: string[] = [];
  for (const [id, value] of last) {
    if (value === undefined || gone.has(id)) {
      droppedIds.push(id);
    } else {
      kept.push(value);
    }
  }
  return {
    resultType: "complete",
    records: kept,
    deleted: [...gone].filter((id) => !last.has(id)),
    cursor: checkpoint,
    hasMore,
    _meta: {
      [droppedEventsMetaKey]: droppedIds.length + unnamed,
      [droppedIdsMetaKey]: droppedIds,
    },
  };
};

/**
 * The options SEP-3415 lets a poll ask for that a connector doesn't
 * take: a cap on its events (it answers at most `maxPollEvents`, and says
 * `hasMore`) and a replay bound. Connect asks for neither.
 */
const unsupportedOptions = ["maxEvents", "maxAgeMs"] as const;

/** What tells an event and a sync apart, as `builtDeclared` builds one. */
interface DeclaredKind<Args extends ValueShape> {
  kind: "event" | "sync";
  /** What a poll answers each of: an event's payload, a sync's record. */
  answers: "payload" | "record";
  description: string;
  action: string;
  args: ObjectSchema<Args>;
  payload: AnySchema;
  /** What a null cursor asks for, as a refusal of another says. */
  fromNull: string;
  /**
   * The requests it may send besides its read action's: a sync's own
   * reads (`SyncDeclaration.routes`), none for an event.
   */
  routes: readonly Route[];
  /** How a sync's places are found, if it says (`listingOf`). */
  listing?: Listing;
  /** One poll, its arguments and cursor checked: its answer, checked too. */
  poll: (
    request: {
      params: JsonObject;
      args: ObjectOutput<Args>;
      cursor: string | null;
    },
    api: Api
  ) => Promise<PollAnswer>;
  /**
   * What its manifest says of a sync besides: that its records are Brain
   * items (`record`), and that it answers their content (`content`).
   */
  marks?: Pick<EventManifest, "record" | "content" | "details">;
  /** The requests a content read may send besides a poll's. */
  contentRoutes?: readonly Route[];
  /**
   * A sync of Brain items' read of its records' content, its arguments
   * checked, with a poll's API and its content routes: its answer,
   * checked too.
   */
  content?: (
    request: { params: JsonObject; args: ObjectOutput<Args> },
    api: Api
  ) => Promise<PollAnswer>;
  /** The requests a details read may send besides a poll's. */
  detailsRoutes?: readonly Route[];
  /** A sync of Brain items' read of a page's details, as `content`. */
  details?: (
    request: { params: JsonObject; args: ObjectOutput<Args> },
    api: Api
  ) => Promise<PollAnswer>;
}

/**
 * A declared event or sync as the runtime's server serves it, built
 * whole: its arguments, which hold its read action's resource if it has
 * one; its payload, a strict object; its manifest and description; and
 * a poll's frame, whose options, arguments and cursor are checked before
 * `declared.poll` reads with an API held to the read action's routes, and
 * a sync's own.
 */
const builtDeclared = <Args extends ValueShape>(
  connector: EventConnector,
  name: string,
  declared: DeclaredKind<Args>
): ServedEvent => {
  const { kind, answers, args, payload } = declared;
  if (payload.descriptor.kind !== "object" || payload.descriptor.nullable) {
    throw new Error(
      `${name}: ${kind === "event" ? "an event" : "a sync"}'s ${answers} is an object`
    );
  }
  const inputSchema: JsonObject = jsonSchemaOf(args.descriptor);
  const payloadSchema: JsonObject = jsonSchemaOf(payload.descriptor, {
    exact: true,
  });
  if (!isClosed(inputSchema)) {
    throw new Error(`${name}: its args must be strict objects throughout`);
  }
  // What an event says is held to its shape too: a free-form blob would
  // carry whatever the vendor sends, where SEP-3415 asks for little. A
  // sync's records are held alike: the Brain keeps what a record declares.
  if (!isClosed(payloadSchema)) {
    throw new Error(
      `${name}: its ${answers} must spell out its fields throughout, with no free-form value`
    );
  }
  const properties = isRecord(inputSchema.properties)
    ? inputSchema.properties
    : {};
  const { resource } = connector.read;
  const resourceProperty =
    resource !== undefined && Object.hasOwn(properties, resource)
      ? properties[resource]
      : undefined;
  const required = Array.isArray(inputSchema.required)
    ? inputSchema.required
    : [];
  if (
    resource !== undefined &&
    !(
      isRecord(resourceProperty) &&
      resourceProperty.type === "string" &&
      required.includes(resource)
    )
  ) {
    throw new Error(
      `${name}: its read action is held to its ${resource}, so the ${kind} takes it as a required string argument`
    );
  }
  const routes = [
    ...connector.read.routes.map((route) =>
      routeOf(route, connector.hosts, connector.base)
    ),
    ...declared.routes,
  ];
  const isSync = kind === "sync";
  const manifest: EventManifest = {
    description: declared.description,
    action: declared.action,
    input: Object.keys(properties),
    contract: {
      input: contractSchemaOf(inputSchema),
      payload: contractSchemaOf(payloadSchema),
    },
    ...(isSync ? { sync: true, routes: [...declared.routes] } : {}),
    ...declared.marks,
    ...(declared.listing === undefined
      ? {}
      : { places: declared.listing.manifest }),
  };
  /** The arguments `params` give, checked; or the refusal of them. */
  const argsOf = (
    params: JsonObject
  ): { args: ObjectOutput<Args> } | { error: RpcError } => {
    const parsed = args["~standard"].validate(params.arguments ?? {});
    return parsed.issues === undefined
      ? { args: parsed.value }
      : refused(
          invalidParams,
          `Invalid arguments: ${issuesText(parsed.issues)}`
        );
  };
  /** An API held to the read action's routes, a sync's own, and `more`. */
  const apiNow = (more: readonly Route[] = []): Api =>
    apiFor(connector, [...routes, ...more], kind === "sync" ? "sync" : "tool")
      .api;
  const poll = async (params: JsonObject): Promise<PollAnswer> => {
    const option = unsupportedOptions.find(
      (each) => params[each] !== undefined
    );
    if (option !== undefined) {
      return refused(
        eventErrorCodes.unsupported,
        `A poll here takes no ${option}`,
        { option }
      );
    }
    const { cursor = null } = params;
    const given = argsOf(params);
    if ("error" in given) {
      return given;
    }
    if (cursor !== null && !isCursor(cursor)) {
      return refused(
        invalidParams,
        `Not a cursor: a string of at most ${maxEventCursorBytes} bytes, or null ${declared.fromNull}`
      );
    }
    return await declared.poll({ params, args: given.args, cursor }, apiNow());
  };
  /** `read` with its arguments checked, and an API that adds `more`. */
  const withArgs =
    (
      read: NonNullable<DeclaredKind<Args>["content"]>,
      more: readonly Route[] = []
    ) =>
    async (params: JsonObject): Promise<PollAnswer> => {
      const given = argsOf(params);
      return "error" in given
        ? given
        : await read({ params, args: given.args }, apiNow(more));
    };
  const { content, details } = declared;
  return {
    ...(content === undefined
      ? {}
      : { content: withArgs(content, declared.contentRoutes) }),
    ...(details === undefined
      ? {}
      : { details: withArgs(details, declared.detailsRoutes) }),
    name,
    manifest,
    description: {
      name,
      description: declared.description,
      delivery: ["poll"],
      inputSchema,
      payloadSchema,
      _meta: {
        [eventActionMetaKey]: declared.action,
        ...(isSync ? { [syncEventMetaKey]: true } : {}),
      },
    },
    poll,
    places: async (params) =>
      declared.listing === undefined
        ? refused(eventErrorCodes.notFound, `${name} lists no places`)
        : await declared.listing.read(params),
  };
};

/**
 * Reads what a handler answered with `check`: anything that throws while
 * it is read, outside a single occurrence or record, is an answer not
 * declared.
 */
const checkedAnswer = (
  kind: "event" | "sync",
  check: () => JsonObject | undefined
): PollAnswer => {
  let result: JsonObject | undefined;
  try {
    result = check();
  } catch {
    result = undefined;
  }
  return result === undefined ? notDeclared(kind) : { result };
};

/** A declared event as the runtime's server serves it, built whole. */
const builtEvent = <Payload extends AnySchema, Args extends ValueShape>(
  connector: EventConnector,
  name: string,
  declaration: EventDeclaration<Payload, Args>
): ServedEvent =>
  builtDeclared(connector, name, {
    kind: "event",
    answers: "payload",
    description: declaration.description,
    action: declaration.action,
    // SAFETY: an event without `args` takes none: its `Args` is the
    // default, no properties, which the empty shape is.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    args: v.object(declaration.args ?? ({} as Args)),
    payload: declaration.payload,
    fromNull: "for now",
    routes: [],
    poll: async ({ args, cursor }, api) => {
      let answer: unknown;
      try {
        answer = await declaration.poll({ cursor, args }, api);
      } catch (error) {
        return pollFailure(error, false);
      }
      return checkedAnswer("event", () =>
        answerOf(name, declaration.payload, answer, cursor === null)
      );
    },
  });

/**
 * Builds `declaration` when first read in a connector's isolate, as a
 * tool is: a poll builds only the event or sync it polls (define.ts,
 * `serveDeclared`).
 */
const servedOnce =
  (build: (name: string, connector: EventConnector) => ServedEvent) =>
  (name: string, connector: EventConnector): ServedEvent => {
    const built = builtOnce(() => build(name, connector));
    return {
      name,
      get manifest() {
        return built().manifest;
      },
      get description() {
        return built().description;
      },
      poll: async (params) => await built().poll(params),
      get content() {
        return built().content;
      },
      get details() {
        return built().details;
      },
      places: async (params) => await built().places(params),
    };
  };

/**
 * An event (`EventDeclaration`). `defineConnector` throws for one whose
 * action isn't one of its own read-only tools, whose args aren't strict
 * or don't require that tool's resource, or whose payload isn't a strict
 * object.
 */
export const event = <
  const Payload extends AnySchema,
  const Args extends ValueShape = Record<never, never>,
>(
  declaration: EventDeclaration<Payload, Args>
): ConnectorEvent => ({
  kind: "event",
  action: declaration.action,
  serve: servedOnce((name, connector) =>
    builtEvent(connector, name, declaration)
  ),
});

/** How a sync's read reads: every record, or what changed (`SyncMode`). */
export type SyncMode = (typeof syncModes)[number];

/** What a sync's place is declared with: a string, required. */
type PlaceSchema = ValueSchema<string, string>;

/** The arguments a sync's read gets: its place, if it declares one. */
export type SyncArgs<Place extends PlaceSchema | undefined> =
  Place extends PlaceSchema ? { place: string } : Record<never, never>;

/** What a sync's read answers: one page. */
export interface SyncPage<Item extends AnySchema> {
  /**
   * The records read, each one its `record` takes, at most 16 KiB of
   * JSON: at most `maxPollEvents`. Of records with one ID, the last is
   * the one the page says. A record that doesn't fit is left out alone,
   * and its ID named as left out: its reader keeps the record as it has
   * it.
   */
  records: InferInput<Item>[];
  /**
   * The IDs of records gone since the checkpoint: in `changes` only, at
   * most `maxPollEvents`. A listing says what there is, so it names none.
   * An ID also among `records` is left out of both, as left out, and
   * its reader then lists again: fold a feed that may name an ID twice
   * by ID, its last entry winning, before splitting it into these.
   */
  deleted?: string[];
  /** Where the next read goes on from: at most `maxEventCursorBytes`. */
  checkpoint: string;
  /** More is there already: the next read goes on from `checkpoint`. */
  hasMore: boolean;
}

/** One read of the places a sync lists of the connection's own account. */
export interface ListedPlaces {
  /**
   * Places to read, each a source of its own: one path segment each, of
   * at most 256 characters, with none of `/ \ ? # % ; :` or a control
   * character, not `.`, `..` or `own`, and one the sync's `place` takes as
   * it is.
   */
  places: string[];
  /** Where the listing goes on from (`isPlacesCursor`); null once it is whole. */
  cursor: string | null;
}

/** A place of a shared connection an admin may pick: a shared drive, a library. */
export interface PlaceChoice {
  /** The place, as `ListedPlaces.places` holds one. */
  place: string;
  /** Its own name, as the vendor has it: only ever shown, on one line. */
  title: string;
  /** The name of what it is in (a library's site); null for nothing. */
  within: string | null;
}

/** One read of the places an admin may pick. */
export interface PlaceChoices {
  choices: PlaceChoice[];
  /** Where the listing goes on from (`isPlacesCursor`); null once it is whole. */
  cursor: string | null;
}

/** How a sync's places are found: by reads of their own. */
export interface PlaceListing<Answer> {
  /**
   * The only requests a listing sends, `"GET /path"` on the connector's
   * hosts: GETs and HEADs, never one that delivers to people. A path
   * parameter takes any one segment, as nothing binds it, so no route may
   * match a request the action's routes or the sync's own could
   * (`routesOverlap`). That keeps a listing off what the sync reads
   * with, not off everything inside a place: declare only what it needs.
   */
  routes: readonly (`GET ${string}` | `HEAD ${string}`)[];
  /**
   * One read, from `cursor` on (null: from the start), within its room:
   * it starts no request after `deadline` (ms since the epoch) and sends
   * at most `requests`, connect's limit for one call, past which a
   * request fails. A list longer than one read's room answers what it
   * has and a cursor to go on from, never the one it read from. A cursor
   * the vendor no longer knows throws a `ToolError` with code `restart`:
   * the listing starts again from null.
   */
  list: (
    request: { cursor: string | null; deadline: number; requests: number },
    api: Api
  ) => Promise<Answer>;
}

/**
 * A sync: the records of one kind kept in step with the vendor's, read
 * a page at a time from a checkpoint through one of the connector's own
 * read-only tools (`action`), whose permission alone carries the sync.
 * A read sends only that tool's routes and the sync's own reads
 * (`routes`). Served as an event is (`events/list`, `events/poll`),
 * marked as a sync.
 */
export interface SyncDeclaration<
  Item extends AnySchema,
  Place extends PlaceSchema | undefined,
> {
  description: string;
  /** The connector's read-only tool whose permission carries the sync. */
  action: string;
  /**
   * Which of the action's resources it reads (a board, a mailbox): a
   * string, declared exactly when the action has a `resource`.
   */
  place?: Place;
  /**
   * The places of the connection's own account it reads, as it lists
   * them itself (a mailbox's folders), each a source of its own. Only
   * with a `place`; not with `choices`.
   */
  places?: PlaceListing<ListedPlaces>;
  /**
   * The places of a shared connection an admin may pick from (shared
   * drives, document libraries), each with its name; each place picked is
   * a source of its own. Only with a `place`; not with `places`.
   */
  choices?: PlaceListing<PlaceChoices>;
  /**
   * Reads of its own besides its action's routes, GETs and HEADs, such as
   * the vendor's change feed the tool doesn't read: `"GET /path"`, on the
   * connector's hosts. With a place, each names the action's resource as
   * its only path parameter (`{board}`), which connect's egress holds to
   * the place, as it holds the action's. Without one, they name none, and
   * nothing ties them to what the action reads: they are any reads on the
   * connector's hosts, which its manifest shows whoever reviews or
   * approves the connector.
   */
  routes?: readonly (`GET ${string}` | `HEAD ${string}`)[];
  /**
   * What each record is: a strict object with a required string `id`,
   * the vendor's own.
   */
  record: Item;
  /**
   * One page. The caller says which `mode`: a `listing` of every record,
   * from a null checkpoint to one that says no `hasMore`, whose last
   * checkpoint is where `changes` go on from, taken from when the listing
   * began; or the `changes` since a checkpoint, which never starts from
   * null. A checkpoint the vendor can never read again (an expired change
   * token), or one the read can't parse or doesn't recognise, throws a
   * `ToolError` with code `restart`: the caller starts a new listing from
   * null. One of the other mode is a plain failure: the caller asked
   * wrong. `restart` thrown by the first page of a listing, read from
   * null, fails as any other failure does, as there is nowhere further
   * back to start from.
   */
  read: (
    request: {
      checkpoint: string | null;
      mode: SyncMode;
      args: SyncArgs<Place>;
    },
    api: Api
  ) => Promise<SyncPage<Item>>;
  /**
   * For a sync of Brain items (`record: brainItem`) alone: how the Brain
   * reads the content of records it listed, by their IDs
   * (`ContentDeclaration`).
   */
  content?: ContentDeclaration<Place>;
  /**
   * For a sync of Brain items alone: what connect reads of each record of
   * a page before it keeps the page, such as who may read it now or its
   * attachments (`DetailsDeclaration`).
   */
  details?: DetailsDeclaration<Place>;
}

/**
 * What a sync of Brain items reads of each record of a page before connect
 * keeps the page: who may read it, where the listing can't say (a file's
 * permissions), and the items part of it (a message's attachments). Its
 * answer is part of each record, so a change of readers is a new version
 * of it though the vendor's version stays. A sync that declares it lists
 * at most `syncPageLimits.requests` records a page, one request each.
 */
export interface DetailsDeclaration<Place extends PlaceSchema | undefined> {
  /**
   * Its reads, GETs and HEADs, held as content routes are (connect's
   * egress binds `{item}` and an ID's parts to the page's record IDs, and
   * the place's parameter to the place), with no free parameter:
   * `"GET /files/{item}/permissions"`.
   */
  routes: readonly (`GET ${string}` | `HEAD ${string}`)[];
  /**
   * The details of each of `ids`, the page's record IDs: answer every one.
   * `readers` replaces the record's (null where the list can't be read
   * whole); `children` are items part of it, each `partOf` it with an ID
   * under its own (`${id}/…`); `refused: true` where the vendor refused the
   * record (a 403 or 404), which gives it readers unknown (`null`). Throw
   * where a read failed otherwise (a 429, a 5xx, the deadline): the page
   * fails and is read again, never kept with readers guessed.
   */
  read: (
    request: {
      ids: readonly string[];
      args: SyncArgs<Place>;
      deadline: number;
    },
    api: Api
  ) => Promise<readonly BrainDetails[]>;
}

/**
 * How a sync of Brain items reads its records' content. Connect asks only
 * for records the source's index holds (those the sync listed and core
 * took), at most `syncPageLimits.requests` at a time.
 */
export interface ContentDeclaration<Place extends PlaceSchema | undefined> {
  /**
   * Reads of its own besides its action's routes and the sync's own, GETs
   * and HEADs, such as a message's body or a file's download:
   * `"GET /files/{item}/content"`. Each may name the item as `{item}`,
   * which connect's egress holds to the IDs asked for, the parts of an ID
   * `itemId` names, and the place's parameter, which it holds to the
   * place; a route of a sync with a place names at least one of them. No
   * other parameter.
   */
  routes?: readonly (`GET ${string}` | `HEAD ${string}`)[];
  /**
   * The shapes its item IDs come in, each splitting an ID into parts a
   * route may name: `["{message}", "{message}/{attachment}"]`. Parts are
   * joined by `/` or `:`, which no part holds, and no two shapes split the
   * same ID. Connect's egress binds a request's `{item}` and parts
   * together, to one ID asked for: never one ID's message with another's
   * attachment. An ID no shape splits is read by `{item}` alone.
   */
  itemId?: readonly string[];
  /**
   * A path parameter a route may name as its last segment, under `{item}`
   * or parts of an ID alone, which takes any value: a child of the item
   * read whose ID the read looks up from the vendor, as Gmail's attachment
   * ID, which changes on every read, is looked up through its message:
   * `"GET /users/me/messages/{message}/attachments/{attachment}"` with
   * `free: "attachment"`. It reaches any child of an item asked for, never
   * anything else.
   */
  free?: string;
  /**
   * For one of `routes`, the hosts its answer may redirect to
   * (`*.<host>`), which connect's egress follows once, without the token:
   * a download whose vendor answers with a link to its storage.
   */
  redirects?: Readonly<Record<string, readonly string[]>>;
  /**
   * The content of `ids`: answer each with its text or file, or null
   * where none is readable. The server keeps only the IDs asked for, each
   * once, and their content together within `syncPageLimits.contentBytes`:
   * the first alone past it is answered with none, the rest past it left
   * out, for the Brain to ask again. Stop taking more at `deadline` (ms
   * since the epoch).
   */
  read: (
    request: {
      ids: readonly string[];
      args: SyncArgs<Place>;
      deadline: number;
    },
    api: Api
  ) => Promise<readonly BrainContent[]>;
}

/**
 * The IDs a content read asks for (`syncContentMethod`'s `ids`), each read
 * with the record's `id` schema (`ids`): from one to
 * `syncPageLimits.requests`, each once. Undefined for anything else.
 */
const askedIds = (ids: AnySchema, given: unknown): string[] | undefined => {
  if (
    !Array.isArray(given) ||
    given.length === 0 ||
    given.length > syncPageLimits.requests
  ) {
    return undefined;
  }
  const asked = Array.from(given, (each: unknown) => idIn(ids, each));
  const named = asked.filter((each) => each !== undefined);
  return named.length === asked.length && new Set(named).size === named.length
    ? named
    : undefined;
};

/**
 * `value` as a place of a sync whose place is `place`: a place connect
 * takes (`isSyncPlace`) that `place` takes as it is. Undefined for one
 * that isn't, or that `place` would change, as a trim would.
 */
const placeIn = (place: PlaceSchema, value: unknown): string | undefined => {
  if (!isSyncPlace(value)) {
    return undefined;
  }
  const checked = place["~standard"].validate(value);
  return checked instanceof Promise ||
    checked.issues !== undefined ||
    checked.value !== value
    ? undefined
    : value;
};

/**
 * Whether `cursor` is where a listing read from `from` goes on: null once
 * it is whole, or a cursor other than the one it read from, as one that
 * leads back there would never end.
 */
const isNextCursor = (
  cursor: unknown,
  from: string | null
): cursor is string | null =>
  cursor === null || (isPlacesCursor(cursor) && cursor !== from);

/** Every item of `each` read with `read`, or undefined if one isn't. */
const allOf = <Item>(
  each: readonly unknown[],
  read: (item: unknown) => Item | undefined
): Item[] | undefined => {
  // Every index, a hole too, as a page's records are read.
  const items = Array.from(each, (item: unknown) => read(item));
  return items.every((item): item is Item => item !== undefined)
    ? items
    : undefined;
};

/**
 * One read of a sync's own places as the places method answers it, from
 * what its listing answered, checked as if it came from anyone: each a
 * place (`placeIn`), and where it goes on (`isNextCursor`). A list with
 * one place that isn't one is refused whole, never passed on in part.
 * Undefined for anything else.
 */
const listedOf = (
  place: PlaceSchema,
  answer: unknown,
  from: string | null
): JsonObject | undefined => {
  if (!isRecord(answer) || !Array.isArray(answer.places)) {
    return undefined;
  }
  const { cursor } = answer;
  const places = allOf(answer.places, (each) => placeIn(place, each));
  return places === undefined || !isNextCursor(cursor, from)
    ? undefined
    : { places, cursor };
};

/**
 * One read of the places an admin may pick as the places method answers
 * it, from what its listing answered, checked as `listedOf` checks places:
 * each a place, its name and what it is in shown as data on one line
 * (`placeName`). Undefined for anything else.
 */
const choicesOf = (
  place: PlaceSchema,
  answer: unknown,
  from: string | null
): JsonObject | undefined => {
  if (!isRecord(answer) || !Array.isArray(answer.choices)) {
    return undefined;
  }
  const { cursor } = answer;
  const choices = allOf(answer.choices, (each): JsonObject | undefined => {
    if (!isRecord(each)) {
      return undefined;
    }
    const { title, within } = each;
    const placed = placeIn(place, each.place);
    return placed === undefined ||
      typeof title !== "string" ||
      !(within === null || typeof within === "string")
      ? undefined
      : {
          place: placed,
          title: placeName(title),
          within: within === null ? null : placeName(within),
        };
  });
  return choices === undefined || !isNextCursor(cursor, from)
    ? undefined
    : { choices, cursor };
};

/** How a declared sync's places are found and read, as `builtDeclared` serves them. */
interface Listing {
  manifest: PlacesManifest;
  /** One read, with a places request's params, as connect sent them. */
  read: (params: JsonObject) => Promise<PollAnswer>;
}

/**
 * How `declaration`'s places are found, if it says (`places` or
 * `choices`): its listing's own routes, reads none of which can match a
 * request of `reads` (the sync's read action's routes and its own), and
 * one read of them, with an API held to those routes alone, its answer
 * checked (`listedOf`, `choicesOf`).
 */
const listingOf = <
  Item extends AnySchema,
  Place extends PlaceSchema | undefined,
>(
  connector: EventConnector,
  name: string,
  declaration: SyncDeclaration<Item, Place>,
  reads: readonly Route[]
): Listing | undefined => {
  const { place, places, choices } = declaration;
  if (places !== undefined && choices !== undefined) {
    throw new Error(
      `${name}: a sync lists its own places or places to pick, not both`
    );
  }
  const listing = places ?? choices;
  if (listing === undefined) {
    return undefined;
  }
  if (place === undefined) {
    throw new Error(
      `${name}: a sync lists places only where it takes one, as its place`
    );
  }
  const routes = listing.routes.map((text) => {
    const route = routeOf(text, connector.hosts, connector.base);
    const { method, path } = route;
    if (method !== "GET" && method !== "HEAD") {
      throw new Error(
        `${name}: a listing of places only reads, so its routes are GETs and HEADs, which ${text} isn't`
      );
    }
    if (isDeliveringPath(path)) {
      throw new Error(
        `${name}: a sync runs on its own, so its listing's routes may not deliver to people, as ${text} does`
      );
    }
    // Nothing binds a listing's path parameters, so connect's egress lets
    // each take any one segment: a route that could match a request the
    // sync reads a place with would read inside any place.
    const read = reads.find((each) => routesOverlap(route, each));
    if (read !== undefined) {
      throw new Error(
        `${name}: a listing of places stays off what the sync reads with, so none of its routes may reach a request the sync or its action declares, as ${text} reaches ${read.method} ${read.path}`
      );
    }
    return route;
  });
  if (routes.length === 0) {
    throw new Error(`${name}: a listing of places reads through its routes`);
  }
  const kind = places === undefined ? "picked" : "listed";
  return {
    manifest: { kind, routes },
    read: async ({ cursor = null }) => {
      if (cursor !== null && !isPlacesCursor(cursor)) {
        return refused(
          invalidParams,
          "Not a cursor: a position of at most 2,048 characters of letters, digits and _ . ~ = + ! * -, or null from the start"
        );
      }
      const { api } = apiFor(connector, routes, "sync");
      let answer: unknown;
      try {
        answer = await listing.list(
          {
            cursor,
            deadline: Date.now() + syncReadMillis,
            requests: connectorIsolateRequests,
          },
          api
        );
      } catch (error) {
        // A listing from its start has nowhere further back to restart.
        return pollFailure(error, cursor !== null);
      }
      return checkedAnswer("sync", () =>
        kind === "listed"
          ? listedOf(place, answer, cursor)
          : choicesOf(place, answer, cursor)
      );
    },
  };
};

/**
 * A sync of Brain items' content routes (`ContentDeclaration.routes`), with
 * their redirects: GETs and HEADs on the connector's hosts, delivering to
 * nobody, each naming no path parameter but `{item}`, the parts of an ID
 * (`itemId`) and the place's, and, for a sync with a place, at least one
 * of them, so connect's egress holds each to the place or to the IDs
 * asked for. Throws for one that isn't, for item ID shapes that can't
 * split an ID one way, and for redirects of a route it doesn't declare,
 * or of a HEAD. A sync's details routes (`DetailsDeclaration.routes`) are
 * held alike, `what` naming them in what it throws.
 */
const contentRoutesOf = (
  connector: EventConnector,
  name: string,
  content: Pick<
    ContentDeclaration<PlaceSchema | undefined>,
    "routes" | "itemId" | "free" | "redirects"
  >,
  what: "content" | "details" = "content"
): Route[] => {
  const { resource } = connector.read;
  if (content.itemId?.length === 0) {
    throw new Error(
      `${name}: its itemId declares no shape of item ID: leave it out where an ID is read whole`
    );
  }
  const shapesIssue = itemIdTemplatesIssue(content.itemId ?? []);
  if (shapesIssue !== undefined) {
    throw new Error(`${name}: ${shapesIssue}`);
  }
  const parts = itemIdPartNames(content.itemId ?? []);
  if (
    resource !== undefined &&
    [contentItemParameter, ...parts].includes(resource)
  ) {
    throw new Error(
      `${name}: its read action's resource is named {${resource}}, which content routes name an item or its part by`
    );
  }
  const { free } = content;
  if (
    free !== undefined &&
    (!/^[A-Za-z_]\w*$/u.test(free) ||
      [contentItemParameter, ...parts, resource].includes(free))
  ) {
    throw new Error(
      `${name}: its free parameter is {${free}}, which isn't a parameter's name or is bound already`
    );
  }
  const held = [
    contentItemParameter,
    ...parts,
    ...(resource === undefined ? [] : [resource]),
  ];
  const bound = new Set([...held, ...(free === undefined ? [] : [free])]);
  const texts: readonly string[] = content.routes ?? [];
  const redirects = content.redirects ?? {};
  for (const text of Object.keys(redirects)) {
    if (!texts.includes(text) || !text.startsWith("GET ")) {
      throw new Error(
        `${name}: "${text}": ${what}'s redirects are for its own GET routes`
      );
    }
  }
  return texts.map((text) => {
    const route = routeOf(text, connector.hosts, connector.base);
    const { method, path } = route;
    if (method !== "GET" && method !== "HEAD") {
      throw new Error(
        `${name}: ${what} only reads, so its routes are GETs and HEADs, which ${text} isn't`
      );
    }
    if (isDeliveringPath(path)) {
      throw new Error(
        `${name}: ${what} is read on its own, so its routes may not deliver to people, as ${text} does`
      );
    }
    const parameters = pathParameters(path);
    if (
      parameters.some((each) => !bound.has(each)) ||
      (resource !== undefined && parameters.length === 0)
    ) {
      throw new Error(
        `${name}: connect's egress holds a ${what} route's {${held.join("} and {")}} alone${free === undefined ? "" : `, with its free parameter {${free}} last under them`}, so each names ${resource === undefined ? "no other path parameter" : "one of them and no other"}, which ${text} doesn't`
      );
    }
    const freeIssue =
      free === undefined ? undefined : freeRouteIssue(path, free, parts);
    if (freeIssue !== undefined) {
      throw new Error(
        `${name}: ${text} ${freeIssue}, so its value would reach past an item asked for`
      );
    }
    const hosts = Object.hasOwn(redirects, text) ? redirects[text] : undefined;
    return hosts === undefined ? route : { ...route, redirects: [...hosts] };
  });
};

/**
 * Throws where one of `routes`, a content or details read's own,
 * overlaps one of `reads`, its read action's or its sync's: connect's
 * egress tries those first, so a request both could match goes by theirs,
 * without the binding to the items read or the redirects of its own. Such
 * a read can send that request anyway: its read action's route allows it.
 */
const refuseShadowed = (
  name: string,
  routes: readonly Route[],
  reads: readonly Route[]
): void => {
  for (const route of routes) {
    const shadow = reads.find((read) => routesOverlap(route, read));
    if (shadow !== undefined) {
      throw new Error(
        `${name}: its content or details route ${route.method} ${route.path} overlaps ${shadow.method} ${shadow.path}, a route of its read action or its own, which connect's egress would take in its place, without its redirects`
      );
    }
  }
};

/**
 * A sync of Brain items' `content`, as its server answers it: the IDs
 * asked for checked (`askedIds`), its handler's answer fitted to what may
 * leave the isolate (brain-item.ts `fitContents`).
 */
const servedContent =
  <Place extends PlaceSchema | undefined>(
    content: ContentDeclaration<Place>,
    ids: AnySchema,
    placeArgsOf: (given: ObjectOutput<ValueShape>) => SyncArgs<Place>
  ): NonNullable<DeclaredKind<ValueShape>["content"]> =>
  async ({ params, args: given }, api) => {
    const asked = askedIds(ids, params.ids);
    if (asked === undefined) {
      return refused(
        invalidParams,
        `Content is asked for by the IDs of 1 to ${syncPageLimits.requests} records, each once`
      );
    }
    let answer: unknown;
    try {
      answer = await content.read(
        {
          ids: asked,
          args: placeArgsOf(given),
          deadline: Date.now() + syncPageLimits.millis,
        },
        api
      );
    } catch (error) {
      return pollFailure(error, false);
    }
    return checkedAnswer("sync", () => {
      const contents = fitContents(asked, answer, syncPageLimits.contentBytes);
      return contents === undefined
        ? undefined
        : { resultType: "complete", contents };
    });
  };

/**
 * A sync of Brain items' `details`, as its server answers it: the page's
 * record IDs checked (`askedIds`), its handler's answer fitted to what may
 * leave the isolate (brain-item.ts `fitDetails`). A handler that throws
 * fails the read as a poll's failure does, its page then read again.
 */
const servedDetails =
  <Place extends PlaceSchema | undefined>(
    details: DetailsDeclaration<Place>,
    ids: AnySchema,
    placeArgsOf: (given: ObjectOutput<ValueShape>) => SyncArgs<Place>
  ): NonNullable<DeclaredKind<ValueShape>["details"]> =>
  async ({ params, args: given }, api) => {
    const asked = askedIds(ids, params.ids);
    if (asked === undefined) {
      return refused(
        invalidParams,
        `Details are asked for by the IDs of 1 to ${syncPageLimits.requests} records, each once`
      );
    }
    let answer: unknown;
    try {
      answer = await details.read(
        {
          ids: asked,
          args: placeArgsOf(given),
          deadline: Date.now() + syncPageLimits.millis,
        },
        api
      );
    } catch (error) {
      return pollFailure(error, false);
    }
    return checkedAnswer("sync", () => {
      const fitted = fitDetails(asked, answer);
      return fitted === undefined
        ? undefined
        : { resultType: "complete", details: fitted };
    });
  };

/**
 * A sync's own routes (`SyncDeclaration.routes`): GETs and HEADs on the
 * connector's hosts, delivering to nobody, each naming its read action's
 * resource and no other path parameter, or none where it has none. Throws
 * for one that isn't.
 */
const syncRoutesOf = (
  connector: EventConnector,
  name: string,
  texts: readonly string[]
): Route[] => {
  const { resource } = connector.read;
  return texts.map((text) => {
    const route = routeOf(text, connector.hosts, connector.base);
    const { method, path } = route;
    if (method !== "GET" && method !== "HEAD") {
      throw new Error(
        `${name}: a sync only reads, so its own routes are GETs and HEADs, which ${text} isn't`
      );
    }
    if (isDeliveringPath(path)) {
      throw new Error(
        `${name}: a sync runs on its own, so its routes may not deliver to people, as ${text} does`
      );
    }
    // Connect's egress binds only the read action's resource to a value:
    // any other parameter would take anything.
    const parameters = pathParameters(path);
    if (resource === undefined && parameters.length > 0) {
      throw new Error(
        `${name}: its read action has no resource to hold a path parameter to, so its own routes name none, as ${text} does`
      );
    }
    if (
      resource !== undefined &&
      (parameters.length === 0 || parameters.some((each) => each !== resource))
    ) {
      throw new Error(
        `${name}: its read action is held to its ${resource}, so each of its own routes names {${resource}} and no other path parameter, which ${text} doesn't`
      );
    }
    return route;
  });
};

/**
 * What a sync's kept record's `id` is read with, and so every ID a page
 * names: its record's required string `id`. Throws for a record without
 * one; one that isn't an object is refused as such (`builtDeclared`).
 */
const recordIdsOf = (name: string, record: AnySchema): AnySchema => {
  const { descriptor } = record;
  const id =
    descriptor.kind === "object" && Object.hasOwn(descriptor.fields, "id")
      ? descriptor.fields.id
      : undefined;
  if (
    descriptor.kind === "object" &&
    (id === undefined ||
      id.kind !== "string" ||
      id.nullable ||
      id.presence !== "required")
  ) {
    throw new Error(`${name}: a sync's record has a required string \`id\``);
  }
  return id === undefined ? v.string() : schemaOf(id);
};

/** What a sync builds of its Brain items' reads, as `builtDeclared` takes it. */
type ItemReads = Pick<
  DeclaredKind<ValueShape>,
  "marks" | "contentRoutes" | "content" | "detailsRoutes" | "details"
>;

/** A sync not of Brain items: it reads no content or details. Throws for one that declares either. */
const noItemReads = <Place extends PlaceSchema | undefined>(
  name: string,
  {
    content,
    details,
  }: Pick<SyncDeclaration<AnySchema, Place>, "content" | "details">
): ItemReads => {
  for (const [what, declared] of [
    ["content", content],
    ["details", details],
  ] as const) {
    if (declared !== undefined) {
      throw new Error(
        `${name}: only a sync of Brain items (record: brainItem) answers ${what}`
      );
    }
  }
  return { contentRoutes: [], detailsRoutes: [] };
};

/**
 * A sync of Brain items' marks, and its content and details reads, each
 * held to its routes (`contentRoutesOf`): details by the item IDs'
 * shapes its content declares, with no free parameter.
 */
const servedItemReads = <Place extends PlaceSchema | undefined>(
  connector: EventConnector,
  name: string,
  {
    content,
    details,
  }: Pick<SyncDeclaration<AnySchema, Place>, "content" | "details">,
  ids: AnySchema,
  placeArgsOf: (given: ObjectOutput<ValueShape>) => SyncArgs<Place>
): ItemReads => {
  const contentRoutes =
    content === undefined ? [] : contentRoutesOf(connector, name, content);
  const detailsRoutes =
    details === undefined
      ? []
      : contentRoutesOf(
          connector,
          name,
          {
            routes: details.routes,
            ...(content?.itemId === undefined
              ? {}
              : { itemId: content.itemId }),
          },
          "details"
        );
  return {
    marks: {
      record: "brainItem",
      ...(content === undefined
        ? {}
        : {
            content: {
              routes: contentRoutes,
              ...(content.itemId === undefined
                ? {}
                : { itemId: [...content.itemId] }),
              ...(content.free === undefined ? {} : { free: content.free }),
            },
          }),
      ...(details === undefined ? {} : { details: { routes: detailsRoutes } }),
    },
    contentRoutes,
    ...(content === undefined
      ? {}
      : { content: servedContent(content, ids, placeArgsOf) }),
    detailsRoutes,
    ...(details === undefined
      ? {}
      : { details: servedDetails(details, ids, placeArgsOf) }),
  };
};

/** A declared sync as the runtime's server serves it, built whole. */
const builtSync = <
  Item extends AnySchema,
  Place extends PlaceSchema | undefined,
>(
  connector: EventConnector,
  name: string,
  declaration: SyncDeclaration<Item, Place>
): ServedEvent => {
  const { resource } = connector.read;
  const { place, record } = declaration;
  if (resource === undefined && place !== undefined) {
    throw new Error(
      `${name}: its read action has no resource, so the sync takes no place`
    );
  }
  const ids = recordIdsOf(name, record);
  const own = syncRoutesOf(connector, name, declaration.routes ?? []);
  const shape: ValueShape =
    resource === undefined || place === undefined ? {} : { [resource]: place };
  const args = v.object(shape);
  /** The place a read's checked arguments give, as its handler takes it. */
  const placeArgsOf = (given: ObjectOutput<ValueShape>): SyncArgs<Place> => {
    const placed = resource === undefined ? undefined : given[resource];
    // SAFETY: a sync with a place takes it as a required string argument
    // (`builtDeclared`), so `placed` is its string; one without takes none.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return (
      typeof placed === "string" ? { place: placed } : {}
    ) as SyncArgs<Place>;
  };
  // Who may read a Brain item is the connector's word: only a release's
  // connector says it (manifest.ts), and each item is fitted so a reader
  // that doesn't fit is dropped alone (brain-item.ts).
  const declared: AnySchema = record;
  const carriesItems = declared === brainItem;
  const items = carriesItems
    ? servedItemReads(connector, name, declaration, ids, placeArgsOf)
    : noItemReads(name, declaration);
  const reader: RecordReader = {
    record,
    ids,
    fit: carriesItems ? fitBrainItem : (each) => each,
  };
  const readRoutes = [
    ...connector.read.routes.map((text) =>
      routeOf(text, connector.hosts, connector.base)
    ),
    ...own,
  ];
  refuseShadowed(
    name,
    [...(items.contentRoutes ?? []), ...(items.detailsRoutes ?? [])],
    readRoutes
  );
  const listing = listingOf(connector, name, declaration, readRoutes);
  return builtDeclared(connector, name, {
    kind: "sync",
    answers: "record",
    description: declaration.description,
    action: declaration.action,
    args,
    payload: record,
    fromNull: "from the start",
    routes: own,
    ...items,
    ...(listing === undefined ? {} : { listing }),
    poll: async ({ params, args: given, cursor }, api) => {
      const meta = isRecord(params._meta) ? params._meta : {};
      const mode = syncModes.find((each) => meta[syncModeMetaKey] === each);
      if (mode === undefined) {
        return refused(
          invalidParams,
          `A sync's poll names its mode in _meta.${syncModeMetaKey}: ${syncModes.join(" or ")}`
        );
      }
      if (mode === "changes" && cursor === null) {
        return refused(
          invalidParams,
          "Changes go on from a checkpoint: a sync starts from null with a listing"
        );
      }
      let answer: unknown;
      try {
        answer = await declaration.read(
          { checkpoint: cursor, mode, args: placeArgsOf(given) },
          api
        );
      } catch (error) {
        // The first page of a listing, read from null, is where a restart
        // would start over.
        return pollFailure(error, cursor !== null);
      }
      return checkedAnswer("sync", () => pageOf(reader, answer, mode, cursor));
    },
  });
};

/**
 * A sync (`SyncDeclaration`). `defineConnector` throws for one whose
 * action isn't one of its own read-only tools, that declares a place
 * where that tool has no resource or none where it has one, whose record
 * isn't a strict object with a required string `id`, or one of whose own
 * routes writes, delivers to people, is on no host of the connector's,
 * or names a path parameter other than the place's, or not the place's.
 */
export const sync = <
  const Item extends AnySchema,
  const Place extends PlaceSchema | undefined = undefined,
>(
  declaration: SyncDeclaration<Item, Place>
): ConnectorEvent => ({
  kind: "sync",
  action: declaration.action,
  serve: servedOnce((name, connector) =>
    builtSync(connector, name, declaration)
  ),
});
