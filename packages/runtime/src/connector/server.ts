import type { AppProvider } from "@grasp-os/shared/connect";
import { isPlainObject, isRecord } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";

import { checkedManifest } from "#connector-manifest";

import type { DeclaredShapes } from "./declared.ts";
import type {
  ActionManifest,
  ConnectorCatalogInput,
  ConnectorManifest,
  EventManifest,
  McpManifestInput,
  RecoveryMode,
  Route,
} from "./manifest.ts";
import {
  accountAddressesMethod,
  attachmentsMetaKey,
  confirmedMetaKey,
  declarationMethod,
  effectAbsentMetaKey,
  effectKeyMetaKey,
  effectKeyPattern,
  eventErrorCodes,
  eventsExtension,
  eventsListMethod,
  eventsPollMethod,
  findMetaKey,
  manifestMethod,
  mcpProtocolVersion,
  notPerformedMetaKey,
  outcomeUnknownMetaKey,
  placesMethod,
  providerReasonIn,
  stampMetaKey,
  stampPattern,
  syncContentMethod,
  syncMethod,
  syncPlacesMethod,
} from "./protocol.ts";
import type { SignInInput } from "./sign-in.ts";
import type { Sync } from "./sync.ts";

// The MCP server a connector becomes in its isolate: its tools, each with
// what connect decides by (`action`), how `tools/list` describes it and
// how a call of it runs; and the errors, effect keys and recovery every
// tool shares, however its connector was written.
//
// A connector reaches its provider with plain `fetch`. The isolate's only
// way out is connect's egress handler, which adds the connection's token
// and lets through only the requests the called tool declares: the token
// is never in the isolate, and nothing else is reachable (threat model R9).
// A fresh isolate serves each call, but code must still keep nothing in
// module state: it would be a bug the day that changes.

/** What a tool returns: its output, and the IDs of what it read. */
export interface ToolResult<Output> {
  output: Output;
  /** The provider's IDs of the resources the output came from. */
  provenance?: readonly string[];
  /**
   * What a write changed, before and after, for the audit record of old
   * and new values (`changeMetaKey`).
   */
  change?: ToolChange;
}

/** What a write changed: the values before it, and after it. */
export interface ToolChange {
  before: Json;
  after: Json;
}

/**
 * What went wrong in a tool's error, for code to act on. `access_denied`
 * is the provider refusing the connection's access, which connecting
 * again may fix; `service_off` is the provider refusing a whole service
 * to the app Grasp connects with (an API not switched on for it), which
 * no connection fixes (`VendorErrors.isServiceOff`); `org_blocked` is the
 * company's own settings at the provider refusing Grasp a service, which
 * no connection fixes either: whoever manages the provider at the company
 * does (`VendorErrors.isOrgBlocked`). `gone` is the provider answering
 * that what was asked for is gone for good (HTTP 410), where `not_found`
 * is its 404: one item it deleted, or a whole sync's change token it
 * expired. Only the connector can tell which, by the provider's own code
 * (`ToolError.reason`), so nothing turns `gone` into `restart` for it.
 * `restart` is a sync's read's alone (event.ts `sync`): its checkpoint can never be read
 * again (the vendor expired its change token), so its caller starts a new
 * listing from null. `place_gone` is a read's alone too, of a sync with a
 * place: the place itself is gone for the connection's account, as the
 * vendor answered asked for it alone (a shared drive deleted, or one the
 * account is no longer a member of) in its own words (its reason, not a
 * bare 404), never for a request that failed otherwise, so its caller
 * stops reading it. Anywhere else each says only
 * that the call failed (`outsideSync`).
 */
export type ToolErrorCode =
  | "invalid"
  | "egress_refused"
  | "egress_held"
  | "egress_failed"
  | "throttled"
  | "unavailable"
  | "access_denied"
  | "service_off"
  | "org_blocked"
  | "not_found"
  | "gone"
  | "failed"
  | "too_large"
  | "not_text"
  | "not_a_file"
  | "conflict"
  | "restart"
  | "place_gone";

/** What a caller may act on in a tool's error, besides its message. */
export interface ToolErrorDetails {
  /** What went wrong, for code to act on, such as `throttled`. */
  code: ToolErrorCode;
  /** How long the provider asks callers to wait before trying again. */
  retryAfterSeconds?: number;
}

