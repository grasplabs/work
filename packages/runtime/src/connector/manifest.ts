import { auditIdentifierMaxLength } from "@grasp-os/shared/audit";
import {
  actionShowsSchema,
  appProviderSchema,
  catalogGroups,
  clientConnectorIdSchema,
  connectorKeyHeaderSchema,
  connectorTitleSchema,
  connectorToolNameSchema,
  connectorUrlMaxLength,
  toolReachSchema,
  urlConnectorIdSchema,
} from "@grasp-os/shared/connect";
import { attachmentsProperty } from "@grasp-os/shared/connector-attachments";
import { isRecord } from "@grasp-os/shared/json";
import { permissionActionSchema } from "@grasp-os/shared/permissions";
import { syncFeedSchema } from "@grasp-os/shared/sync";
import { syncItemLimits } from "@grasp-os/shared/sync-limits";
import { z } from "zod";

import { isBatchSegment } from "../common/value-formats.ts";
import { isClosed } from "./closed-schema.ts";
import { dnsLabel, hostPattern, hostTemplateOf } from "./hosts.ts";
import { httpProblem, httpDescriptorLimit } from "./http.ts";
import {
  contentItemParameter,
  freeRouteIssue,
  itemIdPartNames,
  itemIdTemplatesIssue,
  droppedEventsMetaKey,
  droppedIdsMetaKey,
  httpMethods,
  isEventTimestamp,
  maxEventCursorBytes,
  maxEventDataBytes,
  maxEventIdLength,
  maxPollEvents,
  maxProvenanceItems,
  ownRouteProblem,
  parameterSegment,
  pathParameters,
  readAs,
  routesOverlap,
  utf8Bytes,
} from "./protocol.ts";
import type { syncModes } from "./protocol.ts";
import {
  atIssuersHost,
  authorizationParamsSchema,
  endpointHost,
  issuerUrlSchema,
  plainEndpointSchema,
  scopeListSchema,
  signInSchema,
} from "./sign-in.ts";
import { declarationProblem, isDeliveringPath } from "./tool-rules.ts";

// A native connector's manifest: what connect knows of it without running
// it. Connect's build reads it from the connector's module and ships it
// next to the module's code, so connect decides by the manifest alone which
// provider's token a call gets, and where that call may go (threat model
// R9, Q11): the connector's code can't widen either.

/**
 * Longest description of a tool or an event: a model is given every one it
 * may choose among, so none may take its context for itself.
 */
export const descriptionMaxLength = 2000;

/** How a caller wants a file's content (`readAs`). */
export const readAsSchema = z.enum(readAs);

/**
 * How connect may recover a call of an action once its outcome is unknown
 * (spec 14.3): `none`, it stays unknown; `repeat`, it is sent again under
 * the same effect key, because it can't take effect twice (the provider
 * keeps the key, or the write sets a state); `find`, the tool looks its
 * effect up by the key first (`findMetaKey`). A read-only action is
 * always `none`: it has no effect to recover.
 */
export const recoveryModes = ["none", "repeat", "find"] as const;
export type RecoveryMode = (typeof recoveryModes)[number];

/** The IDs of the resources a call read, as a tool reports them. */
export const provenanceSchema = z
  .array(z.string().min(1).max(auditIdentifierMaxLength))
  .max(maxProvenanceItems);

