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
import { isClosed } from "./closed-schema.ts";
import type { EventManifest, PlacesManifest, Route } from "./manifest.ts";
import {
  droppedEventsMetaKey,
  droppedIdsMetaKey,
  eventActionMetaKey,
  eventErrorCodes,
  isEventTimestamp,
  connectorIsolateRequests,
  isPlacesCursor,
  isSyncPlace,
  maxEventCursorBytes,
  maxEventDataBytes,
  maxEventIdLength,
  maxPollEvents,
  maxRetryAfterSeconds,
  pathParameters,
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
 * as it has them.
 */
const pageOf = (
  record: AnySchema,
  ids: AnySchema,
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
  for (const { id, value } of Array.from(records, (each: unknown) =>
    readRecord(record, ids, each)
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
    ...(declared.listing === undefined
      ? {}
      : { places: declared.listing.manifest }),
  };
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
    const { arguments: given = {}, cursor = null } = params;
    const parsed = args["~standard"].validate(given);
    if (parsed.issues !== undefined) {
      return refused(
        invalidParams,
        `Invalid arguments: ${issuesText(parsed.issues)}`
      );
    }
    if (cursor !== null && !isCursor(cursor)) {
      return refused(
        invalidParams,
        `Not a cursor: a string of at most ${maxEventCursorBytes} bytes, or null ${declared.fromNull}`
      );
    }
    const { api } = apiFor(
      connector,
      routes,
      kind === "sync" ? "sync" : "tool"
    );
    return await declared.poll({ params, args: parsed.value, cursor }, api);
  };
  return {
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
}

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
  // One that isn't an object is refused as such (`builtDeclared`).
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
  // What a kept record's `id` is read with, and so every ID a page names.
  const ids = id === undefined ? v.string() : schemaOf(id);
  const own = (declaration.routes ?? []).map((text) => {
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
  const shape: ValueShape =
    resource === undefined || place === undefined ? {} : { [resource]: place };
  const args = v.object(shape);
  const listing = listingOf(connector, name, declaration, [
    ...connector.read.routes.map((text) =>
      routeOf(text, connector.hosts, connector.base)
    ),
    ...own,
  ]);
  return builtDeclared(connector, name, {
    kind: "sync",
    answers: "record",
    description: declaration.description,
    action: declaration.action,
    args,
    payload: record,
    fromNull: "from the start",
    routes: own,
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
      const placed = resource === undefined ? undefined : given[resource];
      // SAFETY: a sync with a place takes it as a required string argument
      // (`builtDeclared`), so `placed` is its string; one without takes none.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      const placeArgs = (
        typeof placed === "string" ? { place: placed } : {}
      ) as SyncArgs<Place>;
      let answer: unknown;
      try {
        answer = await declaration.read(
          { checkpoint: cursor, mode, args: placeArgs },
          api
        );
      } catch (error) {
        // The first page of a listing, read from null, is where a restart
        // would start over.
        return pollFailure(error, cursor !== null);
      }
      return checkedAnswer("sync", () =>
        pageOf(record, ids, answer, mode, cursor)
      );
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