/**
 * `details` as a failure passes them on where no listing can start over
 * and no place is read: a tool's call, an event's poll, the first page of
 * a sync's listing, read from `null` (for `restart`). There `restart` and
 * `place_gone` (`ToolErrorCode`) say only that it failed.
 */
export const outsideSync = (
  details: ToolErrorDetails | undefined
): ToolErrorDetails | undefined =>
  details?.code === "restart" || details?.code === "place_gone"
    ? { ...details, code: "failed" }
    : details;

/** The code for a call that isn't valid: the tool or the provider refused its input. */
export const invalidCode: ToolErrorCode = "invalid";

/**
 * An error whose message the caller may see, such as "No such message",
 * maybe with a code for callers to act on (`code`, `retryAfterSeconds`).
 * Any other error is reported as the action having failed.
 *
 * `notPerformed: true` says the tool did nothing at all, so it may be
 * tried again with the same idempotency key (`notPerformedMetaKey`): say,
 * the provider answered 429 to the tool's first and only write. Set it
 * only when that is certain. A write that may have reached the provider
 * (a timeout, a 5xx after sending) is not that, and neither is any failure
 * after an earlier write of the same call went through. `providerFetch`
 * sets it for a 429, and a 503 to a read, only because each tool sends at
 * most one write, as its last request; connect's egress refuses anything
 * else, and a call it refused after its write is of unknown outcome
 * whatever the tool says. A read-only tool changes nothing, so it may set
 * it for any failure trying again may fix, such as a provider's 5xx.
 *
 * `outcomeUnknown: true` says the opposite: the tool's write may have
 * reached the provider, and the tool can't tell whether it took effect
 * (`outcomeUnknownMetaKey`): a dropped connection, a 5xx or a timeout
 * after it was sent, an answer to it the tool can't read. `providerFetch`
 * sets it for each of those answers to a write. Connect then never sends
 * the call again under its key, and never passes the error off as the
 * action's failure. An error can't say both.
 *
 * `reason` is the provider's own code for refusing (`accessNotConfigured`),
 * as `providerFetch` read it: for connect's and core's logs of a failed
 * sync or address read, never a caller's details. Only one that matches
 * `providerReason` leaves the isolate.
 */
export class ToolError extends Error {
  readonly details: ToolErrorDetails | undefined;
  readonly notPerformed: boolean;
  readonly outcomeUnknown: boolean;
  readonly reason: string | undefined;

  constructor(
    message: string,
    {
      notPerformed = false,
      outcomeUnknown = false,
      code,
      retryAfterSeconds,
      reason,
    }: Partial<ToolErrorDetails> & {
      notPerformed?: boolean;
      outcomeUnknown?: boolean;
      reason?: string | undefined;
    } = {}
  ) {
    super(message);
    if (notPerformed && outcomeUnknown) {
      throw new Error(
        "A tool error can't say both that nothing was done and that its outcome is unknown"
      );
    }
    this.name = "ToolError";
    this.notPerformed = notPerformed;
    this.outcomeUnknown = outcomeUnknown;
    this.reason = reason;
    this.details =
      code === undefined
        ? undefined
        : {
            code,
            ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
          };
  }
}

/** A JSON object, as MCP messages carry them. */
export type JsonObject = Record<string, unknown>;

/** Where a value didn't fit, without the value. */
export const issuesText = (
  issues: readonly { code: string; path: readonly PropertyKey[] }[]
): string =>
  issues
    .map(({ code, path }) =>
      path.length === 0 ? code : `${code} at ${path.map(String).join(".")}`
    )
    .join("; ");

/** A `tools/call` result, as MCP has it. */
export interface CallResult {
  content: { type: "text"; text: string }[];
  structuredContent?: JsonObject;
  isError?: boolean;
  _meta?: JsonObject;
}

/** A tool, as the server lists and calls it. */
export interface Tool {
  name: string;
  /** What connect decides the tool's calls by, before running any. */
  readonly action: ActionManifest;
  /** As `tools/list` describes it. */
  readonly description: JsonObject;
  /** Calls it with `args`, and the call's `_meta` as connect sent it. */
  call: (args: unknown, meta?: unknown) => Promise<CallResult>;
}

/** A JSON-RPC error, as a request that can't be answered gets it. */
export interface RpcError {
  code: number;
  message: string;
  data?: JsonObject;
}

/** What a poll answers: its result, or the error it is refused with. */
export type PollAnswer = { result: JsonObject } | { error: RpcError };