/** A path segment an action names as it is, such as `v1.0` or `$value`. */
const literalSegment = /^[\w.~$:@()'-]+$/u;

/** Whether `path` is a path template: `/` and one or more segments. */
const isPathTemplate = (path: string): boolean => {
  const [empty, ...segments] = path.split("/");
  return (
    empty === "" &&
    segments.length > 0 &&
    segments.every((segment) => {
      const parameter = parameterSegment.exec(segment);
      // A parameter's literal text is never a batch endpoint's either.
      return parameter === null
        ? literalSegment.test(segment) &&
            segment !== "." &&
            segment !== ".." &&
            !isBatchSegment(segment)
        : !isBatchSegment(parameter.groups?.prefix ?? "");
    })
  );
};

/** A host a connector declares: fixed (`hostPattern`), or a template. */
export const declaredHostSchema = z
  .string()
  .max(253)
  .refine(
    (host) =>
      (hostPattern.test(host) && !host.endsWith(".invalid")) ||
      hostTemplateOf(host) !== undefined,
    "Not a host, or a host template: {name}.<host> or {name}"
  );

/** A host a connector may reach (`hostPattern`). */
export const hostSchema = z.string().regex(hostPattern);

/**
 * Hosts a redirect may lead to, as `*.<host>`: the `*` stands for exactly
 * one DNS label, such as a tenant's `contoso` in
 * `contoso.files.example`.
 */
const redirectHostSchema = z
  .string()
  .refine(
    (pattern) => pattern.startsWith("*.") && hostPattern.test(pattern.slice(2)),
    "Not a redirect host: *.<host>"
  );

/** Whether `hostname` (lowercase, as a URL has it) is one `pattern` allows. */
export const redirectHostMatches = (
  pattern: string,
  hostname: string
): boolean => {
  const base = `.${pattern.slice(2)}`;
  return (
    pattern.startsWith("*.") &&
    hostname.endsWith(base) &&
    dnsLabel.test(hostname.slice(0, -base.length))
  );
};

/**
 * One request an action may send: its method, host and path, where a
 * `{name}` segment stands for any one segment. A `{name}` segment named
 * after the action's resource property holds the resource a call's
 * capability names. The query string and the body are the action's own.
 *
 * A GET may name `redirects`: the hosts connect's egress follows one
 * redirect of its answer to, itself, without the token or any of the
 * connector's headers, and never a second one. That is how a download
 * works where the provider answers with a redirect to a pre-authenticated
 * URL on its storage hosts, another host than its API's. Every other
 * redirect is refused.
 */
export const routeSchema = z
  .strictObject({
    method: z.enum(httpMethods),
    host: declaredHostSchema,
    path: z.string().max(512).refine(isPathTemplate, "Not a path template"),
    redirects: z.array(redirectHostSchema).min(1).max(4).optional(),
  })
  .refine(
    ({ method, redirects }) => redirects === undefined || method === "GET",
    "Only a GET may follow a redirect"
  );
export type Route = z.infer<typeof routeSchema>;

/**
 * A route that only reads, a GET or a HEAD: what a content read sends by
 * its own routes, which connect's egress binds to the items it reads
 * (its `joint`). Its one-write rule counts no request of them.
 */
export const readRouteSchema = routeSchema.refine(
  ({ method }) => method === "GET" || method === "HEAD",
  "A content read's own routes are GETs and HEADs"
);

/** Most requests one action may declare. */
const maxRoutes = 32;

/**
 * How a call of an action reads to the person asked to confirm it: a
 * title, and the input properties that matter, each under a label. The
 * person is shown each property's value exactly as the call holds it,
 * never a summary of it, and is told when the call's input holds more than
 * these show.
 */
const actionDescribeSchema = z.strictObject({
  title: z.string().min(1).max(120),
  fields: z
    .array(
      z.strictObject({
        label: z.string().min(1).max(64),
        /** The input property whose value it shows. */
        input: z.string().min(1).max(128),
      })
    )
    .min(1)
    .max(32),
  /**
   * What the call makes, when it makes something a person knows by its
   * look, and where its input holds each value (`ActionShows`): its card
   * shows it as that thing.
   */
  shows: actionShowsSchema.optional(),
});
export type ActionDescribe = z.infer<typeof actionDescribeSchema>;

/**
 * Whether `path` reaches a text in what the JSON Schema `node` allows,
 * through any list, as a card reads it (`ActionShows`), in one branch of
 * each union at least. A text is a string, or one fixed string (`const`,
 * as `jsonSchemaOf` writes a literal).
 */
const reachesText = (node: unknown, path: readonly string[]): boolean => {
  if (!isRecord(node)) {
    return false;
  }
  const branches = [node.anyOf, node.oneOf].flatMap((each): unknown[] =>
    Array.isArray(each) ? each : []
  );
  if (branches.some((branch) => reachesText(branch, path))) {
    return true;
  }
  if (node.items !== undefined) {
    return reachesText(node.items, path);
  }
  const [name, ...rest] = path;
  if (name === undefined) {
    return (
      typeof node.const === "string" ||
      (Array.isArray(node.type)
        ? node.type.includes("string")
        : node.type === "string")
    );
  }
  return (
    isRecord(node.properties) &&
    Object.hasOwn(node.properties, name) &&
    reachesText(node.properties[name], rest)
  );
};

/** A JSON Schema of a tool's input or output, as plain JSON data. */
const jsonSchemaObject = z.record(z.string(), z.json());

/**
 * What connect knows of one action (tool) before running it, and decides
 * by before it reads a token: whether it is read-only, whom it reaches,
 * the input property that selects its resource, its input properties, and
 * the only requests it may send. And how a held call of it is shown
 * (`describe`), if the tool says.
 */
const actionManifestSchema = z
  .strictObject({
    // Only data crosses to the platform's GET runner. The authority (host,
    // method, path and resource) always comes from the approved action.
    http: z
      .strictObject({
        input: z.string().max(httpDescriptorLimit),
        output: z.string().max(httpDescriptorLimit),
        query: z.array(z.string().min(1).max(128)).max(128),
        page: z
          .strictObject({
            items: z.string().min(1).max(128),
            next: z.string().min(1).max(128),
          })
          .optional(),
        idField: z.string().min(1).max(128).optional(),
      })
      .optional(),
    /** What it does, as the tool says: what the chat's agent searches. */
    description: z.string().max(descriptionMaxLength),
    routes: z.array(routeSchema).max(maxRoutes),
    readOnly: z.boolean(),
    /**
     * Whom it reaches (`toolReaches`), which with `readOnly` makes its class
     * (`toolClassOf`). Required: a tool that doesn't say has no class, and a
     * manifest holding one is refused, by the build and by connect.
     */
    reach: toolReachSchema,
    /** How a call of unknown outcome may be recovered (`recoveryModes`). */
    recovery: z.enum(recoveryModes),
    resource: z
      .string()
      .regex(/^[A-Za-z_]\w*$/u)
      .nullable(),
    input: z.array(z.string().min(1).max(128)).max(128),
    describe: actionDescribeSchema.optional(),
    /**
     * It reads a file and answers its content (`contentAs`), which a
     * workflow action may ask core to keep as a file of its run (GRA-886).
     */
    answersFile: z.literal(true).optional(),
    /**
     * It reads one item and answers its content, naming exactly that item in
     * its provenance: what core keeps as a source in the Brain (GRA-1730).
     */
    answersItem: z.literal(true).optional(),
    /**
     * It attaches files (GRA-887): its input has an `attachments` property
     * naming each by digest, and its bytes come beside the input
     * (`attachmentsMetaKey`). In its generated contract the property names
     * run files by ID instead, which a workflow's action gives and core
     * turns into the digests and bytes. Only a write takes files.
     */
    takesFiles: z.literal(true).optional(),
    /**
     * Each call of it spends the company's money at the vendor, whether or
     * not it changes anything there (a data provider's search). It keeps its
     * class, and asks first: nobody can let it run unasked, and the chat's
     * agent is held on every call of it (`isPaid`).
     */
    paid: z.literal(true).optional(),
    /**
     * It reads or changes email (`true`), or mails someone: a write whose
     * `recipients` input properties hold the addresses it mails. Mail tools
     * are held by the platform's mail rules: a chat's agent reaches only its
     * person's own mailbox or one pointed at for them (a mail tool's
     * resource is its mailbox), a card says the turn read mail, and a run's
     * mail is stamped with its recipients (core's workflows/mail-stamps.ts).
     */
    mail: z
      .union([
        z.literal(true),
        z.strictObject({
          recipients: z
            .array(z.string().regex(/^[A-Za-z_]\w*$/u))
            .min(1)
            .max(16),
        }),
      ])
      .optional(),
    /**
     * Its input and its output, as the JSON Schemas the connector's own
     * schemas make: the generated contract an App's resource binding is
     * checked against (spec 12), in both directions. Data only: connect
     * never runs anything from them.
     */
    contract: z.strictObject({
      input: jsonSchemaObject,
      output: jsonSchemaObject,
    }),
  })
  .refine(
    ({ http, readOnly, routes, takesFiles, recovery }) =>
      http === undefined ||
      (readOnly &&
        routes.length === 1 &&
        routes[0]?.method === "GET" &&
        !takesFiles &&
        recovery === "none"),
    "An HTTP read declares exactly one GET and no write"
  );
export type ActionManifest = z.infer<typeof actionManifestSchema>;

/** Most hosts one connector may reach. */
const maxHosts = 16;

/**
 * A connector's name: its package's, and its app's slug; or the ID of
 * one made from a URL, which the source generated for it names it by
 * (`urlConnectorIdSchema`), or of one a client built in Grasp
 * (`clientConnectorIdSchema`). A release's connector takes neither form
 * (connect's build.ts).
 */
export const connectorNameSchema = z.union([
  z.string().regex(/^[a-z][a-z0-9-]{0,62}$/u),
  urlConnectorIdSchema,
  clientConnectorIdSchema,
]);

/**
 * An event's name, as `events/list` names it and a poll asks for it:
 * lowercase words joined by `.`, `_` or `-`, such as `deal.won`; never a
 * name every object has (`constructor`), which a lookup in a plain object
 * would find where no event is.
 */
export const eventNameSchema = z
  .string()
  .max(64)
  .regex(/^[a-z][a-z\d]*(?:[._-][a-z\d]+)*$/u)
  .refine((name) => !(name in Object.prototype), "Not an event's name");

/**
 * Whether a JSON Schema of an object requires `property` as a string, as
 * a read action's resource must be in an event's arguments, and a sync's
 * record has its `id`.
 */
const requiresText = (
  schema: Readonly<Record<string, unknown>>,
  property: string
): boolean => {
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const declared = Object.hasOwn(properties, property)
    ? properties[property]
    : undefined;
  return (
    Array.isArray(schema.required) &&
    schema.required.includes(property) &&
    isRecord(declared) &&
    declared.type === "string"
  );
};

const listingRoutes = z.array(routeSchema).min(1).max(maxRoutes);

/**
 * How a declared sync's places are found, each read as a source of its
 * own (event.ts `SyncDeclaration.places`, `choices`): `listed`, places of
 * the connection's own account the sync lists itself (a mailbox's
 * folders); `picked`, places of a shared connection an admin picks from
 * those it offers (shared drives, document libraries). With `membership`,
 * only picks in the last complete listing may be read. Its `routes` are
 * the only requests a listing sends: reads, GETs and HEADs following no
 * redirect, never one that delivers to people. Nothing binds their path
 * parameters, so each takes any one segment; the connector's own checks
 * keep them off every request its sync reads a place with.
 */
export const placesManifestSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("listed"), routes: listingRoutes }),
    z.strictObject({
      kind: z.literal("picked"),
      routes: listingRoutes,
      membership: z.literal(true).optional(),
    }),
  ])
  .refine(
    ({ routes }) =>
      routes.every(
        ({ method, redirects }) =>
          (method === "GET" || method === "HEAD") && redirects === undefined
      ),
    "A listing of places only reads: its routes are GETs and HEADs, following no redirect"
  )
  .refine(
    ({ routes }) => !routes.some(({ path }) => isDeliveringPath(path)),
    "A sync runs on its own, so its listing's routes may not deliver to people"
  );
export type PlacesManifest = z.infer<typeof placesManifestSchema>;

/**
 * An event a connector declares (MCP's Events extension, SEP-3415), as
 * connect decides by it: what it says happened, the connector's read-only
 * action (tool) whose permission carries it, and its arguments and data
 * as JSON Schemas, data only. Only whoever may run that action hears the
 * event, as they could read what it says with it; a poll of it reaches
 * exactly the action's routes, and the connection's credential goes only
 * where a call of the action's would (`credentialHosts`). `input` names
 * its arguments (filters), among which the action's resource, if it has
 * one, so a permission held to one resource is held to it in a poll too.
 *
 * A sync (`sync: true`) is declared and decided by alike: its argument is
 * at most its place, the action's resource, and its payload is what each
 * record it reads is, which names the record by its required string `id`.
 * It may declare reads of its own (`routes`), GETs and HEADs on the
 * connector's hosts, naming no path parameter but the action's resource
 * (`ownRouteProblem`): a poll reaches the action's routes and those, and
 * its permission is still its action's. Where a route of the action names
 * its resource in the path, each names it too, so connect's egress holds
 * them to the place as it holds the action's. Where every route of the
 * action leaves it out (Google Drive takes a shared drive in the query),
 * one that leaves it out stays on the action's hosts, and the egress ties
 * it to neither the place nor the action's paths: the sync's own code
 * holds it to the place, and this manifest is what whoever reviews or
 * approves the connector relies on. Where the action has no resource,
 * they name no parameter, and nothing ties them to what the action reads:
 * they are any reads on the connector's hosts that this manifest shows
 * whoever reviews or approves the connector; but one may read under a GET
 * of the action's, that route's path and then fixed segments alone, on
 * its host, reaching by its parameters only fixed parts of what the
 * action reaches (`/items/{item}/permissions` under `/items/{item}`). A
 * sync with a place may say how its places are found (`places`), each then read as a
 * source of its own.
 */
