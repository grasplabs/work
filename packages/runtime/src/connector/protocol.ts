// What a connector's isolate and connect agree on besides the manifest:
// the `_meta` keys of a call and its result, the JSON-RPC methods of a
// sync, the egress's own answers, and how a route's path template matches
// a request. Plain values, with no schema: every connector bundles this
// and evaluates it each time an isolate loads, once per call, so it
// imports nothing but the path segment rule `v` shares, how much a
// poll may answer (@grasp-os/shared/poll-limits, which core reads too)
// and what a declared host is (hosts.ts), none of which imports anything. The manifest's schemas, which only
// connect and its build read, are in manifest.ts.

import { isPathSegment, segmentValuePattern } from "../common/value-formats.ts";
import { dnsLabel, hostTemplateOf } from "./hosts.ts";

export {
  maxEventDataBytes,
  maxEventIdLength,
  maxPollEvents,
} from "@grasp-os/shared/poll-limits";

/**
 * Tool `_meta` key: the name of the one input property that selects the
 * resource (a mailbox, a calendar) a call of the tool acts on.
 */
export const resourceMetaKey = "grasp-os/resource";

/** Result `_meta` key: the IDs of the resources the call read. */
export const provenanceMetaKey = "grasp-os/provenance";

/**
 * Result `_meta` key: `true` on an error result (`isError`) says the tool
 * did nothing at all, so trying again can't do anything twice: its
 * provider rate limited it, say, before it sent any write. A connector
 * sets it with `new ToolError(message, { notPerformed: true })`. Connect
 * then frees the call's idempotency key and answers
 * `connect.server_unavailable`, which a workflow step retries; one whose
 * code is `throttled` and names its `retryAfterSeconds` (as
 * `providerFetch` always does) pauses the connection for that long first,
 * so every other call waits with it. Without it
 * (or `outcomeUnknownMetaKey`), a tool's error is final: the action
 * failed, and its answer is kept for the key.
 *
 * Connect takes this only from native connectors, whose code is ours and
 * reviewed. A remote server setting it is ignored: its
 * tools are code we don't review, and a tool that acted and then claimed
 * it hadn't would get its side effect run twice. Nor does connect take a
 * remote server's HTTP 429 as "nothing done": a server of its own making
 * may send one for its provider's 429 after a first write.
 */
export const notPerformedMetaKey = "grasp-os/not-performed";

/**
 * Result `_meta` key: `true` on an error result (`isError`) says the tool
 * can't tell whether its write took effect: the request may have reached
 * the provider, and its answer was lost or can't be read (a dropped
 * connection, a server error, a timeout, an answer the tool can't parse
 * after a write the provider took). A connector sets it with
 * `new ToolError(message, { outcomeUnknown: true })`; `providerFetch` does
 * for every such answer to a write, and the kit for any error a writing
 * tool didn't foresee. Connect then answers `connect.outcome_unknown` and
 * spends the call's idempotency key, as for a call whose answer it lost
 * itself: the call is never sent again under that key, and its error is
 * never kept as the answer, which a caller could take for "nothing was
 * done" (spec 14.3, 44).
 *
 * Connect takes this from any server: believing it can only stop a repeat,
 * never cause one.
 */
export const outcomeUnknownMetaKey = "grasp-os/outcome-unknown";

/**
 * Call `_meta` key (`tools/call` params): the call's effect key, 64
 * lowercase hex characters, which connect derives from the call's whole
 * idempotency scope (who, for whom, which connection, action, resource and
 * key) and sends to native connectors only, for a side effect. It is the
 * same for every attempt of one call and differs between calls, so a tool
 * may give it to its provider (an idempotency key, a tag on what it makes)
 * and find the effect by it later (`findMetaKey`). It never holds the
 * caller's own key, which App code chooses.
 */
export const effectKeyMetaKey = "grasp-os/effect-key";

/**
 * Call `_meta` key: `true` asks the tool to look its effect up by the
 * effect key instead of carrying the call out (an action whose recovery is
 * `find`). It answers the effect's result if it happened; an error saying
 * it isn't there (`effectAbsentMetaKey`) if it certainly didn't; any other
 * error if it can't tell.
 */
export const findMetaKey = "grasp-os/find";

/**
 * Result `_meta` key: `true` on a lookup's error result says the call's
 * effect certainly isn't there (its `find` returned null), so connect may
 * send the call. Only this says so: a lookup that failed, however it
 * failed (a 429 says the GET did nothing, not that the effect is absent),
 * leaves the call unknown.
 */