/** An event (event.ts), as the server lists and polls it. */
export interface ServedEvent {
  name: string;
  /** What connect decides the event's polls and listeners by. */
  readonly manifest: EventManifest;
  /** As `events/list` describes it. */
  readonly description: JsonObject;
  /** Polls it with an `events/poll` request's params, as connect sent them. */
  poll: (params: JsonObject) => Promise<PollAnswer>;
  /**
   * A sync of Brain items' read of content, with a `syncContentMethod`
   * request's params, as connect sent them: none for any other.
   */
  readonly content?: (params: JsonObject) => Promise<PollAnswer>;
  /**
   * Reads a sync's places once with a `placesMethod` request's params, as
   * connect sent them: refused for one that lists none.
   */
  places: (params: JsonObject) => Promise<PollAnswer>;
}

/** What connect sends beside a call's input, in its `_meta`. */
export interface CallMeta {
  /** Its effect key (`effectKeyMetaKey`), for a side effect; null otherwise. */
  key: string | null;
  /** The stamp of a workflow run's mail (`stampMetaKey`); null otherwise. */
  stamp: string | null;
  /** Whether its person confirmed it, on a card that showed its input. */
  confirmed: boolean;
  /** Whether to look its effect up instead of carrying it out. */
  find: boolean;
  /** The files' bytes as sent (base64 by digest), unchecked. */
  attachments: unknown;
}

/**
 * What a call's `_meta` asks: its effect key, its stamp, whether its
 * person confirmed it, and whether to find it.
 */
export const callMetaOf = (meta: unknown): CallMeta => {
  if (typeof meta !== "object" || meta === null) {
    return {
      key: null,
      stamp: null,
      confirmed: false,
      find: false,
      attachments: undefined,
    };
  }
  const key: unknown = Reflect.get(meta, effectKeyMetaKey);
  const stamp: unknown = Reflect.get(meta, stampMetaKey);
  return {
    key: typeof key === "string" && effectKeyPattern.test(key) ? key : null,
    stamp: typeof stamp === "string" && stampPattern.test(stamp) ? stamp : null,
    confirmed: Reflect.get(meta, confirmedMetaKey) === true,
    find: Reflect.get(meta, findMetaKey) === true,
    attachments: Reflect.get(meta, attachmentsMetaKey),
  };
};

/** The recovery a tool's definition declares (`recoveryModes`). */
export const recoveryOf = (
  name: string,
  {
    readOnly,
    repeatable,
    find,
  }: { readOnly: boolean; repeatable?: true; find?: unknown }
): RecoveryMode => {
  if (repeatable === true && find !== undefined) {
    throw new Error(`${name}: a tool either repeats or finds its effect`);
  }
  if (readOnly && (repeatable === true || find !== undefined)) {
    throw new Error(`${name}: a read-only tool has no effect to recover`);
  }
  if (find !== undefined) {
    return "find";
  }
  return repeatable === true ? "repeat" : "none";
};

/** Whether a request may change something at the provider: not a GET or HEAD. */
export const isWriteMethod = (method: string): boolean =>
  method.toUpperCase() !== "GET" && method.toUpperCase() !== "HEAD";

/**
 * Throws if a tool declares more than one write (a route whose method isn't
 * GET or HEAD). Connect's "nothing was done" and "outcome unknown" rest on
 * each call sending at most one write, as its last request.
 */
export const checkOneWrite = (
  name: string,
  routes: readonly { method: string }[]
): void => {
  if (routes.filter(({ method }) => isWriteMethod(method)).length > 1) {
    throw new Error(`${name}: a tool declares at most one write route`);
  }
};

/** A JSON Schema as a generated contract holds it: JSON data. */
type ContractSchema = ActionManifest["contract"]["input"];

/** Whether `value` is JSON data: what `JSON.parse` could have made. */
const isJsonData = (value: unknown): boolean => {
  if (Array.isArray(value)) {
    return value.every(isJsonData);
  }
  if (isPlainObject(value)) {
    return Object.values(value).every(isJsonData);
  }
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
};

/** Whether each of an object's values is JSON data. */
const isJsonObject = (
  value: Record<string, unknown>
): value is ContractSchema => Object.values(value).every(isJsonData);

/**
 * A tool's input or output schema as its generated contract holds it:
 * JSON data, without the `$schema` marker, which says nothing about the
 * values it allows.
 */
export const contractSchemaOf = (
  schema: Record<string, unknown>
): ContractSchema => {
  const { $schema: _marker, ...rest } = schema;
  const contract: Record<string, unknown> = structuredClone(rest);
  if (!isJsonObject(contract)) {
    throw new Error("A tool's schema must be JSON data");
  }
  return contract;
};