export const eventManifestSchema = z
  .strictObject({
    description: z.string().min(1).max(descriptionMaxLength),
    action: permissionActionSchema,
    input: z.array(z.string().min(1).max(128)).max(128),
    contract: z
      .strictObject({ input: jsonSchemaObject, payload: jsonSchemaObject })
      .refine(
        ({ input, payload }) =>
          [input, payload].every(
            (schema) => schema.type === "object" && isClosed(schema)
          ),
        // As the event's definition is refused (event.ts): checked again here
        // for a manifest connect takes, however it was made.
        "An event's arguments and payload are closed object schemas: each names its properties and refuses any other, throughout"
      ),
    sync: z.literal(true).optional(),
    routes: z.array(routeSchema).max(maxRoutes).optional(),
    /**
     * A sync's records are the Brain's items (event.ts `brainItem`): who
     * may read each is the connector's word, so only a release's
     * connector carries them (`connectorManifestSchema`).
     */
    record: z.literal("brainItem").optional(),
    confirmEmpty: z.literal(true).optional(),
    /**
     * A sync of Brain items answers its records' content
     * (`syncContentMethod`), sending its read action's routes, its own,
     * and these: GETs and HEADs, a GET maybe following a redirect, each
     * naming no path parameter but `{item}` and an ID's parts, which
     * connect's egress holds together to one ID asked for, the action's
     * resource, and its free parameter, last, under bound ones.
     */
    content: z
      .strictObject({
        routes: z
          .array(routeSchema)
          .max(maxRoutes)
          .refine(
            (routes) =>
              routes.every(
                ({ method, path }) =>
                  (method === "GET" || method === "HEAD") &&
                  !isDeliveringPath(path)
              ),
            "Content only reads: its routes are GETs and HEADs, delivering to nobody"
          ),
        /** The shapes its item IDs come in (event.ts `ContentDeclaration`). */
        itemId: z
          .array(z.string().min(1).max(256))
          .min(1)
          .optional()
          .superRefine((templates, context) => {
            const issue = itemIdTemplatesIssue(templates ?? []);
            if (issue !== undefined) {
              context.addIssue({ code: "custom", message: issue });
            }
          }),
        /** Its free parameter (event.ts `ContentDeclaration`). */
        free: z
          .string()
          .regex(/^[A-Za-z_]\w*$/u)
          .optional(),
      })
      .optional(),
    places: placesManifestSchema.optional(),
  })
  .refine(
    ({ sync, record }) => record === undefined || sync === true,
    "Only a sync carries Brain items"
  )
  .refine(
    ({ record, confirmEmpty }) =>
      confirmEmpty === undefined || record === "brainItem",
    "Only a sync of Brain items can confirm empty listings"
  )
  .refine(
    ({ record, content }) => content === undefined || record === "brainItem",
    "Only a sync of Brain items answers content"
  )
  .refine(
    ({ sync, places }) => places === undefined || sync === true,
    "Only a sync lists places"
  )
  .refine(
    ({ sync, contract }) =>
      sync !== true || requiresText(contract.payload, "id"),
    "A sync's record has a required string `id`"
  )
  .refine(
    ({ sync, routes }) => routes === undefined || sync === true,
    "Only a sync declares routes of its own: an event reads its action's"
  )
  .refine(
    ({ routes = [] }) =>
      routes.every(
        ({ method, redirects }) =>
          (method === "GET" || method === "HEAD") && redirects === undefined
      ),
    "A sync only reads: its own routes are GETs and HEADs, following no redirect"
  )
  .refine(
    ({ routes = [] }) => !routes.some(({ path }) => isDeliveringPath(path)),
    "A sync runs on its own, so its routes may not deliver to people"
  );
export type EventManifest = z.infer<typeof eventManifestSchema>;

/** Whether any of `events` is a sync of Brain items. */
const carriesBrainItems = (
  events: Readonly<Record<string, EventManifest>>
): boolean =>
  Object.values(events).some(({ record }) => record === "brainItem");

/** An event's cursor, opaque: at most `maxEventCursorBytes`. */
const eventCursorSchema = z
  .string()
  .min(1)
  .refine((cursor) => cursor.isWellFormed(), "Not well-formed text")
  .refine(
    (cursor) => utf8Bytes(cursor) <= maxEventCursorBytes,
    `At most ${maxEventCursorBytes} bytes`
  );

/**
 * What a connector answers to `events/poll`, as connect takes it: never
 * the isolate's word for it. At most `maxPollEvents` events, each with
 * its ID (its record's version in it), the polled event's name, when it
 * happened and its data, an object of at most `maxEventDataBytes` of
 * JSON; and where the next poll goes on from, which a connector always
 * names (none of Grasp's events is without replay). `hasMore` asks to be
 * polled again at once, which connect does at its next sync.
 *
 * Beyond this schema, connect checks (its declared-events.ts) that each
 * event's `name` is the one it polled, and that a poll from a null cursor
 * answered no events, `hasMore` or `truncated` (no backfill). It looks an
 * event up by name with `Object.hasOwn`, never as a plain object's key.
 * `truncated: true` may come with events: those after the skip, which it
 * passes on, recording the gap. Each event's `data` is checked against
 * the payload the event declares by the connector's own server
 * (event.ts), not again by connect. That server leaves out an occurrence
 * that isn't what its event declares, alone, and says in `_meta` how many
 * it left out (`droppedEventsMetaKey`), always: no more than the poll
 * answered with those it kept, which connect records.
 */
export const eventPollResultSchema = z
  .strictObject({
    resultType: z.literal("complete"),
    events: z
      .array(
        z.strictObject({
          eventId: z.string().min(1).max(maxEventIdLength),
          name: eventNameSchema,
          timestamp: z
            .string()
            .refine(isEventTimestamp, "Not an RFC 3339 time"),
          data: z
            .record(z.string(), z.json())
            .refine(
              (data) => utf8Bytes(JSON.stringify(data)) <= maxEventDataBytes,
              `At most ${maxEventDataBytes} bytes of JSON`
            ),
        })
      )
      .max(maxPollEvents),
    cursor: eventCursorSchema,
    hasMore: z.boolean(),
    truncated: z.boolean(),
    _meta: z.strictObject({
      [droppedEventsMetaKey]: z.number().int().nonnegative(),
    }),
  })
  .refine(
    (result) =>
      result.events.length + result._meta[droppedEventsMetaKey] <=
      maxPollEvents,
    `At most ${maxPollEvents} events, those left out with those kept`
  );
export type EventPollResult = z.infer<typeof eventPollResultSchema>;

/** A record's ID, as a sync's page names it: the vendor's own. */
const recordIdSchema = z
  .string()
  .min(1)
  .max(syncItemLimits.idLength)
  .refine((id) => id.isWellFormed(), "Not well-formed text");

/** A page of a sync, as `syncPollResultSchemaOf` takes one from any poll. */
const syncPageSchema = z
  .strictObject({
    resultType: z.literal("complete"),
    records: z
      .array(
        z
          .record(z.string(), z.json())
          .refine(
            (record) => recordIdSchema.safeParse(record.id).success,
            "Each record names its `id`"
          )
          .refine(
            (record) => utf8Bytes(JSON.stringify(record)) <= maxEventDataBytes,
            `At most ${maxEventDataBytes} bytes of JSON`
          )
      )
      .max(maxPollEvents),
    deleted: z.array(recordIdSchema).max(maxPollEvents),
    cursor: eventCursorSchema,
    hasMore: z.boolean(),
    _meta: z.strictObject({
      [droppedEventsMetaKey]: z.number().int().nonnegative(),
      [droppedIdsMetaKey]: z.array(recordIdSchema).max(maxPollEvents),
    }),
  })
  .refine(({ records, deleted, _meta }) => {
    const ids = [
      ...records.map(({ id }) => id),
      ...deleted,
      ..._meta[droppedIdsMetaKey],
    ];
    return new Set(ids).size === ids.length;
  }, "Each record's ID once in a page: answered, deleted or left out")
  .refine(
    ({ _meta }) =>
      _meta[droppedEventsMetaKey] >= _meta[droppedIdsMetaKey].length,
    "Every record named as left out is counted"
  )
  .refine(
    (result) =>
      result.records.length +
        result.deleted.length +
        result._meta[droppedEventsMetaKey] <=
      2 * maxPollEvents,
    `At most ${maxPollEvents} records and as many deleted IDs, those left out with those kept`
  );

