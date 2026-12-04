import { isRecord } from "@grasp-os/shared/json";

import { builtOnce } from "#connector-manifest";

import { jsonSchemaOf } from "../common/json-schema.ts";
import type { AnySchema } from "../common/value-schema.ts";
import type {
  InferInput,
  ObjectOutput,
  ValueShape,
} from "../common/value-types.ts";
import { v } from "../common/values.ts";
import { apiFor, routeOf } from "./api.ts";
import type { Api, ApiConnector, RouteText } from "./api.ts";
import { isClosed } from "./closed-schema.ts";
import type { EventManifest } from "./manifest.ts";
import {
  droppedEventsMetaKey,
  eventActionMetaKey,
  eventErrorCodes,
  isEventTimestamp,
  maxEventCursorBytes,
  maxEventDataBytes,
  maxEventIdLength,
  maxPollEvents,
  maxRetryAfterSeconds,
  utf8Bytes,
} from "./protocol.ts";
import { contractSchemaOf, issuesText, ToolError } from "./server.ts";
import type {
  JsonObject,
  PollAnswer,
  RpcError,
  ServedEvent,
  ToolErrorDetails,
} from "./server.ts";

// An event a connector declares (MCP's Events extension, SEP-3415): what
// a workflow can start on, read by polling. Connect polls it as it calls
// a tool, in a fresh isolate of the connector whose only way out is the
// egress, holding the poll to the routes of the event's read action and
// adding the connection's credential only where that action's calls get
// it. A poll is stateless: everything it needs is in its cursor, which
// connect keeps between polls.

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

/** An event, as `event` declares it and `defineConnector` takes it. */
export interface ConnectorEvent {
  /** The tool whose permission carries it (`EventDeclaration.action`). */
  readonly action: string;
  /** The event as the runtime's server serves it, named `name`. */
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
 * service not switched on for Grasp (`service_off`) is anything else: no
 * connection fixes it, so it fails the poll, which is tried again, never
 * refuses the connection's access.
 */
const pollFailure = (error: unknown): { error: RpcError } => {
  if (!(error instanceof ToolError)) {
    return refused(internalError, "The poll failed");
  }
  const details =
    error.details === undefined ? undefined : detailsOf(error.details);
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

/** The answer of a poll that answered what its event doesn't declare. */
const notDeclared = refused(
  internalError,
  "The connector's poll answer isn't what its event declares"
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
 * The options SEP-3415 lets a poll ask for that a connector doesn't
 * take: a cap on its events (it answers at most `maxPollEvents`, and says
 * `hasMore`) and a replay bound. Connect asks for neither.
 */
const unsupportedOptions = ["maxEvents", "maxAgeMs"] as const;

/** A declared event as the runtime's server serves it, built whole. */
const builtEvent = <Payload extends AnySchema, Args extends ValueShape>(
  connector: EventConnector,
  name: string,
  declaration: EventDeclaration<Payload, Args>
): ServedEvent => {
  // SAFETY: an event without `args` takes none: its `Args` is the default,
  // no properties, which the empty shape is.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const args = v.object(declaration.args ?? ({} as Args));
  const { payload } = declaration;
  if (payload.descriptor.kind !== "object" || payload.descriptor.nullable) {
    throw new Error(`${name}: an event's payload is an object`);
  }
  const inputSchema: JsonObject = jsonSchemaOf(args.descriptor);
  const payloadSchema: JsonObject = jsonSchemaOf(payload.descriptor, {
    exact: true,
  });
  if (!isClosed(inputSchema)) {
    throw new Error(`${name}: its args must be strict objects throughout`);
  }
  // What an event says is held to its shape too: a free-form blob would
  // carry whatever the vendor sends, where SEP-3415 asks for little.
  if (!isClosed(payloadSchema)) {
    throw new Error(
      `${name}: its payload must spell out its fields throughout, with no free-form value`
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
      `${name}: its read action is held to its ${resource}, so the event takes it as a required string argument`
    );
  }
  const routes = connector.read.routes.map((route) =>
    routeOf(route, connector.hosts, connector.base)
  );
  const manifest: EventManifest = {
    description: declaration.description,
    action: declaration.action,
    input: Object.keys(properties),
    contract: {
      input: contractSchemaOf(inputSchema),
      payload: contractSchemaOf(payloadSchema),
    },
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
        `Not a cursor: a string of at most ${maxEventCursorBytes} bytes, or null for now`
      );
    }
    const { api } = apiFor(connector, routes);
    let answer: unknown;
    try {
      answer = await declaration.poll({ cursor, args: parsed.value }, api);
    } catch (error) {
      return pollFailure(error);
    }
    // Reading the answer runs whatever its values are: anything that
    // throws there, outside an occurrence, is an answer not declared.
    let result: JsonObject | undefined;
    try {
      result = answerOf(name, payload, answer, cursor === null);
    } catch {
      result = undefined;
    }
    return result === undefined ? notDeclared : { result };
  };
  return {
    name,
    manifest,
    description: {
      name,
      description: declaration.description,
      delivery: ["poll"],
      inputSchema,
      payloadSchema,
      _meta: { [eventActionMetaKey]: declaration.action },
    },
    poll,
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
  action: declaration.action,
  // Built when first read in a connector's isolate, as a tool is: a poll
  // builds only the event it polls (define.ts, `serveDeclared`).
  serve: (name, connector) => {
    const build = builtOnce(() => builtEvent(connector, name, declaration));
    return {
      name,
      get manifest() {
        return build().manifest;
      },
      get description() {
        return build().description;
      },
      poll: async (params) => await build().poll(params),
    };
  },
});