/** What an error result says of the call besides its message. */
export type FailureKind =
  | "failed"
  | "notPerformed"
  | "outcomeUnknown"
  | "absent";

const failureMeta: Record<FailureKind, JsonObject | undefined> = {
  failed: undefined,
  notPerformed: { [notPerformedMetaKey]: true },
  outcomeUnknown: { [outcomeUnknownMetaKey]: true },
  absent: { [effectAbsentMetaKey]: true },
};

/**
 * An error result: its message, its code when it has one, and whether it
 * did nothing, or may have done something nobody can confirm.
 */
export const failure = (
  text: string,
  details?: ToolErrorDetails,
  kind: FailureKind = "failed"
): CallResult => {
  const meta = failureMeta[kind];
  return {
    content: [{ type: "text", text }],
    ...(details === undefined
      ? {}
      : { structuredContent: { error: { message: text, ...details } } }),
    isError: true,
    ...(meta === undefined ? {} : { _meta: meta }),
  };
};

/** What a ToolError says of the call besides its message. */
const kindOf = ({ notPerformed, outcomeUnknown }: ToolError): FailureKind => {
  if (notPerformed) {
    return "notPerformed";
  }
  return outcomeUnknown ? "outcomeUnknown" : "failed";
};

/**
 * The error result of a failed `run`: a ToolError as it says; an error the
 * tool didn't foresee of a writing tool as of unknown outcome, since it
 * may have come after its write, the last request it sends; of a read as
 * failed, since a read changed nothing either way.
 */
export const runFailure = (error: unknown, readOnly: boolean): CallResult => {
  if (error instanceof ToolError) {
    return failure(error.message, outsideSync(error.details), kindOf(error));
  }
  return readOnly
    ? failure("The action failed")
    : failure("The action's outcome is unknown", undefined, "outcomeUnknown");
};

/**
 * A lookup of a call's effect (`findMetaKey`): what `find` found; else an
 * error result. Only a `null` from `find` says the effect certainly isn't
 * there (`effectAbsentMetaKey`). Every other failure is a plain one, of a
 * lookup that tells nothing, whatever it says of itself: a throttled GET
 * did nothing, but that doesn't make the effect absent.
 */
export const lookUp = async <Data, Output>(
  find:
    | ((
        data: Data,
        effect: { key: string }
      ) => Promise<ToolResult<Output> | null>)
    | undefined,
  data: Data,
  key: string | null
): Promise<ToolResult<Output> | CallResult> => {
  if (find === undefined || key === null) {
    return failure("This call's effect can't be looked up");
  }
  let found: ToolResult<Output> | null;
  try {
    found = await find(data, { key });
  } catch (error) {
    return failure(
      error instanceof ToolError ? error.message : "The lookup failed"
    );
  }
  return found ?? failure("The call's effect isn't there", undefined, "absent");
};

/** A connector: what connect knows of it, and its MCP server. */
export interface Connector {
  readonly manifest: ConnectorManifest;
  /** Answers one MCP request (Streamable HTTP, JSON responses, stateless). */
  fetch: (request: Request) => Promise<Response>;
}

/** What a connector is, besides its tools and syncs. */
export interface ConnectorBase {
  name: string;
  /** Its vendor's name, as people read it. */
  title?: string;
  /** How the catalog shows it (manifest.ts `connectorCatalogSchema`). */
  catalog?: ConnectorCatalogInput;
  provider: AppProvider;
  /** An app's provider record (sign-in.ts), a suite's among them. */
  signIn?: SignInInput;
  /** The vendor's MCP server it serves (manifest.ts `mcpManifestSchema`). */
  mcp?: McpManifestInput;
  scopes: readonly string[];
  hosts: readonly string[];
  /** Those of `hosts` the connection's credential goes to. */
  credentialHosts: readonly string[];
}

/**
 * How a connector's sign-in reads the account's own addresses
 * (`accountAddressesMethod`): the requests it sends, and the read, which
 * answers `{ receives, sends }`.
 */
export interface AddressesReader {
  routes: readonly Route[];
  read: () => Promise<{ receives: string[]; sends: string[] }>;
}

/** Whether `value` is absent or an object, as an optional JSON-RPC member is. */
const isOptionalRecord = (value: unknown): value is JsonObject | undefined =>
  value === undefined || isRecord(value);