/**
 * What a connector answers to `events/poll` of a sync (`sync: true`) in
 * `mode` from `cursor`, as connect takes it. At most `maxPollEvents`
 * records, each an object with its `id`, of at most `maxEventDataBytes`
 * of JSON; at most as many IDs of records gone (only explicit refusals
 * for Brain items in a listing, as the manifest allows); the
 * checkpoint the next poll goes on from, as its `cursor`, which with
 * `hasMore` is another than `cursor`; how many records the connector's
 * server left out (`droppedEventsMetaKey`), and the IDs of those it could
 * name (`droppedIdsMetaKey`). Each ID once in all, as a page says one
 * thing of each record.
 *
 * This checks a page's shape, its IDs and its sizes, never the isolate's
 * word for them. Each record was checked against the record the sync
 * declares only inside the isolate (event.ts), which connect doesn't
 * trust: whoever keeps the records (GRA-2451) checks each against the
 * sync's declared record (its manifest's `contract.payload`) before the
 * Brain keeps it.
 *
 * What the reader does beyond applying a page is `isWhole`'s to say.
 * A failed poll whose error's `data.code` is `restart` says its
 * checkpoint can't be gone on from: the next poll is a listing from null.
 * The reader counts the restarts and backs off between them. A listing
 * whose page leads back to a checkpoint it already reached fails the
 * source, as the server can't tell (connect's sync-index.ts refuses such
 * a page). So does a second `restart` before a page of changes was read
 * since the first, as the checkpoint a listing ends with may expire
 * before it is read; the reader then starts over only hourly until
 * changes are read.
 */
export const syncPollResultSchemaOf = ({
  mode,
  cursor,
  record,
}: {
  mode: (typeof syncModes)[number];
  cursor: string | null;
  record?: EventManifest["record"];
}) =>
  syncPageSchema
    .refine(
      ({ deleted }) =>
        mode === "changes" || record === "brainItem" || deleted.length === 0,
      "Only a Brain listing can report explicit item refusals"
    )
    .refine(
      (result) => !result.hasMore || result.cursor !== cursor,
      "More comes from another checkpoint than the one polled"
    );
export type SyncPollResult = z.infer<typeof syncPageSchema>;

/**
 * Whether a sync's page, read in `mode`, said all it read, so its reader
 * need do nothing but apply it: keep its records, delete its deleted IDs,
 * and in a listing count its records and the IDs it names as left out
 * (`droppedIdsMetaKey`) as seen when the listing ends, so that end never
 * deletes them. One that didn't left records out (`droppedEventsMetaKey`,
 * `droppedIdsMetaKey`):
 *
 * - In a listing, a record named as left out is kept as the reader has
 *   it, never deleted, and that alone leaves the page whole. A page that
 *   left out more than it names left out one nobody can tell: the reader
 *   keeps "this listing left out a record it couldn't name" beside its
 *   checkpoint until the listing ends, and that end deletes nothing.
 * - In changes, any record left out, named or not, and any deleted entry
 *   that wasn't an ID, may leave the reader's records stale past the new
 *   checkpoint, which never reads that change again: the reader applies
 *   the page, keeps the named records as it has them, and schedules a new
 *   listing.
 */
export const isWhole = (
  page: SyncPollResult,
  mode: (typeof syncModes)[number]
): boolean =>
  mode === "listing"
    ? page._meta[droppedEventsMetaKey] === page._meta[droppedIdsMetaKey].length
    : page._meta[droppedEventsMetaKey] === 0;

/**
 * A vendor's sign-in pinned for Grasp's app or a company's, each URL as its
 * metadata names it, which connect compares exactly, and checked as a
 * native sign-in's are: on a DNS name, as written, with no credentials,
 * port, query or fragment. With no revocation endpoint pinned, one the
 * metadata names is never used. `invalidGrantErrors`: the vendor's own
 * error codes for a grant that is gone for good, where it answers one of
 * them rather than the standard's `invalid_grant`. `authorizationParams`:
 * parameters its authorization request adds to connect's own, held as a
 * native sign-in's are, and sent only there, whoever's client signs in:
 * only a built-in pins a sign-in, so only the release names them.
 */
const pinnedSignInSchema = z.strictObject({
  issuer: issuerUrlSchema,
  authorizationEndpoint: plainEndpointSchema,
  tokenEndpoint: plainEndpointSchema,
  revocationEndpoint: plainEndpointSchema.optional(),
  invalidGrantErrors: z
    .array(z.string().regex(/^[a-z0-9_]{1,64}$/u))
    .min(1)
    .optional(),
  authorizationParams: authorizationParamsSchema.optional(),
});

/**
 * Names a server's address never fixes, compared in lower case: those
 * signing in or the transport use themselves, or that would carry a
 * credential. A bearer token in the query (RFC 6750 §2.3), the parameters
 * of OAuth's and OpenID Connect's requests and answers (RFC 6749, 7009,
 * 7521, 7636, 8707, 9207), the session of MCP's transports, and an API
 * key's usual names.
 */
const reservedSettingNames: ReadonlySet<string> = new Set([
  "access_token",
  "api-key",
  "api_key",
  "apikey",
  "client_assertion",
  "client_assertion_type",
  "client_id",
  "client_secret",
  "code",
  "code_challenge",
  "code_challenge_method",
  "code_verifier",
  "error",
  "error_description",
  "error_uri",
  "grant_type",
  "id_token",
  "iss",
  "key",
  "mcp-session-id",
  "redirect_uri",
  "refresh_token",
  "resource",
  "response_mode",
  "response_type",
  "scope",
  "session-id",
  "session_id",
  "sessionid",
  "state",
  "token",
  "token_type_hint",
]);

/**
 * Settings a release fixes in its server's address (`McpManifest`'s
 * `query`): a few names, each with one value, every character one that
 * stands for itself in a URL's query (RFC 3986 §3.4), so neither can
 * end the pair, add another or leave the query.
 */
const addressSettingsSchema = z
  .record(
    z
      .string()
      .regex(/^[A-Za-z][\w.-]{0,63}$/u)
      .refine(
        (name) => !reservedSettingNames.has(name.toLowerCase()),
        "A setting can't be one signing in or the transport uses itself"
      ),
    z.string().regex(/^[\w.~,-]{1,256}$/u)
  )
  .refine((settings) => {
    const names = Object.keys(settings).map((name) => name.toLowerCase());
    return (
      names.length > 0 &&
      names.length <= 16 &&
      new Set(names).size === names.length
    );
  }, "From one to 16 settings, each name once, in any case");

/**
 * The address connect sends every request for `mcp`'s server to, and the
 * resource its sign-in is for (RFC 9728 §3.3, RFC 8707 §2): its URL, and
 * the settings its release fixes in the query, by name, as RFC 3986
 * writes them, which the URL parser writes as they are. Its URL alone
 * where it fixes none.
 */
export const mcpServerAddress = ({
  url,
  query,
}: {
  url: string;
  query?: Readonly<Record<string, string>> | undefined;
}): string =>
  query === undefined || Object.keys(query).length === 0
    ? url
    : `${url}?${Object.keys(query)
        .toSorted()
        .map((name) => `${name}=${query[name] ?? ""}`)
        .join("&")}`;

/**
 * A JSON pointer (RFC 6901) into a vendor's answer whose every token is a
 * name of letters, digits and `_`, so none needs escaping.
 */
const answerPointerSchema = z.string().regex(/^(?:\/\w{1,64}){1,8}$/u);

/** A value a vendor's answer holds at a pointer, as a release names it. */
const answerValueSchema = z.string().regex(/^[\w.-]{1,64}$/u);

/**
 * Whether an installed account is an organization or a person's own
 * account: the value each has at `at`; any other value there says neither.
 */
const accountKindSchema = z
  .strictObject({
    at: answerPointerSchema,
    organization: answerValueSchema,
    personal: answerValueSchema,
  })
  .refine(
    ({ organization, personal }) => organization !== personal,
    "An organization and a personal account have different values"
  );

/**
 * Whether Grasp's app reaches all of an account or only what was selected
 * there: the value each has at `at`; any other value there says neither.
 */
const accountReachSchema = z
  .strictObject({
    at: answerPointerSchema,
    all: answerValueSchema,
    selected: answerValueSchema,
  })
  .refine(
    ({ all, selected }) => all !== selected,
    "Reaching all and reaching what was selected have different values"
  );