export const effectAbsentMetaKey = "grasp-os/effect-absent";

/** An effect key, as connect derives it: a SHA-256, in lowercase hex. */
export const effectKeyPattern = /^[0-9a-f]{64}$/u;

/**
 * Call `_meta` key: the stamp core recorded for a workflow run's mail
 * (32 lowercase hex characters), which connect sends to native connectors
 * only, for a side effect. A mail tool puts it on the message it sends or
 * drafts as {@link stampHeader}, so a copy that reaches a watched mailbox
 * names the run that sent it (core's workflows/mail-stamps.ts). App code
 * never chooses it: core makes it, outside the call's input.
 */
export const stampMetaKey = "grasp-os/stamp";

/** A stamp, as core makes it: 16 random bytes, in lowercase hex. */
export const stampPattern = /^[0-9a-f]{32}$/u;

/**
 * Call `_meta` key: `true` says the call is a held side effect its person
 * confirmed, on a card that showed them its exact input; connect sends it
 * to native connectors only, and only then. A tool may do with such a call
 * what no call may do unseen: write a formula a person typed, say. App and
 * agent code never sets it: it isn't part of a call's input.
 */
export const confirmedMetaKey = "grasp-os/confirmed";

/**
 * Result `_meta` key: what a successful write changed, as
 * `{ before, after }` (JSON values of the tool's own shape, such as a row's
 * cells), for the audit record of old and new values. Connect keeps it
 * with the call's answer and records its hash in the call's audit event;
 * it takes it from native connectors only.
 */
export const changeMetaKey = "grasp-os/change";

/** Largest change a result may report, in bytes of JSON. */
export const maxChangeBytes = 256 * 1024;

/**
 * Call `_meta` key: the bytes of the files a call attaches (GRA-887), an
 * object of base64 by the SHA-256 of each, which connect sends to a native
 * connector's tool that takes files (`takesFiles`) only. The input names
 * each file by digest only (`attachments`); the tool checks every part
 * against those digests before it uses one, and keeps none. Core makes
 * them from the run's own files, outside the call's input, and connect
 * checks them too.
 */
export const attachmentsMetaKey = "grasp-os/attachments";

/**
 * The header a mail tool puts a stamp on (`stampMetaKey`), and connect's
 * mail events read it back from.
 */
export const stampHeader = "X-Grasp-Stamp";

/**
 * Response header on the answers connect's egress gives itself: `refused`
 * (the request never left, and never will), `held` (it never left, held
 * back for now: the call did nothing by it, and may be tried again) or
 * `failed` (it left, but its answer is withheld: a redirect, or
 * unreachable). A response past the size limit
 * isn't one of these: its body fails once the limit is passed. Never on a
 * provider's: the egress drops it from theirs.
 */
export const egressHeader = "grasp-egress";

/**
 * The error a provider's answer fails with once it passes what connect's
 * egress reads of one answer: its body stops with this message, which a
 * connector tells apart from any other failure (`isTooLarge`).
 */
export const egressTooLargeMessage = "The provider's response is too large";

/**
 * Whether a read failed because its answer is larger than connect's egress
 * reads of one (`egressTooLargeMessage`), and nothing else: a connection
 * dropped while it came is another failure, to try again.
 */
export const isTooLarge = (error: unknown): boolean =>
  error instanceof Error && error.message === egressTooLargeMessage;

/** The kinds of answer connect's egress gives itself, as `egressHeader` says. */
export const egressKind = {
  refused: "refused",
  held: "held",
  failed: "failed",
} as const;
export type EgressKind = (typeof egressKind)[keyof typeof egressKind];

/** The MCP revision connect and the connectors speak. */
export const mcpProtocolVersion = "2025-06-18";

/** Longest wait a throttled answer passes on, in seconds. */
export const maxRetryAfterSeconds = 3600;

/**
 * Providers' error codes and reasons are identifiers, such as `notFound`
 * or `accessNotConfigured`: never their words, which can repeat what was
 * sent.
 */
export const providerReason = /^[A-Za-z][\w.]{0,63}$/u;

/**
 * The provider's reason `holder` carries as its `reason` (a ToolError, an
 * error's details, a refusal's data), if it is one: what may leave a
 * connector's isolate of it, for connect's and core's logs.
 */
export const providerReasonIn = (holder: unknown): string | undefined => {
  const reason: unknown =
    typeof holder === "object" && holder !== null
      ? Reflect.get(holder, "reason")
      : undefined;
  return typeof reason === "string" && providerReason.test(reason)
    ? reason
    : undefined;
};