/** A JSON-RPC request, from its body; undefined if it isn't one. */
const requestOf = (
  body: unknown
):
  | { id: string | number | undefined; method: string; params: JsonObject }
  | undefined => {
  if (!isRecord(body) || body.jsonrpc !== "2.0") {
    return undefined;
  }
  const { id, method, params } = body;
  if (
    (id !== undefined &&
      typeof id !== "string" &&
      !(typeof id === "number" && Number.isFinite(id))) ||
    typeof method !== "string" ||
    !isOptionalRecord(params)
  ) {
    return undefined;
  }
  return { id, method, params: params ?? {} };
};

/** JSON-RPC error codes. */
const parseError = -32_700;
const invalidRequest = -32_600;
const methodNotFound = -32_601;
const invalidParams = -32_602;
const internalError = -32_603;

type Id = string | number | null;

const answer = (id: Id, result: unknown): Response =>
  Response.json({ jsonrpc: "2.0", id, result });

const refusal = (
  id: Id,
  code: number,
  message: string,
  data?: JsonObject
): Response =>
  Response.json({
    jsonrpc: "2.0",
    id,
    error: { code, message, ...(data === undefined ? {} : { data }) },
  });

/** `list` by name; throws if two of them, `what`, share one. */
const byName = <Named extends { name: string }>(
  what: string,
  list: readonly Named[]
): Map<string, Named> => {
  const named = new Map<string, Named>();
  for (const each of list) {
    if (named.has(each.name)) {
      throw new Error(`Two ${what} are named ${each.name}`);
    }
    named.set(each.name, each);
  }
  return named;
};

/**
 * A connector's MCP server, from its tools, syncs and events, its
 * sign-in's reader of the account's addresses where it has one, and what
 * it answers `declarationMethod` with, where it is declared. Throws
 * if two tools, two syncs or two events share a name, or, outside a
 * connector's isolate, if the manifest they make isn't valid (a route to
 * a host it doesn't list, an event carried by a write). In the isolate
 * the manifest is built only when read (manifest-check.isolate.ts).
 */