/**
 * How the same answer lists the accounts Grasp's app is installed on
 * (`installationsSchema`'s `accounts`), each pointer but `at` read in
 * each item: `at`, the list; `name`, the account's name; `kind`, whether
 * it is an organization or a person's own account, by the value each has
 * there; `reach`, whether the app reaches all of it or only what was
 * selected; `suspended`, where a suspended installation says so, with
 * `true` or a time, and an installation that isn't with `null`, `false`
 * or nothing.
 */
const installedAccountsSchema = z.strictObject({
  at: answerPointerSchema,
  name: answerPointerSchema,
  kind: accountKindSchema.optional(),
  reach: accountReachSchema.optional(),
  suspended: answerPointerSchema.optional(),
});

/**
 * Where Grasp's own app at the vendor counts its installations that the
 * person who just signed in with it can reach (`McpManifest`'s
 * `installations`): connect GETs `url` with their token, and reads the
 * number at `count` (`answerPointerSchema`). Above zero, the app is
 * installed; any other answer is no count. `accounts`, where the same
 * answer lists them, says how to read which accounts it is installed on
 * (`installedAccountsSchema`), which a connection's page shows.
 */
const installationsSchema = z.strictObject({
  url: plainEndpointSchema,
  count: answerPointerSchema,
  accounts: installedAccountsSchema.optional(),
});

/**
 * The vendor's own MCP server a connector serves (`defineConnector`'s
 * `mcp`): its URL, as the URL parser writes it, with no credentials,
 * query or fragment; the settings its release fixes in its address
 * (`query`), which connect puts on every request to it
 * (`mcpServerAddress`) and nothing else adds, drops or changes: never
 * one made from a URL; how Grasp gets a client there; and where it sits.
 * `dcr`: the server registers it (RFC 7591, or a client metadata
 * document). `client`: an admin enters the client its vendor issued,
 * kept as the connector's state, never in its source. `grasp`: Grasp's
 * own app at the vendor, its secret the deployment's. `oauth` pins the
 * vendor's issuer, authorization, token and revocation endpoints, exactly
 * as its metadata names them: a client, Grasp's or a company's, is used
 * only there, and a server whose metadata names any other is refused
 * before anything is sent with it, so a server that names another host as
 * its sign-in never receives the client's secret. `grasp` always has it;
 * `client` wherever the vendor's endpoints are the same for every
 * company; no other does. `installations`, with `grasp` alone: where its
 * app's installations the person signing in can reach are counted, on
 * its issuer's host or a name under it (`installationsSchema`), so
 * connect sends them to the vendor's install page when there are none,
 * and, where it says how, which accounts it is installed on.
 * `{ header }`:
 * each person's key goes in that header. `network: "company"`: inside
 * the company's own network, reached through the deployment's company
 * network at its URL's origin alone, so plain http is taken there, and
 * only there; its sign-in can't be learned from the internet, so it
 * takes a key in a header. `paid`: its tools spend the company's money on
 * each call (an action's `paid`), `true` for every one, or every one
 * `except` those named, which cost nothing. Only the free ones are ever
 * named, so a tool the vendor adds or renames is paid until a release says
 * it isn't. `scopes`: what a sign-in there asks for, where its release
 * names it: those of them the server offers, never any other, and no
 * sign-in at all where it offers none of them (connect's `askedScopes`);
 * without it, what the server offers (its challenge's scopes, else every
 * one its metadata lists). Only a server signed in to with OAuth has it,
 * never one made from a URL.
 */
export const mcpManifestSchema = z
  .strictObject({
    url: z
      .url({ protocol: /^https?$/u })
      .max(connectorUrlMaxLength)
      .refine((url) => {
        const parsed = new URL(url);
        // Its origin and path alone: no credentials, query or fragment,
        // not even empty ones.
        return url === `${parsed.origin}${parsed.pathname}`;
      }, "Not a server URL: as the URL parser writes it, without credentials, query or fragment"),
    query: addressSettingsSchema.optional(),
    registration: z.union([
      z.literal("dcr"),
      z.literal("client"),
      z.literal("grasp"),
      z.strictObject({ header: connectorKeyHeaderSchema }),
    ]),
    oauth: pinnedSignInSchema.optional(),
    // Scope tokens (RFC 6749 §3.3), each once, at least one.
    scopes: scopeListSchema.min(1).optional(),
    installations: installationsSchema.optional(),
    network: z.literal("company").optional(),
    paid: z
      .union([
        z.literal(true),
        z.strictObject({
          except: z
            .array(connectorToolNameSchema)
            .min(1)
            .refine(
              (names) => new Set(names).size === names.length,
              "A tool that costs nothing is named once"
            ),
        }),
      ])
      .optional(),
  })
  .refine(
    ({ url, registration, network }) =>
      network === "company"
        ? typeof registration === "object"
        : new URL(url).protocol === "https:",
    'A server takes https, or plain http inside the company\'s network (`network: "company"`), where it takes a key in a header'
  )
  .refine(({ url, query }) => {
    const address = mcpServerAddress({ url, query });
    // Its URL's origin and path, its settings in the query alone.
    return (
      address.length <= connectorUrlMaxLength &&
      URL.parse(address)?.href === address
    );
  }, "Not a server address: its URL with its settings, as the URL parser writes it")
  .refine(
    ({ registration, oauth }) =>
      registration === "client" ||
      (registration === "grasp") === (oauth !== undefined),
    'A server signed in to with Grasp\'s app (`registration: "grasp"`) names its vendor\'s sign-in (`oauth`), one with a company\'s (`"client"`) may, and no other does'
  )
  .refine(
    ({ registration, scopes }) =>
      scopes === undefined || typeof registration !== "object",
    "Only a server signed in to with OAuth names the scopes its sign-in asks for: a key in a header has none"
  )
  .refine(
    ({ registration, oauth, installations }) =>
      installations === undefined ||
      (registration === "grasp" &&
        oauth !== undefined &&
        atIssuersHost(installations.url, oauth.issuer)),
    "Only a server signed in to with Grasp's app (`registration: \"grasp\"`) counts its installations (`installations`), on its issuer's host or a name under it"
  );
export type McpManifest = z.output<typeof mcpManifestSchema>;
export type McpManifestInput = z.input<typeof mcpManifestSchema>;

/**
 * How the catalog shows a release's connector: its group among Grasp's kinds
 * of app, its categories, and the products it reaches, by their own names,
 * which a routine naming one of them is in.
 */
const connectorCatalogSchema = z.strictObject({
  group: z.enum(catalogGroups),
  categories: z.array(z.string().min(1).max(128)).max(8).default([]),
  products: z.array(z.string().min(1).max(64)).max(16).default([]),
});
export type ConnectorCatalogInput = z.input<typeof connectorCatalogSchema>;