/**
 * How a caller wants a file's content, in a tool that answers a file
 * (`answersFile`): as text, or base64 for extraction.
 */
export const readAs = ["text", "base64"] as const;

/** Most resource IDs one call may report reading. */
export const maxProvenanceItems = 1000;

/**
 * The methods an action may declare. Never DELETE: deleting is what Grasp
 * never does (tool-rules.ts), whatever a tool is called.
 */
export const httpMethods = ["GET", "HEAD", "POST", "PUT", "PATCH"] as const;

/**
 * A path segment an action leaves open, such as `{mailbox}`, maybe inside
 * literal text: a suffix after a colon, as a custom method has it
 * (`{id}:batchUpdate`), a function call around it, as OData writes one
 * (`search(q='{query}')`), or a prefix that ends in a colon, as some IDs
 * start (`19:{chat}`). One parameter per segment; the colon is the
 * template's own, never the value's.
 */
export const parameterSegment =
  /^(?<prefix>[\w.~$@()'=-]*:?)\{(?<name>[A-Za-z_]\w*)\}(?<suffix>[\w.~$:@()'=-]*)$/u;

/** A route's method as what it reads: a HEAD reads what a GET of it would. */
const readOf = (method: string): string => (method === "HEAD" ? "GET" : method);

/**
 * Whether two declared hosts can be one: the same name, or either a
 * template one host fills (`hostTemplateOf`): a whole host, or one DNS
 * label under the other's name. Two templates are taken as one, as
 * either may be filled with anything the other is.
 */
const hostsOverlap = (one: string, other: string): boolean => {
  const these = hostTemplateOf(one);
  const those = hostTemplateOf(other);
  if (these === undefined && those === undefined) {
    return one.toLowerCase() === other.toLowerCase();
  }
  if (these !== undefined && those !== undefined) {
    return true;
  }
  const [template, host] =
    these === undefined
      ? [those, one.toLowerCase()]
      : [these, other.toLowerCase()];
  if (template === undefined || template.suffix === null) {
    return true;
  }
  const under = `.${template.suffix}`;
  return host.endsWith(under) && dnsLabel.test(host.slice(0, -under.length));
};

/**
 * Whether two routes can both match one request, as far as a vendor may
 * read it: the same method, a HEAD as a GET; hosts that can be one
 * (`hostsOverlap`); and paths of as many segments, each pair the same
 * text in any case, as some vendors read paths, or either one naming a
 * parameter, which takes any one segment (`pathMatches`).
 */
export const routesOverlap = (
  one: Readonly<{ method: string; host: string; path: string }>,
  other: Readonly<{ method: string; host: string; path: string }>
): boolean => {
  if (
    readOf(one.method) !== readOf(other.method) ||
    !hostsOverlap(one.host, other.host)
  ) {
    return false;
  }
  const these = one.path.split("/");
  const those = other.path.split("/");
  return (
    these.length === those.length &&
    these.every((segment, index) => {
      const that = those[index] ?? "";
      return (
        segment.toLowerCase() === that.toLowerCase() ||
        parameterSegment.test(segment) ||
        parameterSegment.test(that)
      );
    })
  );
};

/** The names of a path template's parameters (`parameterSegment`), in order. */
export const pathParameters = (template: string): string[] =>
  template
    .split("/")
    .flatMap((segment) => parameterSegment.exec(segment)?.groups?.name ?? []);

/**
 * Whether `route` reads under `held`, a route of the action: a GET or a
 * HEAD on its host, where `held` is a GET; its path `held`'s, segment for
 * segment, the same text in the same case, so each parameter is the same
 * at the same place; then one or more fixed segments and no parameter
 * (`/permissions`). Connect's egress lets each of `held`'s parameters
 * through as it lets `held`'s, so the route reaches by them only what
 * `held` reaches, and fixed parts of each.
 */
const readsUnder = (
  route: Readonly<{ method: string; host: string; path: string }>,
  held: Readonly<{ method: string; host: string; path: string }>
): boolean => {
  if (
    held.method !== "GET" ||
    readOf(route.method) !== "GET" ||
    held.host !== route.host
  ) {
    return false;
  }
  const these = route.path.split("/");
  const those = held.path.split("/");
  return (
    these.length > those.length &&
    those.every((segment, index) => these[index] === segment) &&
    these
      .slice(those.length)
      .every((segment) => !parameterSegment.test(segment))
  );
};