export const serveConnector = (
  base: ConnectorBase,
  toolList: readonly Tool[],
  syncList: readonly Sync[] = [],
  eventList: readonly ServedEvent[] = [],
  addresses?: AddressesReader,
  shapes?: () => DeclaredShapes
): Connector => {
  const tools = byName("tools", toolList);
  const syncs = byName("syncs", syncList);
  const events = byName("events", eventList);
  const manifest = checkedManifest(() => ({
    ...base,
    actions: Object.fromEntries(
      toolList.map(({ name, action }) => [name, action])
    ),
    ...(syncs.size === 0
      ? {}
      : {
          syncs: Object.fromEntries(
            [...syncs.values()].map(({ name, manifest: declared }) => [
              name,
              declared,
            ])
          ),
        }),
    ...(events.size === 0
      ? {}
      : {
          events: Object.fromEntries(
            [...events.values()].map(({ name, manifest: declared }) => [
              name,
              declared,
            ])
          ),
        }),
    ...(addresses === undefined
      ? {}
      : { addresses: { routes: [...addresses.routes] } }),
  }));

  const syncOf = ({ name }: JsonObject): Sync | undefined =>
    typeof name === "string" ? syncs.get(name) : undefined;

  // A connector that declares no events doesn't serve the extension.
  const capabilities = {
    tools: { listChanged: false },
    ...(events.size === 0 ? {} : { extensions: { [eventsExtension]: {} } }),
  };

  /** The methods `respondToEvents` answers. */
  const eventMethods = new Set([
    eventsListMethod,
    eventsPollMethod,
    placesMethod,
  ]);

  /**
   * Answers `events/list` and `events/poll` (SEP-3415), and a declared
   * sync's places (`placesMethod`).
   */
  const respondToEvents = async (
    id: Id,
    method: string,
    params: JsonObject
  ): Promise<Response> => {
    if (events.size === 0) {
      return refusal(id, methodNotFound, "No such method");
    }
    if (method === eventsListMethod) {
      // Every event in one page: a connector declares few.
      return answer(id, {
        resultType: "complete",
        events: [...events.values()].map(({ description }) => description),
      });
    }
    // Names match exactly, as a tool's do.
    const { name } = params;
    const found = typeof name === "string" ? events.get(name) : undefined;
    if (found === undefined) {
      return refusal(id, eventErrorCodes.notFound, "No such event");
    }
    const polled =
      method === placesMethod
        ? await found.places(params)
        : await found.poll(params);
    if ("result" in polled) {
      return answer(id, polled.result);
    }
    const { code, message, data } = polled.error;
    return refusal(id, code, message, data);
  };

  /** Answers `syncPlacesMethod`: a native sync's places. */
  const respondWithPlaces = async (
    id: Id,
    params: JsonObject
  ): Promise<Response> => {
    const found = syncOf(params);
    if (found === undefined || found.manifest.places === "own") {
      return refusal(id, invalidParams, "No such sync with places");
    }
    return answer(id, await found.places(params));
  };

  /** Answers `syncContentMethod`: a sync of Brain items' content. */
  const respondWithContent = async (
    id: Id,
    params: JsonObject
  ): Promise<Response> => {
    const { name } = params;
    const content =
      typeof name === "string" ? events.get(name)?.content : undefined;
    if (content === undefined) {
      return refusal(id, eventErrorCodes.notFound, "No such sync of content");
    }
    const read = await content(params);
    if ("result" in read) {
      return answer(id, read.result);
    }
    const { code, message, data } = read.error;
    return refusal(id, code, message, data);
  };

  /** Answers `declarationMethod` with what it declares, if it is declared. */
  const respondWithShapes = (id: Id): Response =>
    shapes === undefined
      ? refusal(id, methodNotFound, "No declaration")
      : answer(id, shapes());

  /** Answers `accountAddressesMethod` with the sign-in's reader's read. */
  const respondWithAddresses = async (id: Id): Promise<Response> => {
    if (addresses === undefined) {
      return refusal(id, methodNotFound, "No reader of addresses");
    }
    try {
      return answer(id, await addresses.read());
    } catch (error) {
      // Never what the vendor said: its answer may name addresses. Only
      // its reason, a code, for connect's log of the failure.
      const reason =
        error instanceof ToolError ? providerReasonIn(error) : undefined;
      return refusal(
        id,
        internalError,
        "The addresses couldn't be read",
        reason === undefined ? undefined : { reason }
      );
    }
  };

  const respond = async (
    id: Id,
    method: string,
    params: JsonObject
  ): Promise<Response> => {
    if (eventMethods.has(method)) {
      return await respondToEvents(id, method, params);
    }
    switch (method) {
      case "initialize": {
        return answer(id, {
          protocolVersion: mcpProtocolVersion,
          capabilities,
          serverInfo: { name: base.name, version: "1.0.0" },
        });
      }
      case "ping": {
        return answer(id, {});
      }
      case "tools/list": {
        return answer(id, {
          tools: [...tools.values()].map(({ description }) => description),
        });
      }
      case "tools/call": {
        const { name, arguments: args = {}, _meta: meta } = params;
        // Names match exactly: no case folding, no normalising.
        const tool =
          typeof name === "string" &&
          isOptionalRecord(args) &&
          isOptionalRecord(meta)
            ? tools.get(name)
            : undefined;
        if (tool === undefined) {
          return refusal(id, invalidParams, "No such tool");
        }
        return answer(id, await tool.call(args, meta));
      }
      case syncMethod: {
        // The sync checks the rest of what it is asked, and fails a request
        // it can't take (sync.ts).
        const found = syncOf(params);
        if (found === undefined) {
          return refusal(id, invalidParams, "No such sync");
        }
        return answer(id, await found.call(params));
      }
      case manifestMethod: {
        return answer(id, manifest());
      }
      case declarationMethod: {
        return respondWithShapes(id);
      }
      case accountAddressesMethod: {
        return await respondWithAddresses(id);
      }
      case syncContentMethod: {
        return await respondWithContent(id, params);
      }
      case syncPlacesMethod: {
        return await respondWithPlaces(id, params);
      }
      default: {
        return refusal(id, methodNotFound, "No such method");
      }
    }
  };

  return {
    get manifest() {
      return manifest();
    },
    fetch: async (request) => {
      if (request.method !== "POST") {
        return new Response(null, { status: 405 });
      }
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return refusal(null, parseError, "Not JSON");
      }
      const message = requestOf(body);
      if (message === undefined) {
        return refusal(null, invalidRequest, "Not a JSON-RPC request");
      }
      const { id, method, params } = message;
      // A notification (no ID) gets no answer.
      if (id === undefined) {
        return new Response(null, { status: 202 });
      }
      return await respond(id, method, params);
    },
  };
};