const manifestShape = z
  .strictObject({
    name: connectorNameSchema,
    /**
     * Its vendor's name, as people read it (`Tracker`): what the catalog
     * shows of a connector without a provider record to name it.
     */
    title: connectorTitleSchema.optional(),
    /** How the catalog shows it; none for one made from a URL. */
    catalog: connectorCatalogSchema.optional(),
    /**
     * Whose token or key a call gets: a connection with this provider's.
     * An app with its own record (a suite's among them: `isSuite`).
     */
    provider: z.union([
      appProviderSchema,
      urlConnectorIdSchema,
      clientConnectorIdSchema,
    ]),
    /**
     * An app's provider record: how a person signs in to it (sign-in.ts).
     * Required for a release app. Test fixtures can borrow a suite's
     * sign-in record (`recordlessConnectors`).
     */
    signIn: signInSchema.optional(),
    /** The OAuth scopes its actions need, all among those connect asks for. */
    scopes: z.array(z.string().min(1).max(256)).max(64),
    /**
     * Every host it may reach, exactly, or as a template (`filledHost`):
     * at least one, but none for a connector that serves its vendor's MCP
     * server (`mcp`).
     */
    hosts: z.array(declaredHostSchema).max(maxHosts),
    /**
     * Those of its hosts the connection's credential goes to: connect's
     * egress adds it to a request for one of these alone, and sends one
     * for any other host without it. None for one serving an MCP server.
     */
    credentialHosts: z.array(declaredHostSchema).max(maxHosts),
    /**
     * The vendor's own MCP server it serves: its tools are the server's,
     * as `tools/list` names them, and connect signs in there as the
     * server says (RFC 9728 and 8414) or with a person's key. Such a
     * connector has no hosts, sign-in, scopes, actions or events of its own.
     */
    mcp: mcpManifestSchema.optional(),
    /** Each action (tool) by name, and the only requests it may send. */
    actions: z.record(permissionActionSchema, actionManifestSchema),
    /**
     * Each event or sync by name, and the read action that carries it:
     * none for a connector that declares none.
     */
    events: z.record(eventNameSchema, eventManifestSchema).optional(),
    /**
     * How its OAuth sign-in reads the account's own mail addresses with
     * the token it just got (`accountAddressesMethod`): the only requests
     * it may send, reads on the hosts the credential goes to.
     */
    addresses: z
      .strictObject({
        routes: z
          .array(routeSchema)
          .min(1)
          .max(maxRoutes)
          .refine(
            (routes) => routes.every(({ method }) => method === "GET"),
            "Reading the account's addresses only reads: its routes are GETs"
          ),
      })
      .optional(),
  })
  .refine(
    ({ signIn, credentialHosts, addresses }) =>
      addresses === undefined ||
      (signIn?.kind === "oauth2" &&
        addresses.routes.every(({ host }) => credentialHosts.includes(host))),
    // It reads with the token: only an OAuth sign-in's, where it goes.
    "An OAuth sign-in reads the account's addresses, on hosts the credential goes to"
  )
  .refine(
    ({ addresses, actions }) =>
      addresses === undefined ||
      Object.values(actions).some(({ mail }) => mail !== undefined),
    // Core counts mail at them as the account's own mailbox and senders:
    // only a connector that reaches a mailbox says which they are.
    "Only a connector with a mail tool reads the account's addresses"
  )
  .refine(
    ({ mcp, hosts }) => mcp !== undefined || hosts.length > 0,
    "A connector reaches at least one host, or serves an MCP server"
  )
  .refine(
    ({ name, title, provider, signIn, mcp }) =>
      mcp === undefined
        ? !urlConnectorIdSchema.safeParse(name).success &&
          !urlConnectorIdSchema.safeParse(provider).success
        : provider === name &&
          (appProviderSchema.safeParse(name).success ||
            urlConnectorIdSchema.safeParse(name).success) &&
          signIn === undefined &&
          title !== undefined,
    // An MCP server's sign-in is its own, learned from it: the connection
    // is to the connector, by its name, which is never a reserved
    // provider's (nor, in a release, another connector's provider:
    // `shadowingConnectors`). A connector made from a URL is one of these,
    // by its ID, which no other connector takes as its name or its
    // provider. Whether a connector without a record has a suite's to run
    // on is the release's to say (`recordlessConnectors`).
    "A connector serving an MCP server carries no provider record, as its own provider by an app's name or a URL-made connector's ID, with its title"
  )
  .refine(
    ({ mcp, hosts, scopes, actions, events = {} }) =>
      mcp === undefined ||
      (hosts.length === 0 &&
        scopes.length === 0 &&
        Object.keys(actions).length === 0 &&
        Object.keys(events).length === 0),
    "A connector serving an MCP server has no hosts, scopes, actions or events of its own"
  )
  .refine(
    ({ name, provider, mcp, events = {} }) =>
      !carriesBrainItems(events) ||
      (mcp === undefined &&
        !urlConnectorIdSchema.safeParse(name).success &&
        !urlConnectorIdSchema.safeParse(provider).success),
    // Who may read an item is the connector's word, and the Brain shows
    // the item to them: only code Grasp reviewed and shipped says it.
    // What the manifest can tell is refused here, whatever made it; that a
    // connector is the release's is connect's to say, which reads a sync
    // of Brain items only of the release's own connectors
    // (declared-events.ts `declaredSyncOf`). Connector code a client
    // writes (GRA-1378) must be refused one before any of it is loaded.
    "Only a release's connector carries Brain items, never one made from a URL"
  )
  .refine(
    ({ signIn, events = {} }) =>
      !carriesBrainItems(events) ||
      ((signIn?.kind === "oauth2" || signIn?.kind === "api_key") &&
        signIn.ownReader !== undefined),
    // Else the connection's own account couldn't be told among its items'
    // readers, and nothing of it would be its owner's.
    "A connector carrying Brain items signs in with OAuth or a key that says how its own account is named among their readers (ownReader)"
  )
  .refine(
    ({ name, catalog }) =>
      catalog === undefined || !urlConnectorIdSchema.safeParse(name).success,
    // One made from a URL is what core generates from what an admin typed,
    // its name and its server alone (mcp-connectors.ts `addConnector`):
    // the catalog lists it by its title. A group, categories or products,
    // which a routine is matched to, are a release's to say.
    "A connector made from a URL has no catalog entry of its own"
  )
  .refine(
    ({ name, mcp }) =>
      mcp?.query === undefined || !urlConnectorIdSchema.safeParse(name).success,
    // An admin names a server by its URL alone, which has no query
    // (shared connect.ts): settings in a server's address are a
    // release's, never a company's.
    "A connector made from a URL fixes no settings in its server's address"
  )
  .refine(
    ({ name, mcp }) =>
      mcp?.scopes === undefined ||
      !urlConnectorIdSchema.safeParse(name).success,
    // What a sign-in may ask for is a release's to narrow, never a
    // company's: one made from a URL asks for what its server offers.
    "A connector made from a URL names no scopes for its sign-in"
  )
  .refine(
    ({ name, mcp }) =>
      mcp?.installations === undefined ||
      !urlConnectorIdSchema.safeParse(name).success,
    // Where a person's new token goes after signing in is a release's to
    // say, never a company's: a URL an admin typed would receive it.
    "A connector made from a URL counts no installations"
  )
  .refine(
    ({ name, title, provider, catalog, mcp }) =>
      (!clientConnectorIdSchema.safeParse(name).success &&
        !clientConnectorIdSchema.safeParse(provider).success) ||
      (provider === name &&
        title !== undefined &&
        catalog === undefined &&
        mcp === undefined),
    // A client's connector goes by the ID the platform made for it, as
    // its own provider: its connections are to it alone, and no other
    // connector takes that ID as its name or its provider. It is listed
    // by its title; a catalog entry is a release's to say.
    "A connector a client built is its own provider by its ID, with its title, and has no catalog entry or MCP server"
  )
  .refine(
    ({ signIn, scopes }) =>
      signIn === undefined ||
      (signIn.kind === "oauth2"
        ? scopes.every((scope) => signIn.scopes.includes(scope))
        : scopes.length === 0),
    "A connector's scopes are among those its record asks for; any other sign-in has none"
  )
  .refine(
    ({ mcp, credentialHosts }) =>
      (mcp === undefined) === credentialHosts.length > 0,
    "A connector's credential goes to at least one of its hosts, and one serving an MCP server has none"
  )
  .refine(
    ({ hosts, credentialHosts }) =>
      credentialHosts.every((host) => hosts.includes(host)),
    "The credential goes only to hosts of the connector's"
  )
  .refine(
    ({ signIn, credentialHosts }) =>
      signIn?.account === undefined ||
      typeof signIn.account === "string" ||
      credentialHosts.includes(endpointHost(signIn.account.url) ?? ""),
    // The lookup carries the token or key: only where the credential goes.
    "The account lookup goes to one of the hosts the credential goes to"
  )
  .refine(
    ({ signIn, credentialHosts }) =>
      signIn?.kind !== "login" ||
      credentialHosts.includes(endpointHost(signIn.request.url) ?? ""),
    // It carries the password: only where the session it answers goes.
    "The login goes to one of the hosts the credential goes to"
  )
  .refine(
    ({ signIn, credentialHosts }) =>
      signIn?.kind !== "fields" ||
      credentialHosts.includes(endpointHost(signIn.check.url) ?? ""),
    "The sign-in's check goes to one of the hosts the credential goes to"
  )
  .refine(
    ({ signIn, credentialHosts }) =>
      signIn?.kind !== "oauth2" ||
      signIn.idToken?.userinfo === undefined ||
      credentialHosts.includes(endpointHost(signIn.idToken.userinfo) ?? ""),
    // It carries the token, as the lookup does.
    "The userinfo endpoint is on one of the hosts the credential goes to"
  )
  .refine(
    ({ signIn, hosts }) =>
      hosts.every((host) => {
        const template = hostTemplateOf(host);
        return (
          template === undefined ||
          signIn?.kind === "api_key" ||
          signIn?.kind === "login" ||
          signIn?.kind === "fields" ||
          (signIn?.kind === "oauth2" &&
            template.suffix !== null &&
            Object.hasOwn(signIn.hostsFrom ?? {}, host))
        );
      }),
    // Given with the key or the fields when a connection signs in, or named by the token response under a fixed name: a whole host
    // only an admin types.
    "A host template is filled by a sign-in with a key or fields, or by the token response (hostsFrom) under a fixed name"
  )
  .refine(
    ({ hosts }) => {
      const names = hosts.flatMap((host) => hostTemplateOf(host)?.name ?? []);
      return new Set(names).size === names.length;
    },
    // A connection's hosts are told apart, and audited, by name.
    "Each host template has a name of its own"
  )
  .refine(
    ({ signIn, hosts }) =>
      signIn?.kind !== "oauth2" ||
      Object.keys(signIn.hostsFrom ?? {}).every(
        (host) => hosts.includes(host) && hostTemplateOf(host) !== undefined
      ),
    "hostsFrom names only the connector's host templates"
  )
  .refine(
    ({ hosts, actions, events = {} }) =>
      [
        ...Object.values(actions),
        ...Object.values(events),
        ...Object.values(events).flatMap(({ content }) => content ?? []),
        ...Object.values(events).flatMap(({ places }) => places ?? []),
      ].every(({ routes = [] }) =>
        routes.every(({ host }) => hosts.includes(host))
      ),
    "Every route's host must be one of the connector's hosts"
  )
  .refine(
    ({ actions, events = {} }) =>
      Object.values(events).every(
        ({ action, places }) =>
          places === undefined ||
          (Object.hasOwn(actions, action) && actions[action]?.resource !== null)
      ),
    // Each place is read as the action's resource, bound by connect's
    // egress: a sync without one has a single source, the whole of it.
    "A sync lists places only where it takes one, its read action's resource"
  )
  .refine(
    ({ actions, events = {} }) =>
      Object.values(events).every(({ action, routes = [], places }) => {
        const reads = [...(actions[action]?.routes ?? []), ...routes];
        return (places?.routes ?? []).every(
          (listed) => !reads.some((read) => routesOverlap(listed, read))
        );
      }),
    // Nothing binds a listing's path parameters, so connect's egress lets
    // each take any one segment: one that could match a request the sync
    // reads a place with would read inside any place.
    "A listing of places stays off what its sync reads with: none of its routes may reach a request its read action or the sync itself declares"
  )
  .refine(
    ({ events = {} }) =>
      Object.entries(events).every(
        ([name, { places }]) =>
          places === undefined || syncFeedSchema.safeParse(name).success
      ),
    // Connect and core key a listing and its picks by the sync's feed name.
    "A sync that lists places is named in lowercase letters, digits and dashes"
  )
  .refine(
    ({ actions }) =>
      Object.values(actions).every(
        ({ resource, input }) => resource === null || input.includes(resource)
      ),
    "An action's resource must be one of its input properties"
  )
  .refine(
    ({ actions, events = {} }) =>
      Object.values(events).every(({ action, input, contract }) => {
        const read = Object.hasOwn(actions, action)
          ? actions[action]
          : undefined;
        return (
          read?.readOnly === true &&
          (read.resource === null ||
            (input.includes(read.resource) &&
              requiresText(contract.input, read.resource)))
        );
      }),
    // Whoever may run the action hears the event, so it is one that only
    // reads, of the connector's own; and a permission held to one of its
    // resources holds every poll to it too, so no poll leaves it out.
    "An event is carried by one of the connector's own read-only actions, and requires that action's resource as an argument"
  )
  .refine(
    ({ actions, events = {} }) =>
      Object.values(events).every(
        ({ action }) =>
          !Object.hasOwn(actions, action) || actions[action]?.paid !== true
      ),
    // Polls run on their own, so nobody is there to be asked: they would
    // spend the company's money unasked, at every poll.
    "No event or sync is carried by a paid action: each call of one is asked for first, and a poll has nobody to ask"
  )
  .refine(
    ({ actions, events = {} }) =>
      Object.values(events).every(({ action, contract }) => {
        const read = Object.hasOwn(actions, action)
          ? actions[action]
          : undefined;
        const { required } = contract.input;
        return (
          read === undefined ||
          !Array.isArray(required) ||
          required.every((property) => property === read.resource)
        );
      }),
    // Connect sends a poll its read action's resource and nothing else, so
    // an event that required more could never be polled. One whose action
    // is missing is refused above.
    "An event requires no argument but its read action's resource: a poll is sent that alone"
  )
  .refine(
    ({ actions, events = {} }) =>
      Object.values(events).every(({ action, sync, input }) => {
        const read = Object.hasOwn(actions, action)
          ? actions[action]
          : undefined;
        return (
          read === undefined ||
          sync !== true ||
          input.every((each) => each === read.resource)
        );
      }),
    // A sync reads all of its place: no filter leaves records out of it.
    "A sync takes no argument but its place, its read action's resource"
  )
  .refine(
    ({ actions, events = {} }) =>
      Object.values(events).every(({ action, routes = [] }) => {
        const read = Object.hasOwn(actions, action)
          ? actions[action]
          : undefined;
        const held = {
          resource: read?.resource ?? null,
          routes: read?.routes ?? [],
        };
        return routes.every(
          (route) => ownRouteProblem(held, route) === undefined
        );
      }),
    // The egress binds that parameter to the place a poll is sent, as it
    // binds the action's, and nothing else (`ownRouteProblem`): a route
    // with another would reach anything there, and one without it, of an
    // action the egress holds to its resource by the path, would reach
    // past what the action can. An action that takes its resource
    // elsewhere (Google Drive's, in the query) is held to it by its own
    // code, and the sync's routes may leave it out on the action's hosts.
    // An action without a resource binds nothing: a route reads by a
    // parameter only under a GET of the action's, adding fixed segments,
    // so it reaches parts of what that route reaches and nothing else.
    "A sync's own routes name no path parameter but its read action's resource, and name it unless every route of that action leaves it out of the path; then they stay on that action's hosts. Where the action has no resource, a route names one only under a GET of the action's, on its host, adding fixed segments alone"
  )
  .refine(
    ({ actions, events = {} }) =>
      Object.values(events).every(({ action, content }) => {
        // Only content routes name `{item}`: an event without any may read
        // with an action whose resource is named so.
        if (content === undefined) {
          return true;
        }
        const resource = Object.hasOwn(actions, action)
          ? (actions[action]?.resource ?? null)
          : null;
        const parts = itemIdPartNames(content.itemId ?? []);
        const { free } = content;
        const bound = new Set([
          contentItemParameter,
          ...parts,
          ...(resource === null ? [] : [resource]),
          ...(free === undefined ? [] : [free]),
        ]);
        return (
          (resource === null ||
            ![contentItemParameter, ...parts].includes(resource)) &&
          content.routes.every(({ path }) => {
            const parameters = pathParameters(path);
            return (
              parameters.every((each) => bound.has(each)) &&
              (resource === null || parameters.length > 0)
            );
          })
        );
      }),
    // The egress binds `{item}` and an ID's parts to the IDs a content read
    // asks for, and the resource to the place: a route with another
    // parameter would reach anything there, and one of a place without
    // any of them anything in it.
    `Content routes name no path parameter but {${contentItemParameter}}, the parts of an item ID, their free parameter and their read action's resource, and one of them where it has a resource`
  )
  .refine(
    ({ actions, events = {} }) =>
      Object.values(events).every(({ action, content }) => {
        const free = content?.free;
        if (free === undefined) {
          return true;
        }
        const resource = Object.hasOwn(actions, action)
          ? (actions[action]?.resource ?? null)
          : null;
        const parts = itemIdPartNames(content?.itemId ?? []);
        return (
          ![contentItemParameter, ...parts, resource].includes(free) &&
          (content?.routes ?? []).every(
            ({ path }) => freeRouteIssue(path, free, parts) === undefined
          )
        );
      }),
    // The egress lets a free parameter take any value, so only where it
    // names a child of an item read: last, under that item's own bound
    // parameters (`freeRouteIssue`), never a name they bind.
    `A content route names its free parameter once, as its last segment, under {${contentItemParameter}} or an item ID's parts alone; and it is none of those, nor the read action's resource`
  )
  .refine(
    ({ actions, events = {} }) =>
      Object.values(events).every(({ action, routes = [], content }) => {
        const reads = [...(actions[action]?.routes ?? []), ...routes];
        return (content?.routes ?? []).every(
          (route) => !reads.some((read) => routesOverlap(route, read))
        );
      }),
    // Connect's egress tries the read action's routes and the sync's own
    // first: a request one of them could match goes by it, without the
    // content route's binding or redirects.
    "A content route overlaps none of its read action's routes or its sync's own"
  )
  .refine(
    ({ actions }) =>
      Object.values(actions).every(
        ({ describe, input }) =>
          describe === undefined ||
          (describe.fields.every((field) => input.includes(field.input)) &&
            new Set(describe.fields.map((field) => field.input)).size ===
              describe.fields.length)
      ),
    "An action describes only its own input properties, each once"
  )
  .refine(
    ({ actions }) =>
      Object.values(actions).every(({ describe, contract }) =>
        Object.values(describe?.shows ?? {}).every(
          (path) =>
            typeof path === "string" || reachesText(contract.input, path)
        )
      ),
    "An action shows only texts its own input holds"
  )
  .refine(
    ({ actions }) =>
      Object.values(actions).every(
        ({ answersFile, readOnly }) => answersFile !== true || readOnly
      ),
    "Only a read-only action answers a file"
  )
  .refine(
    ({ actions }) =>
      Object.values(actions).every(
        ({ answersItem, readOnly }) => answersItem !== true || readOnly
      ),
    "Only a read-only action answers an item"
  )
  .refine(
    ({ actions }) =>
      Object.values(actions).every(
        ({ takesFiles, readOnly, input }) =>
          takesFiles !== true ||
          (!readOnly && input.includes(attachmentsProperty))
      ),
    "Only a write takes files, as its `attachments` input property"
  )
  .refine(
    ({ actions }) =>
      Object.values(actions).every(
        ({ mail, readOnly, input }) =>
          typeof mail !== "object" ||
          (!readOnly &&
            mail.recipients.every((recipient) => input.includes(recipient)))
      ),
    "Only a write mails someone, at its own input properties"
  )
  .refine(
    ({ actions }) =>
      Object.values(actions).every(
        ({ readOnly, recovery, routes }) =>
          (!readOnly || recovery === "none") &&
          (recovery !== "find" || routes.some(({ method }) => method === "GET"))
      ),
    // Nothing to recover of a read; and a lookup reads, through the egress,
    // on one of the action's own routes.
    "A read-only action recovers nothing, and one that finds its effect declares the GET it finds it by"
  )
  .refine(
    ({ actions }) =>
      Object.values(actions).every(
        ({ routes }) =>
          routes.filter(({ method }) => method !== "GET" && method !== "HEAD")
            .length <= 1
      ),
    // A tool writes at most once, as its last request, so a provider's
    // "nothing done" (429) for the call holds for all of it (R7): a tool
    // with two write routes could have written with the first.
    "An action may declare at most one write (a method other than GET or HEAD)"
  );