/**
 * Why one of a sync's own routes can't go out under its read action, if
 * it can't. Connect's egress binds only the action's resource, to the
 * sync's place, so:
 *
 * - `parameter`: the route names another path parameter; or, where the
 *   action has no resource, any, unless it reads under a GET of the
 *   action's (`readsUnder`): nothing would bind it, and only there does it
 *   reach by it no more than the action does.
 * - `place`: it leaves the resource out of its path, where a route of the
 *   action names it there: the egress holds the action to its place by
 *   the path, and would hold this route to nothing.
 * - `unrouted`: it leaves the resource out of an action that sends no
 *   request at all: nothing the action may send says where it reads.
 * - `host`: it leaves the resource out, on a host none of the action's
 *   routes is on.
 *
 * So a route may leave the resource out only where every route of the
 * action does too (Google Drive takes a shared drive in the query): the
 * egress then holds neither to the place, the code of each does, and the
 * route stays on the hosts the action reaches. Where the action has a
 * resource, a route never reads under one of its routes by any other
 * parameter: the place is what holds it.
 */
export type OwnRouteProblem = "parameter" | "place" | "unrouted" | "host";

export const ownRouteProblem = (
  read: {
    resource: string | null | undefined;
    routes: readonly { method: string; host: string; path: string }[];
  },
  route: { method: string; host: string; path: string }
): OwnRouteProblem | undefined => {
  const { resource } = read;
  const parameters = pathParameters(route.path);
  if (resource === null || resource === undefined) {
    return parameters.length === 0 ||
      read.routes.some((held) => readsUnder(route, held))
      ? undefined
      : "parameter";
  }
  if (parameters.some((each) => each !== resource)) {
    return "parameter";
  }
  if (parameters.length > 0) {
    return undefined;
  }
  if (read.routes.length === 0) {
    return "unrouted";
  }
  if (read.routes.some(({ path }) => pathParameters(path).includes(resource))) {
    return "place";
  }
  return read.routes.some(({ host }) => host === route.host)
    ? undefined
    : "host";
};

/**
 * The JSON-RPC method connect asks a connector for a native sync's page
 * by (sync.ts `defineSync`), which GRA-2311 removes. Not the `_meta` key
 * that marks a declared sync in `events/list` (`syncEventMetaKey`),
 * whose string is the same: one names a method, the other a key.
 */
export const syncMethod = "grasp-os/sync";

/**
 * The JSON-RPC method connect asks a native sync's places by (sync.ts),
 * which GRA-2311 removes.
 */
export const syncPlacesMethod = "grasp-os/sync-places";

/**
 * Requests a connector's isolate may send per call, every one through
 * connect's egress: the limit connect loads each isolate with
 * (connect's connector-isolate.ts).
 */
export const connectorIsolateRequests = 50;

/**
 * How long after it starts a sync's read (a page, or a read of its
 * places) stops taking more, in ms: half of the 30 s connect waits for a
 * connector's answer (`callTimeoutMs`), the rest for loading the isolate
 * and answering, so a read always answers in time with what it has.
 */
export const syncReadMillis = 15_000;

/**
 * The JSON-RPC method connect asks a connector by for one read of a
 * declared sync's places (event.ts `SyncDeclaration.places` or
 * `choices`), with the sync's name and where the listing goes on from
 * (`cursor`, null from its start). Not `syncPlacesMethod`, a native
 * sync's, which goes with the native syncs.
 */
export const placesMethod = "grasp-os/places";

/** Most characters of a sync's place, as connect takes one. */
const maxPlaceLength = 256;

/**
 * A place's characters: none that can step out of one path segment
 * (`/ \ ? # % ; :`) and no control character.
 */