const checkedManifest = (plans: "all" | "on_use") =>
  manifestShape.superRefine(({ actions }, context) => {
    // Its class is what it declares, so the declaration may claim no less
    // than the rules find (GRA-2346): checked wherever a manifest is read,
    // at build and when connect loads it.
    for (const [name, action] of Object.entries(actions)) {
      const problem =
        declarationProblem(name, action) ??
        (plans === "all" ? httpProblem(action) : undefined);
      if (problem !== undefined) {
        context.addIssue({
          code: "custom",
          path: ["actions", name],
          message: `${name}: ${problem}`,
        });
      }
    }
  });

/** Check every GET before accepting a new manifest or shipping a build. */
export const connectorManifestSchema = checkedManifest("all");

/** Only for immutable versions accepted with connectorManifestSchema.
 * Connect checks the selected plan again with httpProblem before use. */
export const storedConnectorManifestSchema = checkedManifest("on_use");
export type ConnectorManifest = z.infer<typeof connectorManifestSchema>;

/**
 * Whether each call of the tool `tool` spends the company's money at the
 * vendor, as its connector declares: on the action itself, or on the
 * vendor's MCP server it serves (`mcp.paid`), where every tool it doesn't
 * name as free is paid, one it has never heard of too. Only what a
 * connector declares says so, never a tool's name or description, so a server added
 * by its URL, which declares nothing, has no paid tool.
 */