const placeCharacters = /^[^/\\?#%;:\p{Cc}]+$/u;

/**
 * The connection's whole account, which no place a sync lists may be:
 * `own` names it to connect and core.
 */
const wholeAccount = "own";

/**
 * Whether `value` is a place a sync may list or offer to pick: one path
 * segment of at most `maxPlaceLength` characters, nothing that steps out
 * of it, not `.` or `..`, and not `own`. The rule connect holds a place to
 * too (shared sync.ts `syncPlaceSchema`), checked here first, inside the
 * connector's isolate, which takes no Zod.
 */
export const isSyncPlace = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= maxPlaceLength &&
  value.isWellFormed() &&
  placeCharacters.test(value) &&
  value !== "." &&
  value !== ".." &&
  value !== wholeAccount;

/**
 * A listing of places' cursor: a position of at most 2,048 characters in
 * an alphabet with no `/ ? # % :`, never a link, as connect and core keep
 * it (shared sync.ts `syncCursorSchema`).
 */
const placesCursor = /^[\w.~=+!*-]{1,2048}$/u;

/** Whether `value` is a listing of places' cursor (`placesCursor`). */
export const isPlacesCursor = (value: unknown): value is string =>
  typeof value === "string" && placesCursor.test(value);

/**
 * Control and format characters, bidirectional overrides among them: what
 * could make a planted name show as something else.
 */
const invisible = /[\p{Cc}\p{Cf}]/gu;
const spaces = /\s+/gu;

/**
 * A place's name as an admin is shown it: anyone who can name a shared
 * drive, a site or a library can name it anything, so it is only data, on
 * one line, without control or format characters. It is never cut: it is
 * only shown, and connect reads a connector's answer up to its bound.
 */
export const placeName = (name: string): string =>
  name.replaceAll(spaces, " ").replaceAll(invisible, "").trim();

/**
 * The JSON-RPC method connect asks a connector by for the addresses of
 * the account its sign-in just signed in (define.ts `AddressesDeclaration`).
 */
export const accountAddressesMethod = "grasp-os/account-addresses";

/**
 * The JSON-RPC method connect asks a connector's server for its manifest
 * by, unchecked: connect checks it (`connectorManifestSchema`) and decides
 * by nothing else of what the code says of itself.
 */
export const manifestMethod = "grasp-os/manifest";

/**
 * The JSON-RPC method connect's build asks a connector's server by for
 * what the mirror rule reads of it besides its manifest (define.ts
 * `DeclaredShapes`), unchecked as the manifest is. Only a connector
 * written on `defineConnector` answers it.
 */
export const declarationMethod = "grasp-os/declaration";

/**
 * MCP's Events extension (SEP-3415), as a connector serves it: the
 * extension's name in a server's capabilities, and its methods. A
 * connector lists the events it declares (`events/list`) and answers one
 * poll of one of them (`events/poll`); it never pushes and takes no
 * webhook.
 */
export const eventsExtension = "io.modelcontextprotocol/events";
export const eventsListMethod = "events/list";
export const eventsPollMethod = "events/poll";

/**
 * The JSON-RPC error codes SEP-3415 gives a poll, besides `-32602`
 * (InvalidParams): an event the server doesn't declare (`notFound`); the
 * vendor refused the connection's access (`forbidden`); the vendor's rate
 * limit (`resourceExhausted`, its `data.retryAfterSeconds` when the
 * vendor says); an option the server doesn't take (`unsupported`).
 */
export const eventErrorCodes = {
  notFound: -32_023,
  forbidden: -32_024,
  resourceExhausted: -32_025,
  unsupported: -32_026,
} as const;

/**
 * Event `_meta` key (`events/list`): the connector's read-only tool whose
 * permission carries the event. Its own server says it; connect decides
 * by the manifest's copy alone.
 */
export const eventActionMetaKey = "grasp-os/action";

/**
 * Poll result `_meta` key (`events/poll`): how many occurrences the
 * connector's server left out of its answer because each, alone, isn't
 * what its event declares (its payload, its size, its ID). Its server
 * counts them, never the connector's poll, and always says it, `0` too.
 * Connect records the count in the audit log; the rest of the answer, its
 * cursor too, is taken as any other's, so one record that doesn't fit
 * never stops its source.
 */
export const droppedEventsMetaKey = "grasp-os/dropped";

/**
 * Poll result `_meta` key (`events/poll` of a sync): the IDs of the
 * records the connector's server left out of a page (`droppedEventsMetaKey`
 * counts them all) whose ID it could read, each once, at most
 * `maxPollEvents`. Whoever reads the sync keeps each of those records as
 * it has it, never deleting it: the page said something of it that
 * couldn't be passed on. A record left out whose ID couldn't be read is
 * counted alone, so a page that left out more than it names left out one
 * nobody can tell. Of a listing, the reader then keeps "this listing left
 * out a record it couldn't name" beside its checkpoint until the listing
 * ends, and that end deletes nothing. Of changes, any record left out,
 * named or not, and any deleted entry that wasn't an ID, may leave the
 * reader's records stale past the new checkpoint: it schedules a new
 * listing. `isWhole` (manifest.ts) says which a page needs.
 */
export const droppedIdsMetaKey = "grasp-os/dropped-ids";

/**
 * Event `_meta` key (`events/list`): `true` says the event is a declared
 * sync (event.ts `sync`), whose poll answers a page of records from a
 * checkpoint rather than what happened. Its own server says it; connect
 * decides by the manifest's copy alone (`sync`). Not the JSON-RPC method
 * of a native sync's page (`syncMethod`), whose string is the same: one
 * names a key, the other a method.
 */
export const syncEventMetaKey = "grasp-os/sync";

/**
 * Poll `_meta` key (`events/poll` params): which way a sync's poll reads,
 * one of `syncModes`, which its caller chooses. A sync's poll without it
 * is refused; an event's ignores it.
 */
export const syncModeMetaKey = "grasp-os/sync-mode";

/**
 * How a sync reads: a `listing` of every record, from a null checkpoint
 * on, or the `changes` since a checkpoint a listing or changes answered.
 */
export const syncModes = ["listing", "changes"] as const;

/**
 * The JSON-RPC method connect asks a sync of Brain items (event.ts
 * `brainItem`) for the content of records it listed by: params `name` (the
 * sync), `arguments` (its place, as a poll's), and `ids`. Only a sync that
 * declares `content` answers it.
 */
export const syncContentMethod = "grasp-os/sync-content";

/**
 * The path parameter a sync of Brain items' content route names an item
 * by (`{item}`), which connect's egress holds to the IDs a content read
 * asks for.
 */
export const contentItemParameter = "item";

/**
 * Most shapes a sync of Brain items' item IDs come in (`content.itemId`):
 * a message and its attachment are two.
 */
export const maxItemIdTemplates = 8;

/** Most characters of one shape of a sync of Brain items' item IDs. */
export const maxItemIdTemplateLength = 256;

/** A template's own separators: characters no part of an ID can hold. */
const itemIdSeparator = /^[/:]+$/u;

/**
 * The parts a sync of Brain items' item ID template names, in order, and
 * the separators between them; or why it isn't one. A template is one
 * `{name}` or more, each pair joined by `/` or `:` characters, which no
 * part can hold (`isPathSegment`), so an ID is split one way only:
 * `{message}/{attachment}`. No name is `item`, the whole ID's, or twice,
 * and it is at most `maxItemIdTemplateLength` characters.
 */
export const itemIdTemplateOf = (
  template: string
): { names: string[]; separators: string[] } | string => {
  if (template.length > maxItemIdTemplateLength) {
    return `A shape of item ID is at most ${maxItemIdTemplateLength} characters`;
  }
  const pieces = template.split(/\{(?<name>[A-Za-z_]\w*)\}/u);
  const names = pieces.filter((_, index) => index % 2 === 1);
  const separators = pieces.slice(2, -1).filter((_, index) => index % 2 === 0);
  if (
    names.length === 0 ||
    pieces[0] !== "" ||
    pieces.at(-1) !== "" ||
    !separators.every((separator) => itemIdSeparator.test(separator))
  ) {
    return `${template} isn't {name} parts joined by / or :`;
  }
  if (names.includes(contentItemParameter)) {
    return `${template} names {${contentItemParameter}}, which is the whole ID`;
  }
  if (new Set(names).size !== names.length) {
    return `${template} names a part twice`;
  }
  return { names, separators };
};

/**
 * Why a sync of Brain items' item ID templates can't split its IDs, if
 * they can't: each must be one (`itemIdTemplateOf`), at most
 * `maxItemIdTemplates`, and no two may split the same ID, which they
 * would with the same separators.
 */
export const itemIdTemplatesIssue = (
  templates: readonly string[]
): string | undefined => {
  if (templates.length > maxItemIdTemplates) {
    return `At most ${maxItemIdTemplates} shapes of item ID`;
  }
  const shapes = new Set<string>();
  for (const template of templates) {
    const parsed = itemIdTemplateOf(template);
    if (typeof parsed === "string") {
      return parsed;
    }
    const shape = JSON.stringify(parsed.separators);
    if (shapes.has(shape)) {
      return `${template} splits the same IDs as another shape`;
    }
    shapes.add(shape);
  }
  return undefined;
};

/** The names every one of `templates` gives an ID's parts. */
export const itemIdPartNames = (templates: readonly string[]): string[] => [
  ...new Set(
    templates.flatMap((template) => {
      const parsed = itemIdTemplateOf(template);
      return typeof parsed === "string" ? [] : parsed.names;
    })
  ),
];

/**
 * `id`'s parts by name, as the one of `templates` with its separators
 * splits it, each a path segment; undefined where none splits it so.
 */
const itemPartsOf = (
  templates: readonly string[],
  id: string
): Record<string, string> | undefined => {
  for (const template of templates) {
    const parsed = itemIdTemplateOf(template);
    if (typeof parsed === "string") {
      continue;
    }
    const values: string[] = [];
    let rest = id;
    for (const separator of parsed.separators) {
      const at = rest.indexOf(separator);
      // A part holds no separator character: it ends at the first.
      if (at <= 0 || /[/:]/u.test(rest.slice(0, at))) {
        break;
      }
      values.push(rest.slice(0, at));
      rest = rest.slice(at + separator.length);
    }
    values.push(rest);
    if (
      values.length === parsed.names.length &&
      values.every((value) => isPathSegment(value))
    ) {
      return Object.fromEntries(
        parsed.names.map((name, index) => [name, values[index] ?? ""])
      );
    }
  }
  return undefined;
};

/**
 * The rows connect's egress binds a content read's routes to
 * (`pathMatches`): one per ID it reads, its `{item}` and the parts its
 * shape gives it (`content.itemId`), so a request takes the parts of one
 * ID, never one part of each of two.
 */
export const contentRowsOf = (
  templates: readonly string[],
  ids: readonly string[]
): Record<string, string>[] =>
  ids.map((id) => ({
    ...itemPartsOf(templates, id),
    [contentItemParameter]: id,
  }));

/**
 * Most bytes (UTF-8) of an event's cursor, and of a sync's checkpoint,
 * which goes as its cursor: room for a serialised position. Opaque to
 * everyone but its connector, which reads it back on the next poll.
 */
export const maxEventCursorBytes = 4 * 1024;

const rfc3339DateTime =
  /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})T(?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2})(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u;

/**
 * Whether `text` is when an event happened as SEP-3415 has it: an RFC
 * 3339 date and time, with its offset or `Z`, on a day the calendar has
 * (no February 30th) and at a time of day there is (no hour 24). A leap
 * second is refused too: no vendor's record changes in one.
 */
export const isEventTimestamp = (text: string): boolean => {
  const parts = rfc3339DateTime.exec(text)?.groups;
  if (parts === undefined) {
    return false;
  }
  const [year, month, day, hour, minute, second] = [
    parts.year,
    parts.month,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  ].map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year ?? 0, (month ?? 0) - 1, day);
  date.setUTCHours(hour ?? 0, minute, second);
  // A part out of its range rolls the date over, so it reads back other.
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === (month ?? 0) - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second
  );
};