export const isPaid = (
  { mcp, actions }: Pick<ConnectorManifest, "mcp" | "actions">,
  tool: string
): boolean =>
  mcp?.paid === true ||
  mcp?.paid?.except.includes(tool) === false ||
  (Object.hasOwn(actions, tool) && actions[tool]?.paid === true);

/**
 * Whether `manifest`'s record pins its sign-in to the organization's own
 * tenant (sign-in.ts `tenant`): its provider is then a suite, the
 * organization's own place to sign in to, which the platform offers by
 * that tenant. The release's suites are its connectors that say so, and
 * no list of the platform's.
 */
export const isSuite = ({
  signIn,
}: Pick<ConnectorManifest, "signIn">): boolean =>
  signIn?.kind === "oauth2" && signIn.tenant !== undefined;

/**
 * Find connectors without a sign-in record of their own or a suite's.
 * The release build requires an explicit record for every non-MCP
 * connector. Only the test bundle includes suite-backed probes.
 */
export const recordlessConnectors = (
  manifests: readonly ConnectorManifest[]
): string[] =>
  manifests
    .filter(
      ({ provider, signIn, mcp }) =>
        signIn === undefined &&
        mcp === undefined &&
        !manifests.some(
          (other) => other.provider === provider && isSuite(other)
        )
    )
    .map(({ name }) => name);

/**
 * The connectors among `manifests` that serve an MCP server under a name
 * another connector has as its provider: a connection to one, by its
 * name, would be taken for a connection to that provider. A release holds
 * none (connect's build.ts, and again as connect loads it).
 *
 * A suite's name is an app's, and only the release says which names are
 * suites: a release without a suite's connector holds none of its
 * connections' provider to compare with, so this can't refuse an MCP
 * connector taking that name there. No rule without a list of vendors'
 * names closes that, so it stays a release check: connector code an
 * organization writes (GRA-1378) must be held to these checks against the
 * release it runs beside before any of it is loaded.
 */
export const shadowingConnectors = (
  manifests: readonly ConnectorManifest[]
): string[] =>
  manifests
    .filter(
      ({ name, mcp }) =>
        mcp !== undefined &&
        manifests.some(
          (other) => other.name !== name && other.provider === name
        )
    )
    .map(({ name }) => name);

/**
 * An MCP server's URL as compared: its origin, which the parser lowercases,
 * and its path without a trailing slash. Two connectors at one server are
 * one: a release holds no two (connect's build.ts), and a URL a built-in
 * serves can't be added again (connect's `builtInAt`).
 */
export const mcpServerKey = (url: string): string => {
  const { origin, pathname } = new URL(url);
  return `${origin}${pathname.replace(/\/+$/u, "")}`;
};

/**
 * The connectors among `manifests` that serve an MCP server one before
 * them serves (`mcpServerKey`), each named after that one: a connection
 * to a server is to one built-in. A release holds none (connect's
 * build.ts).
 */
export const sharedMcpServers = (
  manifests: readonly ConnectorManifest[]
): [string, string][] => {
  const servers = new Map<string, string>();
  return manifests.flatMap(({ name, mcp }): [string, string][] => {
    if (mcp === undefined) {
      return [];
    }
    const server = mcpServerKey(mcp.url);
    const first = servers.get(server);
    if (first !== undefined) {
      return [[first, name]];
    }
    servers.set(server, name);
    return [];
  });
};

/** One action of a generated connector contract, and the tool it calls. */
export interface ContractAction {
  /** The connector's tool, e.g. `mail.send`. */
  readonly tool: string;
  readonly declared: ActionManifest;
}

/**
 * The one major version connector contracts are generated at: a change of
 * an action's shape is drift on the bindings that use it, never a new
 * major.
 */
export const generatedContractMajor = 1;

/** An action's name in a contract: what an App's declaration may list. */
const contractActionPattern = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u;

/**
 * The contracts `manifest` generates (spec 12): one per family of its
 * tools, `<connector>.<family>@1`, holding each tool of the family under
 * its name after the family (`users.messages.list` is `list` of
 * `mail.users.messages@1`). The family is all of the name but its last
 * part, as the mirror rule names a tool (`deals.followers.list` is `list`
 * of `crm.deals.followers@1`). Connect serves contracts from this, and the
 * SDK's connector catalog is typed from it, so both name the same
 * contracts and actions.
 */
export const generatedContracts = (
  manifest: ConnectorManifest
): ReadonlyMap<string, ReadonlyMap<string, ContractAction>> => {
  const contracts = new Map<string, Map<string, ContractAction>>();
  for (const [tool, declared] of Object.entries(manifest.actions)) {
    const dot = tool.lastIndexOf(".");
    const action = tool.slice(dot + 1);
    if (dot > 0 && contractActionPattern.test(action)) {
      const contract = `${manifest.name}.${tool.slice(0, dot)}@${generatedContractMajor}`;
      const actions =
        contracts.get(contract) ?? new Map<string, ContractAction>();
      actions.set(action, { tool, declared });
      contracts.set(contract, actions);
    }
  }
  return contracts;
};