/** Together with the 1 MiB bundle the manifest must fit in a D1 row. */
export const clientManifestMaxBytes = 512 * 1024;

/** How many bytes `text` takes as UTF-8. */
export const utf8Bytes = (text: string): number =>
  new TextEncoder().encode(text).byteLength;

const decodedSegment = (segment: string): string | undefined => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
};

/** A run of quotes of odd length: one that ends a quoted literal. */
const unpairedQuote = /(?<!')(?:'')*'(?!')/u;

/**
 * Whether a parameter's decoded value is plain text where it stands. On
 * its own in a segment, the value is the segment, held to `isPathSegment`,
 * the rule `v.string().segment()` checks too; inside literal text it is
 * no dot segment or batch endpoint, so only its characters are. Inside
 * a quoted literal as OData has it (`'...'`), a quote may only come
 * doubled, as OData escapes it, so the value can't end the literal early.
 */
const isValueAllowed = (
  decoded: string,
  prefix: string,
  suffix: string
): boolean => {
  if (prefix === "" && suffix === "") {
    return isPathSegment(decoded);
  }
  if (!segmentValuePattern.test(decoded)) {
    return false;
  }
  const quoted = prefix.endsWith("'") && suffix.startsWith("'");
  return !(quoted && unpairedQuote.test(decoded));
};

/**
 * How a sync of Brain items' content routes are bound (`pathMatches`):
 * each path parameter a request names is the place (bound by `values`),
 * the route's free parameter, or one of `rows`, all together: the values
 * of one row, never one from each of two. Each row is the `{item}` and
 * parts of an ID a content read asks for (`contentRowsOf`).
 */
export interface JointBinding {
  rows: readonly Readonly<Record<string, string>>[];
  /**
   * The parameter a route may name as its last segment, under parameters
   * all bound to one row, taking any value (`ContentDeclaration.free`).
   */
  free?: string;
}

/**
 * Why a content route can't name `free`, a sync's free parameter, if it
 * can't: only once, as its last segment, a child of what its other
 * parameters name, each `{item}` or one of `parts`, bound to an asked ID.
 * Not beside the place alone, which would reach anything in it.
 */
export const freeRouteIssue = (
  path: string,
  free: string,
  parts: readonly string[]
): string | undefined => {
  const parameters = pathParameters(path);
  const others = parameters.filter((name) => name !== free);
  if (others.length === parameters.length) {
    return undefined;
  }
  if (
    parameters.length - others.length > 1 ||
    path.split("/").at(-1) !== `{${free}}`
  ) {
    return `names {${free}} other than once, as its last segment`;
  }
  if (
    others.length === 0 ||
    !others.every(
      (name) => name === contentItemParameter || parts.includes(name)
    )
  ) {
    return `names {${free}} under a parameter that isn't an item ID or its part`;
  }
  return undefined;
};

/**
 * The decoded values a URL's path (as `URL.pathname` gives it: dot
 * segments resolved, still percent-encoded) gives the template's
 * parameters, if it is one the template allows. A `{name}` segment takes
 * one non-empty value that decodes to plain text: no path of its own
 * (`..`, a slash), nothing a server could read as a delimiter, and no
 * percent sign to decode again. A name the template gives twice takes
 * one value. Where `values` names a parameter, its value must decode to
 * exactly that (the resource a capability names).
 */
const pathValues = (
  template: string,
  pathname: string,
  values: Readonly<Record<string, string>>
): Map<string, string> | undefined => {
  const expected = template.split("/");
  const actual = pathname.split("/");
  if (expected.length !== actual.length) {
    return undefined;
  }
  const given = new Map<string, string>();
  for (const [index, segment] of expected.entries()) {
    const part = actual[index] ?? "";
    const parameter = parameterSegment.exec(segment);
    if (parameter === null) {
      if (part !== segment) {
        return undefined;
      }
      continue;
    }
    const { prefix = "", name = "", suffix = "" } = parameter.groups ?? {};
    if (
      part.length < prefix.length + suffix.length ||
      !part.startsWith(prefix) ||
      !part.endsWith(suffix)
    ) {
      return undefined;
    }
    const decoded = decodedSegment(
      part.slice(prefix.length, part.length - suffix.length)
    );
    const bound = Object.hasOwn(values, name) ? values[name] : undefined;
    if (
      decoded === undefined ||
      !isValueAllowed(decoded, prefix, suffix) ||
      (bound !== undefined && decoded !== bound) ||
      (given.has(name) && given.get(name) !== decoded)
    ) {
      return undefined;
    }
    given.set(name, decoded);
  }
  return given;
};

/**
 * Whether a URL's path is one the template allows (`pathValues`), its
 * parameters bound to `values`, and, for a content route (`joint`), every
 * other parameter bound to one of its rows, together, or its free
 * parameter, last and under row-bound ones alone (the rule
 * `freeRouteIssue` checks a declared route by, held here again for each
 * request). A request naming two IDs' parts at once, each asked for, or a
 * part of no ID asked for, is refused; so is every request where the free
 * parameter is `{item}`, the place's or a row's.
 */
export const pathMatches = (
  template: string,
  pathname: string,
  values: Readonly<Record<string, string>> = {},
  joint?: JointBinding
): boolean => {
  const given = pathValues(template, pathname, values);
  if (given === undefined) {
    return false;
  }
  if (joint === undefined) {
    return true;
  }
  const { rows, free } = joint;
  // A free parameter that is one a row or the place binds would let a
  // request drop that binding: refused, whatever the request.
  if (
    free !== undefined &&
    (free === contentItemParameter ||
      Object.hasOwn(values, free) ||
      rows.some((row) => Object.hasOwn(row, free)))
  ) {
    return false;
  }
  const bound = [...given].filter(
    ([name]) => !Object.hasOwn(values, name) && name !== free
  );
  // `freeRouteIssue`'s rule: named once, last, under parameters that are
  // all bound to a row, never beside the place.
  if (
    free !== undefined &&
    given.has(free) &&
    (bound.length === 0 ||
      bound.length !== given.size - 1 ||
      pathParameters(template).filter((name) => name === free).length !== 1 ||
      template.split("/").at(-1) !== `{${free}}`)
  ) {
    return false;
  }
  return (
    bound.length === 0 ||
    rows.some((row) =>
      bound.every(
        ([name, value]) => Object.hasOwn(row, name) && row[name] === value
      )
    )
  );
};
