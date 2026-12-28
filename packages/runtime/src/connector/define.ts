import type {
  CatalogGroup,
  CatalogRegion,
  CatalogTag,
} from "@grasp-os/shared/connect-names";
import {
  attachmentLimits,
  attachmentsMatch,
  attachmentsProperty,
} from "@grasp-os/shared/connector-attachment-rules";
import type { ToolReach } from "@grasp-os/shared/connector-specs";
import type { ActionShows, InputPath } from "@grasp-os/shared/held-actions";
import { identifierMaxLength } from "@grasp-os/shared/identifier";
import { isRecord } from "@grasp-os/shared/json";
import { runFileLimits, runFileTypes } from "@grasp-os/shared/run-file-limits";

import { builtOnce } from "#connector-manifest";

import { jsonSchemaOf } from "../common/json-schema.ts";
import type { JsonValue, ValueDescriptor } from "../common/value-descriptor.ts";
import type { AnySchema } from "../common/value-schema.ts";
import type {
  Infer,
  InferInput,
  ObjectOutput,
  ValueShape,
} from "../common/value-types.ts";
import { v } from "../common/values.ts";
import { apiFor, routeOf } from "./api.ts";
import type {
  Api,
  ApiConnector,
  RouteText,
  ApiTransport,
  VendorErrors,
} from "./api.ts";
import { isClosed } from "./closed-schema.ts";
import { fromBase64 } from "./content.ts";
import type { DeclaredShapes, DeclaredSpec } from "./declared.ts";
import type { ConnectorEvent } from "./event.ts";
import { reachableHost } from "./hosts.ts";
import { httpRead, runGet } from "./http.ts";
import type { HttpGet } from "./http.ts";
import type {
  ActionManifest,
  ConnectorCatalogInput,
  Route,
} from "./manifest.ts";
import { registeredName } from "./names.ts";
import {
  changeMetaKey,
  maxChangeBytes,
  maxProvenanceItems,
  provenanceMetaKey,
  resourceMetaKey,
} from "./protocol.ts";
import {
  callMetaOf,
  checkOneWrite,
  failure,
  isWriteMethod,
  issuesText,
  lookUp,
  recoveryOf,
  runFailure,
  serveConnector,
  ToolError,
} from "./server.ts";
import type {
  AddressesReader,
  CallMeta,
  CallResult,
  Connector,
  JsonObject,
  Tool,
} from "./server.ts";
import type {
  AccountLookup,
  DeclaredRights,
  ExtraGrantName,
  IdTokenCheck,
  OwnReaderInput,
  SignInInput,
  TenantKind,
} from "./sign-in.ts";
import {
  answersFileShape,
  isResourceField,
  toolContractOf,
} from "./tool-contract.ts";

// How a connector is written (@grasp-os/sdk/connector): its tools, each one
// route of the vendor's API with `v` for its arguments and what it
// returns, and how a person signs in to the vendor. `defineConnector` makes
// it the MCP server connect loads into an isolate for each call, and the
// manifest connect decides by before it runs anything.

/** What a call gives a handler besides its arguments and the API. */
export interface ToolCall {
  /**
   * The call's effect key, for a write connect may recover: the same for
   * every attempt of one call, different for any other. A tool that finds
   * its effect (`find`) gives it to the vendor, as a tag on what it makes.
   * Null for a read.
   */
  key: string | null;
  /**
   * The stamp core recorded for a workflow run's mail, which a mail tool
   * puts on what it sends or drafts as the `stampHeader` header; null
   * otherwise.
   */
  stamp: string | null;
  /**
   * Whether the call is a held write its person confirmed, on a card that
   * showed its exact args.
   */
  confirmed: boolean;
  /**
   * The bytes of the files a write that takes files attaches, by SHA-256:
   * exactly those its `attachments` name, checked before the handler runs
   * (`attachedFiles`). Empty for any other call.
   */
  files: ReadonlyMap<string, Uint8Array>;
  /**
   * Says what a write changed, once, for the audit's before and after: at
   * most `maxChangeBytes` of JSON. A change past that, or a second one,
   * fails the call.
   */
  changed: (change: { before: JsonValue; after: JsonValue }) => void;
}

/**
 * The `attachments` argument of a write that takes files (`takesFiles`),
 * exactly: each file by name, type, size and SHA-256, never its bytes,
 * within the platform's per-file limits and file count. Before the
 * handler runs, the tool checks the bytes it was sent against these
 * digests and lengths. The names' rules and the total size are the
 * platform's `attachmentsSchema`, which connect alone checks
 * (`requireFiles`), before it holds or sends the call.
 */
export const attachments = v
  .array(
    v.object({
      name: v.string().min(1).max(runFileLimits.nameLength),
      type: v.enum(runFileTypes),
      size: v.number().integer().min(0).max(attachmentLimits.fileBytes),
      sha256: v.string().min(64).max(64),
    })
  )
  .max(attachmentLimits.files)
  .optional();

/** A file a write attaches: its entry, and the bytes checked against it. */
export type AttachedFile = NonNullable<Infer<typeof attachments>>[number] & {
  bytes: Uint8Array;
};

/**
 * The files a write's `attachments` argument names, each with its bytes
 * from `call.files`, which were checked against the argument before the
 * handler ran: one that is missing can only be a bug.
 */
export const attachedFiles = (
  named: Infer<typeof attachments>,
  call: Pick<ToolCall, "files">
): AttachedFile[] =>
  (named ?? []).map((entry) => {
    const bytes = call.files.get(entry.sha256);
    if (bytes === undefined) {
      throw new Error("An attached file's bytes are missing");
    }
    return { ...entry, bytes };
  });

/** A tool's arguments, as its handler gets them. */
export type ToolArgs<Args extends ValueShape> = ObjectOutput<Args>;

interface ToolBase<
  Args extends ValueShape,
  Returns extends AnySchema,
  Routes extends readonly RouteText[],
> {
  description: string;
  /**
   * Whom it reaches: `own`, only the person it acts for; `company`, what
   * the company keeps together; `others`, other people; `conversations`,
   * what other people said where the person was. Say the furthest any call
   * can reach: its class follows from this and `readOnly`.
   */
  reach: ToolReach;
  /** The OAuth scopes it needs, among those its connector's `auth` asks for. */
  scopes?: readonly string[];
  /**
   * The only requests it may send, as `"METHOD /path"` with `{name}` for a
   * path parameter. At most one is a write (not GET or HEAD).
   */
  routes: Routes;
  /**
   * For a GET route of its own, the hosts its answer may redirect to
   * (`*.<host>`), which connect's egress follows once, without the token:
   * a download whose vendor answers with a link to its storage.
   */
  redirects?: Readonly<
    Partial<Record<Extract<Routes[number], `GET ${string}`>, readonly string[]>>
  >;
  /** Strict: a call with any other argument is refused. */
  args: Args;
  /** An object; the answer is checked against it before anyone sees it. */
  returns: Returns;
  /**
   * The answer's field that names what it read, where the vendor's isn't
   * `id` (a spreadsheet's `spreadsheetId`): its string is a read's
   * own provenance.
   */
  idField?: string;
  /**
   * The one argument that names the record a call acts on (a mailbox, a
   * board), so a permission can be held to one. A path parameter of that
   * name is held to the record the call's permission names.
   */
  resource?: Extract<keyof Args, string>;
  /**
   * Each call of it spends the company's money at the vendor (a data
   * provider's search, billed per result), whether or not it changes
   * anything there. Nobody can let it run without asking, and the chat
   * asks the person before every call. No event or sync is carried by one.
   */
  paid?: true;
  handler: (
    ctx: { api: Api; call: ToolCall },
    args: ToolArgs<Args>
  ) => Promise<InferInput<Returns>>;
}

/** A tool that only reads: it has no effect to recover. */
interface ReadTool<
  Args extends ValueShape,
  Returns extends AnySchema,
  Routes extends readonly RouteText[],
> extends ToolBase<Args, Returns, Routes> {
  readOnly: true;
  repeatable?: never;
  find?: never;
  describe?: never;
  takesFiles?: never;
  /**
   * It reads one item and answers it, not a list: a message, a page. The
   * answer's own `id` is its provenance, exactly one item, which core may
   * keep of the person's own things as a source in the Brain.
   */
  answersItem?: true;
  /**
   * It reads a file and answers it as `contentAs` makes it: an `as` arg
   * that takes `text` and `base64`, and an answer with `name`,
   * `contentType`, `encoding` and `content`. A workflow may keep the
   * answer as a file of its run.
   */
  answersFile?: true;
  /**
   * It reads email, which the platform's mail rules hold: through a mail
   * tool, whose resource is its mailbox whatever it is named, a chat's
   * agent reaches only its connection's own mailbox or one pointed at for
   * them; and what a read of mail answers was written by others, which a
   * card confirming a write after it says.
   */
  mail?: true;
}

/**
 * A tool that writes. Without `repeatable` or `find` a call whose outcome
 * is unknown stays unknown, and connect never sends it twice.
 */
interface WriteTool<
  Args extends ValueShape,
  Returns extends AnySchema,
  Routes extends readonly RouteText[],
> extends ToolBase<Args, Returns, Routes> {
  readOnly: false;
  answersItem?: never;
  answersFile?: never;
  /**
   * How a call reads to the person asked to confirm it: a title ("Send an
   * email") and the args that matter, each under a label, shown exactly as
   * the call holds them. They are told when a call holds more than these
   * show, so list every arg that changes what it does. `shows`: what the
   * call makes when a person knows it by its look (an email, an event, a
   * task), and where its args hold each value, which its card then shows
   * it as.
   */
  describe?: {
    title: string;
    fields: readonly { label: string; arg: Extract<keyof Args, string> }[];
    shows?: ActionShows<InputPath<Extract<keyof Args, string>>>;
  };
  /**
   * It attaches files: its `attachments` arg is exactly `attachments`,
   * and `call.files` holds their bytes (`attachedFiles`).
   */
  takesFiles?: true;
  /**
   * It changes email (`true`), held by the same rules as a read of it; or
   * it mails someone, sending or drafting, and `recipients` are the args
   * holding the addresses it mails, as address strings or within objects.
   * Core records them with the stamp a workflow run's mail carries
   * (`ToolCall.stamp`), so the mail that comes back is known as the run's.
   */
  mail?: true | { recipients: readonly Extract<keyof Args, string>[] };
  /**
   * Sending it twice changes nothing (it sets a state, or the vendor keeps
   * the call's key), so connect may send a call of unknown outcome again.
   */
  repeatable?: true;
  /**
   * Looks the effect of the call with `call.key` up instead of carrying it
   * out: what the handler would have answered if it happened, null only if
   * it certainly didn't. Its `api` has only the tool's reads.
   */
  find?: (
    args: ToolArgs<Args>,
    api: Api,
    call: Pick<ToolCall, "stamp" | "changed"> & { key: string }
  ) => Promise<InferInput<Returns> | null>;
}

type HandledTool<
  Args extends ValueShape,
  Returns extends AnySchema,
  Routes extends readonly RouteText[] = readonly RouteText[],
> = ReadTool<Args, Returns, Routes> | WriteTool<Args, Returns, Routes>;

export type ToolDeclaration<
  Args extends ValueShape,
  Returns extends AnySchema,
  Routes extends readonly RouteText[] = readonly RouteText[],
> =
  | HandledTool<Args, Returns, Routes>
  | (Omit<
      ReadTool<Args, Returns, Routes>,
      "handler" | "routes" | "redirects" | "answersFile"
    > & {
      handler: HttpGet;
      routes?: never;
      redirects?: never;
      answersFile?: never;
    });

/** A tool, as `tool` declares it and `defineConnector` takes it. */
export interface ConnectorTool<ReadOnly extends boolean = boolean> {
  /** Whether it only reads: only such a tool may carry an event. */
  readonly readOnly: ReadOnly;
  /** The argument that names the record it acts on, if it has one. */
  readonly resource: string | undefined;
  readonly scopes: readonly string[];
  /** Its routes as declared, under the connector's `base`. */
  readonly routes: readonly RouteText[];
  /** Each argument's descriptor. */
  readonly args: Readonly<Record<string, ValueDescriptor>>;
  readonly returns: ValueDescriptor;
  /** The tool as the runtime's server serves it, named `name` on `connector`. */
  readonly serve: (name: string, connector: ApiConnector) => Tool;
}

const methodOf = (route: string): string => route.split(" ", 1)[0] ?? "";

/** One list answer: its items, and where the next page starts, or null. */
export const page = <const Item extends AnySchema>(item: Item) =>
  v.object({ items: v.array(item), next: v.string().nullable() });

/** As `page`, of a vendor that counts its pages in a number its list takes. */
export const countedPage = <const Item extends AnySchema>(item: Item) =>
  v.object({ items: v.array(item), next: v.number().integer().nullable() });

/** How a person signs in to the vendor, as connect runs it. */
export interface ConnectorAuth {
  readonly signIn: DistributiveOmit<SignInInput, "name">;
  /**
   * The hosts a sign-in's credential goes to: among the connector's hosts,
   * as declared. Without them, the connector's one host; a connector with
   * several names them.
   */
  readonly hosts?: readonly string[];
  /** How an OAuth sign-in reads the account's own addresses. */
  readonly addresses?: AddressesDeclaration;
}

type DistributiveOmit<Value, Key extends PropertyKey> = Value extends unknown
  ? Omit<Value, Key>
  : never;

/**
 * Where connect reads whose account a sign-in is: an HTTPS GET on one of
 * the connector's hosts, and JSON Pointers into its answer.
 */
export type AccountDeclaration = AccountLookup;

/**
 * Where connect reads whose account a sign-in is from the OpenID ID token:
 * its issuer (`{tenant}` filled), the claim of the account's stable ID,
 * the claims its name and address are read from, the first that is there,
 * the claims that must say what they say here (`{tenant}` filled,
 * compared without case) or be `true`, and those that must be absent or
 * the issuer itself.
 */
export type IdTokenDeclaration = IdTokenCheck;

/**
 * What a consent asks for by the tool classes the company has on (each
 * scope among the sign-in's `scopes`): `signIn` always, each class's
 * while it is on, `implied` what a scope takes in besides itself, and
 * `sharedMailbox` while a shared mailbox is pointed at (`reach` only with
 * Reach others on too).
 */
export type RightsDeclaration = DeclaredRights;

/** How a sign-in's own account is named among its Brain items' readers. */
export type OwnReader = OwnReaderInput;

/** OAuth 2.0 with the authorization code, PKCE and refresh. */
export type OAuth2Declaration = {
  /** May hold `{tenant}` past its host, as `tokenUrl` may. */
  authorizeUrl: string;
  tokenUrl: string;
  /** RFC 7009; without one, disconnecting deletes the tokens only. */
  revokeUrl?: string;
  /**
   * Where an account's owner removes Grasp's access by hand, where the
   * vendor has one place for it (a page of their account's connected
   * apps): shown to admins with a revoke connect couldn't make.
   */
  revokeByHand?: string;
  /** Each scope it may ask for, and what it allows. */
  scopes: Readonly<Record<string, string>>;
  /** Parameters the authorization request adds; values may hold `{tenant}`. */
  params?: Readonly<Record<string, string>>;
  /**
   * The kind of the organization's own tenant at the vendor (`guid`, a
   * tenant ID that is a GUID; `domain`, a hosted domain): the flow is
   * pinned to it. Only a provider the deployment has a tenant for can be
   * pinned.
   */
  tenant?: TenantKind;
  /**
   * Tenants of that kind that are no organization's, in lower case, such
   * as the vendor's tenant of personal accounts: no flow pinned to one,
   * and no token a flow for any organization gets for one, connects.
   */
  refusedTenants?: readonly string[];
  rights?: RightsDeclaration;
  /** A prefix the token answer may put on a scope (a URL ending in `/`). */
  scopePrefix?: string;
  /**
   * Other names the token answer may give an OpenID scope among
   * `scopes`, which an answer may also leave out, such as a URI of the
   * vendor's own for `email`: none of them a scope, without case or
   * `scopePrefix` either, and each for one scope only.
   */
  scopeAliases?: Readonly<Record<string, readonly string[]>>;
  /** Scopes a renewed token must hold, or its connection is asked to reconnect. */
  renewalRequires?: readonly string[];
  /** `account`: revoking one token revokes the account's whole grant. */
  grant?: "account";
  /**
   * Where the token response names the host of each of the connector's
   * host templates (`{company}.example.com`): a JSON Pointer to a host or
   * an HTTPS origin, such as `/api_domain`. Connect checks it fits the
   * template before any request goes there.
   */
  hostsFrom?: Readonly<Record<string, string>>;
  /** How connect reads the account's own mail addresses as it connects. */
  addresses?: AddressesDeclaration;
  /**
   * A suite's extra grants (a pinned sign-in's only), by the platform's
   * name for what reads with them (`directory`, `documents`).
   */
  extraGrants?: Partial<Record<ExtraGrantName, ExtraGrantDeclaration>>;
  /**
   * How the signed-in account is named among the readers of its Brain
   * items (`brainItem`): by the address the sign-in reads (`address`) or
   * by its stable ID (`subject`). Required of a connector whose syncs
   * carry Brain items.
   */
  ownReader?: OwnReader;
} & (
  | { account: AccountDeclaration; idToken?: never }
  | { idToken: IdTokenDeclaration; account?: never }
);

/**
 * A read-only admin connection apart from the suite's own, with a client
 * of its own, signing in as the suite does: it asks for `scopes`, exactly,
 * and a token granted more, or short of `requires`, is refused. It is
 * shared only and takes no connector calls. `anyTenant`, the directory's
 * only: a flow for any organization signs in at the tenant `at` of the
 * suite's endpoints, with `params` instead of the suite's where given, and
 * is for the organization the ID token's `claim` names.
 */
export interface ExtraGrantDeclaration {
  /** Each scope it asks for, and what it allows. */
  scopes: Readonly<Record<string, string>>;
  requires: readonly string[];
  anyTenant?: {
    at: string;
    claim: string;
    params?: Readonly<Record<string, string>>;
  };
}

/**
 * How a sign-in reads the account's own mail addresses, which connect runs
 * with the token it just got, each time the account connects: those mail
 * is delivered to it at (`receives`), and those it may send as (`sends`),
 * only those the vendor vouches are the account's. Core counts mail at
 * them as the account's own. `routes` are the reads it sends, on the
 * hosts the credential goes to. Only a connector with a mail tool may
 * declare it, and only one of this release is read: connect reads none of
 * a connector added from a URL.
 */
export interface AddressesDeclaration {
  routes: readonly `GET ${string}`[];
  handler: (
    api: Api
  ) => Promise<{ receives: readonly string[]; sends: readonly string[] }>;
}

/**
 * A sign-in with a call (`auth.login`): the fields the person gives, each a
 * `v.string()`; the one that names the account, shown where the others
 * never are; the POST that signs in, to `url` with a body as JSON or as a
 * form, whose values are a field's placeholder (`"{password}"`, replaced by
 * the whole of what the person gave) or a constant; and where its answer
 * holds the session: a token at a JSON Pointer, sent in `header` after
 * `prefix`, or a cookie, sent as that cookie alone. `expiresIn` points at
 * the seconds the answer says it lasts.
 */
export interface LoginDeclaration<
  Fields extends Readonly<Record<string, AnySchema>>,
> {
  fields: Fields;
  account: Extract<keyof Fields, string>;
  request: { url: string } & (
    | {
        json: Readonly<Record<string, string | number | boolean | null>>;
        form?: never;
      }
    | { form: Readonly<Record<string, string>>; json?: never }
  );
  token: { from: string; header: string; prefix?: string } | { cookie: string };
  expiresIn?: string;
}

/**
 * A sign-in with several fields (`auth.fields`), each a `v.string()` the
 * person gives; the one that names the account, shown where the others
 * never are; and the headers every request carries: a field's placeholder
 * (`"{key}"`, replaced by the whole of what the person gave), a constant,
 * or `{ prefix, base64 }`, text with fields in it, sent in base64 after
 * `prefix`. Connect keeps them only once `check`, a GET with those headers,
 * answers with text or a number at the JSON Pointer `holds`.
 */
export interface FieldsDeclaration<
  Fields extends Readonly<Record<string, AnySchema>>,
> {
  fields: Fields;
  account: Extract<keyof Fields, string>;
  headers: Readonly<
    Record<string, string | { base64: string; prefix?: string }>
  >;
  check: { url: string; holds: string };
}

/** What `v.string()` declares, which each sign-in field is, with nothing added. */
const plainText = JSON.stringify(v.string().descriptor);

/** A sign-in's fields, by name; throws for one that isn't a plain `v.string()`. */
const fieldNames = (fields: Readonly<Record<string, AnySchema>>): string[] => {
  for (const [name, schema] of Object.entries(fields)) {
    if (JSON.stringify(schema.descriptor) !== plainText) {
      throw new Error(`${name}: a sign-in field is a plain v.string()`);
    }
  }
  return Object.keys(fields);
};

/** The sign-ins connect runs for a connector. Connector code never sees a token. */
export const auth = Object.freeze({
  /** OAuth 2.0 with the authorization code, PKCE and refresh. */
  oauth2: ({
    authorizeUrl,
    tokenUrl,
    revokeUrl,
    scopes,
    params,
    renewalRequires,
    refusedTenants,
    scopeAliases,
    hosts,
    addresses,
    extraGrants,
    ...rest
  }: OAuth2Declaration & Pick<ConnectorAuth, "hosts">): ConnectorAuth => ({
    ...(hosts === undefined ? {} : { hosts }),
    ...(addresses === undefined ? {} : { addresses }),
    signIn: {
      kind: "oauth2",
      authorizationEndpoint: authorizeUrl,
      tokenEndpoint: tokenUrl,
      ...(revokeUrl === undefined ? {} : { revocationEndpoint: revokeUrl }),
      scopes: Object.keys(scopes),
      ...(params === undefined ? {} : { authorizationParams: { ...params } }),
      ...(renewalRequires === undefined
        ? {}
        : { renewalRequires: [...renewalRequires] }),
      ...(refusedTenants === undefined
        ? {}
        : { refusedTenants: [...refusedTenants] }),
      ...(scopeAliases === undefined
        ? {}
        : {
            scopeAliases: Object.fromEntries(
              Object.entries(scopeAliases).map(([scope, aliases]) => [
                scope,
                [...aliases],
              ])
            ),
          }),
      ...(extraGrants === undefined
        ? {}
        : {
            extraGrants: Object.fromEntries(
              Object.entries(extraGrants).map(
                ([name, { scopes: asked, requires, anyTenant }]) => [
                  name,
                  {
                    scopes: Object.keys(asked),
                    requires: [...requires],
                    ...(anyTenant === undefined
                      ? {}
                      : {
                          anyTenant: {
                            at: anyTenant.at,
                            claim: anyTenant.claim,
                            ...(anyTenant.params === undefined
                              ? {}
                              : {
                                  authorizationParams: { ...anyTenant.params },
                                }),
                          },
                        }),
                  },
                ]
              )
            ),
          }),
      ...rest,
    },
  }),
  /** A key the person pastes, sent in `header`, after `prefix` if it has one. */
  apiKey: ({
    hosts,
    ...declaration
  }: {
    header: string;
    prefix?: string;
    account: AccountDeclaration;
    /** As `OAuth2Declaration.ownReader`: by the lookup's address or its `id`. */
    ownReader?: OwnReader;
  } & Pick<ConnectorAuth, "hosts">): ConnectorAuth => ({
    ...(hosts === undefined ? {} : { hosts }),
    signIn: { kind: "api_key", ...declaration },
  }),
  /**
   * A sign-in with a call (`LoginDeclaration`), which connect makes, holding
   * the fields and the session, and makes again when the session runs out.
   * Throws for a field that isn't a plain `v.string()`.
   */
  login: <const Fields extends Readonly<Record<string, AnySchema>>>({
    fields,
    hosts,
    ...declaration
  }: LoginDeclaration<Fields> &
    Pick<ConnectorAuth, "hosts">): ConnectorAuth => ({
    ...(hosts === undefined ? {} : { hosts }),
    signIn: { kind: "login", fields: fieldNames(fields), ...declaration },
  }),
  /**
   * Several fields the person gives, sent in headers on every request
   * (`FieldsDeclaration`). Throws for a field that isn't a plain
   * `v.string()`.
   */
  fields: <const Fields extends Readonly<Record<string, AnySchema>>>({
    fields,
    headers,
    hosts,
    ...declaration
  }: FieldsDeclaration<Fields> &
    Pick<ConnectorAuth, "hosts">): ConnectorAuth => ({
    ...(hosts === undefined ? {} : { hosts }),
    signIn: {
      kind: "fields",
      fields: fieldNames(fields),
      headers: { ...headers },
      ...declaration,
    },
  }),
});

/**
 * The vendor's own MCP server, which a connector serves: every tool its
 * `tools/list` names, classed by the rules. `registration` says how
 * Grasp gets a client there: `"dcr"`, the server registers it;
 * `"client"`, an admin enters the one its vendor issued, and `oauth` names
 * the vendor's sign-in where it is the same for every company; `"grasp"`,
 * Grasp's own app at the vendor, where the deployment has it, else one an
 * admin enters as for `"client"`, and it names the vendor's sign-in in
 * `oauth`; `{ header }`, each person types a key that goes in that header.
 */
export type McpDeclaration = McpServerDeclaration &
  (
    | GraspAppDeclaration
    | CompanyClientDeclaration
    | RegisteredDeclaration
    | KeyDeclaration
  );

interface McpServerDeclaration {
  /**
   * The server's URL, without credentials, query or fragment: https, or
   * plain http with `network: "company"`.
   */
  url: string;
  /**
   * Settings the server takes in its address's query, such as a read-only
   * mode, each name with one value: connect puts exactly these on every
   * request to the server, ordered by name, and its sign-in is for the
   * server at that address. Names are a letter then letters, digits, `_`,
   * `.` or `-`; values letters, digits, `_`, `.`, `~`, `,` or `-`; none
   * that signing in or the transport uses itself (`access_token`, `state`,
   * `resource` and the like). Changing them in a release asks everyone to
   * connect again.
   */
  query?: Readonly<Record<string, string>>;
  /**
   * `company`: the server sits inside the company's own network, reached
   * through the deployment's company network; it takes a key in a header.
   */
  network?: "company";
  /**
   * Its tools spend the company's money on each call, as a tool's own
   * `paid` says: `true` for every one, or every one `except` those named,
   * which cost nothing. A tool the vendor adds or renames is paid until
   * it is named here.
   */
  paid?: true | { except: string[] };
}

/**
 * The vendor's sign-in, each URL exactly as its metadata names it. The
 * client's secret goes nowhere else: a server whose metadata names another
 * issuer or endpoint is refused before anything is sent with it.
 * `revocationEndpoint` only where the vendor has one: left out, one its
 * metadata names is ignored, and nothing is revoked there.
 * `invalidGrantErrors` only where the vendor answers a refresh token that
 * is no good any more with error codes of its own, not the standard's
 * `invalid_grant`: those codes, each of which asks the person to sign in
 * again. `authorizationParams` only where the vendor's authorization
 * request takes a parameter of its own that people need, such as
 * `prompt: "select_account"` for its account picker: added to connect's
 * own there alone, never to a token, renewal or revocation request. Names
 * are lowercase letters, digits and `_`, none connect sets itself
 * (`client_id`, `redirect_uri`, `scope`, `state`, `resource` and the like);
 * values are printable ASCII, at most 256 characters.
 */
interface PinnedSignInDeclaration {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint?: string;
  invalidGrantErrors?: string[];
  authorizationParams?: Readonly<Record<string, string>>;
}

/** What any server signed in to with OAuth may say of its sign-in. */
interface OAuthDeclaration {
  /**
   * The scopes its sign-in asks for, each once: those of them the server
   * offers, never any other, and no sign-in at all where it offers none
   * of them. Left out, the sign-in asks for what the server offers: the
   * scopes its challenge names, else every one its metadata lists.
   */
  scopes?: string[];
}

/** A server signed in to with Grasp's own app at its vendor. */
interface GraspAppDeclaration extends OAuthDeclaration {
  registration: "grasp";
  oauth: PinnedSignInDeclaration;
  /**
   * Where the vendor counts the installations of Grasp's app that the
   * person who just signed in can reach: an HTTPS URL on the host of
   * `oauth`'s issuer or a name under it, which connect GETs with their
   * new token, and the JSON pointer to the number in its answer (`count`,
   * such as `/total_count`). Where the count is zero, and the deployment
   * names the app's install page, connect sends them there to install it,
   * and back. Each token of the pointer is letters, digits and `_`.
   * `accounts`, where the same answer lists the installations, says how to
   * read which accounts the app is installed on, for a connection's page:
   * the pointer to the list (`at`), and in each item, to the account's
   * name, to the value that says whether it is an organization or a
   * personal account (`kind`, with the value of each), to the value that
   * says whether the app reaches all of it or only what was selected there
   * (`reach`, with the value of each), and to where a suspended one says so
   * with `true` or a time (`suspended`). Each value is 1 to 64 letters,
   * digits, `_`, `.` or `-`.
   */
  installations?: {
    url: string;
    count: string;
    accounts?: {
      at: string;
      name: string;
      kind?: { at: string; organization: string; personal: string };
      reach?: { at: string; all: string; selected: string };
      suspended?: string;
    };
  };
}

/**
 * A server signed in to with the client each company registered at its
 * vendor: pinned wherever the vendor's sign-in is the same for every
 * company, unpinned only where each has its own.
 */
interface CompanyClientDeclaration extends OAuthDeclaration {
  registration: "client";
  oauth?: PinnedSignInDeclaration;
}

/** A server that registers the client itself, which pins no sign-in. */
interface RegisteredDeclaration extends OAuthDeclaration {
  registration: "dcr";
  oauth?: never;
}

/** A server each person types a key for, which has no OAuth sign-in. */
interface KeyDeclaration {
  registration: { header: string };
  oauth?: never;
  scopes?: never;
}

interface DeclarationBase {
  /** Stable lowercase identifier used by connections and permissions. */
  id: string;
  /** Display name, e.g. `Acme CRM`. */
  name: string;
  /** Public brand domain for the catalog logo, e.g. `acme.com`. Grants no network access. */
  domain?: string;
  /**
   * What a workflow can start on (`event`), and the records kept in step
   * with the vendor's (`sync`), by name.
   */
  events?: Readonly<Record<string, ConnectorEvent>>;
  catalog?: CatalogDeclaration;
}

/** How people discover a built-in connector. */
export interface CatalogDeclaration {
  /** Primary category in the Integrations filter. */
  category: CatalogGroup;
  /** Additional terms people can search for. */
  tags?: CatalogTag[];
  /** Products in the suite that people can find by name. */
  products?: string[];
  /**
   * Where the vendor hosts the accounts its server takes, when the server
   * takes those of one region alone; the page says so.
   */
  region?: CatalogRegion;
}

/** Keep the published manifest independent of the SDK's authoring names. */
const catalogOf = (catalog: CatalogDeclaration): ConnectorCatalogInput => {
  const { category, tags, products, region, ...extra } = catalog;
  if (Object.keys(extra).length > 0) {
    throw new Error(
      "A catalog entry takes only category, tags, products and region"
    );
  }
  return {
    group: category,
    categories: tags,
    products,
    ...(region !== undefined && { region }),
  };
};

/** A connector of its own tools, each a route of the vendor's API. */
interface ApiConnectorDeclaration extends DeclarationBase {
  mcp?: never;
  /**
   * Whose connections its calls get, and whose sign-in its `auth` is:
   * its `id` unless it says otherwise.
   */
  provider?: string;
  /** Every host it may reach, exactly. */
  hosts: readonly string[];
  /**
   * The path every route is under (`/api/v2`), or none: routes are
   * declared without it and the API puts it in front, so a version or an
   * `/api` prefix never names a tool.
   */
  base?: string;
  /**
   * The vendor's OpenAPI spec its tools are generated from, as the
   * generated file exports it. Connect's build holds the tools to it.
   */
  openapi?: DeclaredSpec;
  auth: ConnectorAuth;
  /**
   * How its vendor's error answers read, where they differ from
   * `{ error: { code } }` and 400 or 422 for a request refused as not
   * valid: so a caller sees the vendor's code, and a rate limit the
   * vendor answers with another status than 429 is one.
   */
  errors?: VendorErrors;
  tools: Readonly<Record<string, ConnectorTool>> | readonly ConnectorTool[];
}

/**
 * A connector that serves its vendor's MCP server: its tools are the
 * server's, and signing in is the server's, learned from it (RFC 9728 and
 * 8414) or a person's key. It has no hosts, `auth`, tools, events or
 * syncs of its own.
 */
interface McpConnectorDeclaration extends DeclarationBase {
  mcp: McpDeclaration;
  provider?: never;
  hosts?: never;
  base?: never;
  openapi?: never;
  auth?: never;
  errors?: never;
  tools?: never;
  events?: never;
}

export type ConnectorDeclaration =
  | ApiConnectorDeclaration
  | McpConnectorDeclaration;

const asJsonObject = (schema: Record<string, JsonValue>): JsonObject => schema;

/**
 * Throws if what a tool declares of files doesn't fit it: one that takes
 * files has exactly `attachments` as its `attachments` arg; one that
 * answers a file has the shape `contentAs` makes.
 */
const checkFiles = (
  name: string,
  declaration: {
    args: ValueShape;
    returns: AnySchema;
    takesFiles?: true;
    answersFile?: true;
  }
): void => {
  if (
    declaration.takesFiles === true &&
    declaration.args[attachmentsProperty] !== attachments
  ) {
    throw new Error(
      `${name}: a tool that takes files has the SDK's \`attachments\` as its \`attachments\` argument`
    );
  }
  if (
    declaration.answersFile === true &&
    !answersFileShape(
      declaration.args.as?.descriptor,
      declaration.returns.descriptor
    )
  ) {
    throw new Error(
      `${name}: a tool that answers a file takes \`as\` as text or base64, and answers \`name\`, \`contentType\`, \`encoding\` and \`content\``
    );
  }
};

/**
 * A tool's `mail`, as its manifest holds it, if it declares one. Throws
 * for recipients that aren't among its args.
 */
const mailOf = (
  name: string,
  mail: true | { recipients: readonly string[] } | undefined,
  properties: Readonly<Record<string, unknown>>
): Pick<ActionManifest, "mail"> => {
  if (mail === undefined) {
    return {};
  }
  if (mail === true) {
    return { mail };
  }
  if (
    mail.recipients.length === 0 ||
    !mail.recipients.every((arg) => Object.hasOwn(properties, arg))
  ) {
    throw new Error(`${name}: its mail's recipients are some of its args`);
  }
  return { mail: { recipients: [...mail.recipients] } };
};

/**
 * The files of a call of a write that takes files, sent as base64 by
 * SHA-256, checked against the digests its `attachments` arg names (which
 * `attachments` has checked): every part and no other, of the length and
 * the SHA-256 its entry says. Undefined when they aren't. Connect checks
 * the entries' names and total against the platform's attachment schema
 * before it sends a call; the isolate doesn't load that schema's Zod.
 */
const checkedFilesOf = async (
  named: Infer<typeof attachments>,
  sent: unknown
): Promise<Map<string, Uint8Array> | undefined> => {
  const encoded = sent ?? {};
  if (!isRecord(encoded)) {
    return undefined;
  }
  const files = new Map<string, Uint8Array>();
  try {
    for (const [sha256, base64] of Object.entries(encoded)) {
      if (typeof base64 !== "string") {
        return undefined;
      }
      files.set(sha256, fromBase64(base64));
    }
  } catch {
    return undefined;
  }
  return (await attachmentsMatch(named ?? [], Object.fromEntries(files)))
    ? files
    : undefined;
};

/** Whether a call's provenance fits what connect keeps of it. */
const provenanceFits = (ids: readonly string[]): boolean =>
  ids.length <= maxProvenanceItems &&
  ids.every((id) => id.length > 0 && id.length <= identifierMaxLength);

/**
 * A record's `field` (`id` unless named), as provenance names it: a
 * string, or a finite number as text.
 */
const idOf = (record: unknown, field = "id"): string[] => {
  const id: unknown =
    isRecord(record) && Object.hasOwn(record, field)
      ? record[field]
      : undefined;
  if (typeof id === "string") {
    return [id];
  }
  return typeof id === "number" && Number.isFinite(id) ? [String(id)] : [];
};

/**
 * The field of a tool's answer that is its provenance: `id`, or the one it
 * declares, which must be a string field of the answer.
 */
const idFieldOf = (
  name: string,
  declared: string | undefined,
  answer: { fields: Readonly<Record<string, { kind: string }>> }
): string => {
  if (
    declared !== undefined &&
    (!Object.hasOwn(answer.fields, declared) ||
      answer.fields[declared]?.kind !== "string")
  ) {
    throw new Error(`${name}: its idField is a string field of its answer`);
  }
  return declared ?? "id";
};

/**
 * What a read's answer says it read: the `id` of each of its `items` (a
 * list, as `page` answers one), or else its own `idField`, or nothing;
 * only its own `idField` for a tool that answers an item.
 */
const provenanceOf = (
  answer: JsonObject,
  item: boolean,
  idField: string
): string[] =>
  !item && Array.isArray(answer.items)
    ? answer.items.flatMap((each: unknown) => idOf(each))
    : idOf(answer, idField);

/**
 * The files a call may use: those of a write that takes files, checked
 * against its args' digests before anything uses them (a part missing,
 * extra, of another length or hashing to another digest fails the call).
 * A tool that takes none is sent none, and neither is a lookup.
 */
const callFilesOf = async (
  takesFiles: boolean,
  meta: CallMeta,
  value: object
): Promise<Map<string, Uint8Array> | CallResult> => {
  if (meta.find) {
    return new Map();
  }
  if (!takesFiles) {
    return meta.attachments === undefined
      ? new Map()
      : failure("Invalid input: this tool takes no files");
  }
  const named = attachments["~standard"].validate(
    Reflect.get(value, attachmentsProperty)
  );
  const files =
    named.issues === undefined
      ? await checkedFilesOf(named.value, meta.attachments)
      : undefined;
  return files ?? failure("Invalid input: the attached files don't match");
};

type Change = Parameters<ToolCall["changed"]>[0];

/** Whether a change fits what connect keeps (`maxChangeBytes`). */
const changeFits = (change: Change): boolean =>
  new TextEncoder().encode(JSON.stringify(change)).byteLength <= maxChangeBytes;

/**
 * The result of a call that answered `output` and reported `changes`:
 * the answer, checked against `returns`, with its provenance and its
 * change. One that isn't what the tool declares fails, and a write that
 * got this far sent its write: it went through, but what it made can't be
 * told.
 */
const resultOf = (
  output: unknown,
  changes: readonly Change[],
  {
    returns,
    readOnly,
    answersItem,
    idField,
  }: {
    returns: AnySchema;
    readOnly: boolean;
    answersItem: boolean;
    idField: string;
  }
): CallResult => {
  const checked = returns["~standard"].validate(output);
  const answer =
    checked.issues === undefined && isRecord(checked.value)
      ? checked.value
      : undefined;
  // A write's answer is what it made or changed, which it didn't read.
  const provenance =
    answer === undefined || !readOnly
      ? []
      : provenanceOf(answer, answersItem, idField);
  const [change, ...more] = changes;
  if (
    answer === undefined ||
    !provenanceFits(provenance) ||
    (answersItem && provenance.length !== 1) ||
    more.length > 0 ||
    (change !== undefined && !changeFits(change))
  ) {
    return failure(
      "The connector's result isn't what it declares",
      undefined,
      readOnly ? "failed" : "outcomeUnknown"
    );
  }
  // Connect reads structured content only, so the output isn't sent a
  // second time as text.
  return {
    content: [],
    structuredContent: answer,
    _meta: {
      [provenanceMetaKey]: provenance,
      ...(change === undefined ? {} : { [changeMetaKey]: change }),
    },
  };
};

/**
 * A tool's card, as its manifest holds it, if it declares one. Throws for
 * a field whose arg isn't among its args, or names one twice.
 */
const describeOf = (
  name: string,
  describe:
    | {
        title: string;
        fields: readonly { label: string; arg: string }[];
        shows?: ActionShows;
      }
    | undefined,
  properties: Readonly<Record<string, unknown>>
): Pick<ActionManifest, "describe"> => {
  if (describe === undefined) {
    return {};
  }
  const args = describe.fields.map(({ arg }) => arg);
  if (
    !args.every((arg) => Object.hasOwn(properties, arg)) ||
    new Set(args).size !== args.length
  ) {
    throw new Error(
      `${name}: its card describes only its own input properties, each once`
    );
  }
  return {
    describe: {
      title: describe.title,
      fields: describe.fields.map(({ label, arg }) => ({ label, input: arg })),
      ...(describe.shows === undefined ? {} : { shows: describe.shows }),
    },
  };
};

/** The descriptor of each argument in `shape`. */
const descriptorsOf = (
  shape: ValueShape
): Readonly<Record<string, ValueDescriptor>> =>
  Object.fromEntries(
    Object.entries(shape).map(([name, schema]) => [name, schema.descriptor])
  );

/** A declared tool as the runtime's server serves it, built whole. */
const builtTool = <
  Args extends ValueShape,
  Returns extends AnySchema,
  Routes extends readonly RouteText[],
>(
  connector: ApiConnector,
  name: string,
  declaration: HandledTool<Args, Returns, Routes>,
  get?: HttpGet
): Tool => {
  const { readOnly, reach, resource, handler } = declaration;
  const redirects: Readonly<Record<string, readonly string[] | undefined>> =
    declaration.redirects ?? {};
  const routes: Route[] = declaration.routes.map((route) => {
    const hosts = Object.hasOwn(redirects, route)
      ? redirects[route]
      : undefined;
    return {
      ...routeOf(route, connector.hosts, connector.base),
      ...(hosts === undefined ? {} : { redirects: [...hosts] }),
    };
  });
  const args = v.object(declaration.args);
  const { returns } = declaration;
  if (returns.descriptor.kind !== "object" || returns.descriptor.nullable) {
    throw new Error(`${name}: it returns an object`);
  }
  const inputSchema = asJsonObject(jsonSchemaOf(args.descriptor));
  const outputSchema = asJsonObject(
    jsonSchemaOf(returns.descriptor, { exact: true })
  );
  if (!isClosed(inputSchema)) {
    throw new Error(`${name}: its args must be strict objects throughout`);
  }
  const properties = isRecord(inputSchema.properties)
    ? inputSchema.properties
    : {};
  if (resource !== undefined && !isResourceField(properties[resource])) {
    throw new Error(`${name}: its resource must be a string argument`);
  }
  checkFiles(name, declaration);
  const idField = idFieldOf(name, declaration.idField, returns.descriptor);
  const mail = mailOf(name, declaration.mail, properties);
  const takesFiles = declaration.takesFiles === true;
  const answersItem = declaration.answersItem === true;
  const plan =
    get === undefined
      ? undefined
      : httpRead(
          get,
          args.descriptor,
          returns.descriptor,
          declaration.idField,
          answersItem
        );
  const action: ActionManifest = {
    ...(connector.errors === undefined && plan !== undefined
      ? { http: plan }
      : {}),
    description: declaration.description,
    routes,
    readOnly,
    reach,
    recovery: recoveryOf(name, declaration),
    resource: resource ?? null,
    input: Object.keys(properties),
    ...(declaration.answersFile === true ? { answersFile: true as const } : {}),
    ...(answersItem ? { answersItem: true as const } : {}),
    ...(takesFiles ? { takesFiles: true as const } : {}),
    ...(declaration.paid === true ? { paid: true as const } : {}),
    ...mail,
    ...describeOf(name, declaration.describe, properties),
    contract: toolContractOf(
      descriptorsOf(declaration.args),
      returns.descriptor,
      takesFiles
    ),
  };
  const reads = routes.filter(({ method }) => !isWriteMethod(method));
  const find =
    declaration.readOnly || declaration.find === undefined
      ? undefined
      : declaration.find;
  const call = async (
    input: unknown,
    metadata: unknown,
    transport?: ApiTransport
  ): Promise<CallResult> => {
    const parsed = args["~standard"].validate(input);
    if (parsed.issues !== undefined) {
      return failure(`Invalid input: ${issuesText(parsed.issues)}`);
    }
    // Connect authorized the original ID. Neither schema normalization nor
    // URL encoding (which replaces lone surrogates) may change it.
    if (get !== undefined && resource !== undefined) {
      const supplied = isRecord(input) ? input[resource] : undefined;
      if (
        supplied !== Reflect.get(parsed.value, resource) ||
        (typeof supplied === "string" && !supplied.isWellFormed())
      ) {
        return failure("Invalid input: the GET must preserve its resource ID");
      }
    }
    const meta = callMetaOf(metadata);
    const files = await callFilesOf(takesFiles, meta, parsed.value);
    if (!(files instanceof Map)) {
      return files;
    }
    const changes: Change[] = [];
    const changed = (change: Change): void => {
      changes.push(change);
    };
    let output: unknown;
    if (meta.find) {
      const looked = await lookUp(
        find === undefined
          ? undefined
          : async (data: typeof parsed.value, effect: { key: string }) => {
              const found = await find(
                data,
                apiFor(connector, reads, transport).api,
                {
                  key: effect.key,
                  stamp: meta.stamp,
                  changed,
                }
              );
              return found === null ? null : { output: found };
            },
        parsed.value,
        meta.key
      );
      if (!("output" in looked)) {
        return looked;
      }
      ({ output } = looked);
    } else {
      const { api, wrote } = apiFor(connector, routes, transport);
      try {
        output = await handler(
          {
            api,
            call: {
              key: meta.key,
              stamp: meta.stamp,
              confirmed: meta.confirmed,
              files,
              changed,
            },
          },
          parsed.value
        );
      } catch (error) {
        // Once its write may have done something, whatever the handler
        // throws leaves the outcome unknown: a read's refusal rethrown
        // after the write can't say that nothing, or nothing yet, was done.
        return runFailure(
          wrote() && error instanceof ToolError && !error.outcomeUnknown
            ? new ToolError("The action's outcome is unknown", {
                outcomeUnknown: true,
              })
            : error,
          readOnly
        );
      }
    }
    return resultOf(output, changes, {
      returns,
      readOnly,
      answersItem,
      idField,
    });
  };
  return {
    name,
    action,
    description: {
      name,
      description: declaration.description,
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: readOnly,
        destructiveHint: !readOnly,
        openWorldHint: true,
      },
      _meta: resource === undefined ? {} : { [resourceMetaKey]: resource },
    },
    call,
  };
};

const isHandled = <
  Args extends ValueShape,
  Returns extends AnySchema,
  Routes extends readonly RouteText[],
>(
  input: ToolDeclaration<Args, Returns, Routes>
): input is HandledTool<Args, Returns, Routes> =>
  typeof input.handler === "function";

/**
 * A tool: one route of the vendor's API. Throws if it declares more than
 * one write, both `repeatable` and `find`, or redirects for anything but
 * a GET route of its own.
 */
export const tool = <
  const Args extends ValueShape,
  const Returns extends AnySchema,
  const Routes extends readonly RouteText[],
  const ReadOnly extends boolean,
>(
  input: ToolDeclaration<Args, Returns, Routes> & { readOnly: ReadOnly }
): ConnectorTool<ReadOnly> => {
  if (!isHandled(input) && input.answersFile !== undefined) {
    throw new Error("File responses require a function handler");
  }
  if (
    !isHandled(input) &&
    (input.routes !== undefined ||
      input.redirects !== undefined ||
      !input.readOnly)
  ) {
    throw new Error(
      "A declarative GET must be read-only and declares its own route"
    );
  }
  const get = isHandled(input) ? undefined : input.handler;
  const declaration: HandledTool<Args, AnySchema> = isHandled(input)
    ? input
    : {
        ...input,
        routes: [`GET ${input.handler.path}`],
        handler: async ({ api }, args) =>
          await runGet(api, input.handler, args, input.returns),
      };
  checkOneWrite(
    "A tool",
    declaration.routes.map((route) => ({ method: methodOf(route) }))
  );
  recoveryOf("A tool", declaration);
  const routes: readonly string[] = declaration.routes;
  for (const route of Object.keys(declaration.redirects ?? {})) {
    if (!routes.includes(route) || methodOf(route) !== "GET") {
      throw new Error(
        `"${route}": a tool's redirects are for its own GET routes`
      );
    }
  }
  return {
    readOnly: input.readOnly,
    resource: declaration.resource,
    scopes: declaration.scopes ?? [],
    routes: declaration.routes,
    args: descriptorsOf(declaration.args),
    returns: declaration.returns.descriptor,
    serve: (name, connector) => builtTool(connector, name, declaration, get),
  };
};

/** A connector written on the SDK: its server, and what it declares. */
interface DefinedConnector extends Connector {
  readonly declaration: RegisteredConnector;
}

/**
 * A sign-in's reader of the account's addresses (`AddressesDeclaration`),
 * as its connector's server runs it. Throws for a route off its hosts.
 */
const addressesReaderOf = (
  { routes: declared, handler }: AddressesDeclaration,
  connector: ApiConnector
): AddressesReader => {
  const routes = declared.map((route) =>
    routeOf(route, connector.hosts, connector.base)
  );
  return {
    routes,
    read: async (transport) => {
      const { receives, sends } = await handler(
        apiFor(connector, routes, transport).api
      );
      return { receives: [...receives], sends: [...sends] };
    },
  };
};

type RegisteredConnector =
  | (Omit<ApiConnectorDeclaration, "tools"> & {
      tools: Readonly<Record<string, ConnectorTool>>;
    })
  | McpConnectorDeclaration;
const isToolArray = (
  entries: ApiConnectorDeclaration["tools"]
): entries is readonly ConnectorTool[] => Array.isArray(entries);

/** Leave name maps untouched: OpenAPI tools are getters, built only on use. */
const registeredTools = (
  declarations: ApiConnectorDeclaration["tools"]
): Readonly<Record<string, ConnectorTool>> => {
  if (!isToolArray(declarations)) {
    return declarations;
  }
  const tools: Record<string, ConnectorTool> = {};
  for (const entry of declarations) {
    const name = registeredName(entry.routes, entry.returns);
    if (Object.hasOwn(tools, name)) {
      throw new Error(`Duplicate tool: ${name}`);
    }
    tools[name] = entry;
  }
  return tools;
};

/** A local reference must have exactly one public name. Never force unrelated lazy getters. */
const actionName = (
  tools: Readonly<Record<string, ConnectorTool>>,
  action: string | ConnectorTool
): string => {
  if (typeof action === "string") {
    return action;
  }
  const names = Object.keys(tools).filter(
    (name) => Object.getOwnPropertyDescriptor(tools, name)?.value === action
  );
  const [name] = names;
  if (name === undefined || names.length !== 1) {
    throw new Error(
      "A referenced tool must be registered exactly once on this connector"
    );
  }
  return name;
};

/**
 * A connector: its manifest, and the MCP server connect runs it as. Throws
 * if a tool breaks the connector contract (a route to a host it doesn't
 * list, args that aren't strict, a scope its sign-in doesn't ask for), or
 * an event or a sync isn't carried by one of its own read-only tools.
 */
export const defineConnector = (
  definition: ConnectorDeclaration
): DefinedConnector => {
  const declaration: RegisteredConnector =
    definition.mcp === undefined
      ? { ...definition, tools: registeredTools(definition.tools) }
      : definition;
  const {
    id,
    name,
    domain,
    catalog,
    hosts = [],
    base,
    errors,
    tools = {},
    events = {},
  } = declaration;

  if (typeof id !== "string" || typeof name !== "string") {
    throw new TypeError("A connector needs a stable id and a display name");
  }
  if (
    domain !== undefined &&
    (typeof domain !== "string" || !reachableHost(domain))
  ) {
    throw new Error(
      "A connector's domain must be a public domain, e.g. acme.com"
    );
  }

  // An MCP server's sign-in is its own, sent by connect's MCP client: no
  // credential of a connection goes through the egress.
  const credentialHosts =
    declaration.mcp === undefined
      ? (declaration.auth.hosts ?? (hosts.length === 1 ? hosts : undefined))
      : [];
  // None is refused below, after its tools and events are served: a route
  // to a host it doesn't list says so before anything about where its
  // credential goes, and nothing served is used once it is refused.
  const connector: ApiConnector = {
    title: name,
    hosts,
    credentialHosts: credentialHosts ?? [],
    base,
    errors,
  };
  // Each tool by its name, read and built when first served: outside a
  // connector's isolate that is now, so `defineConnector` throws for a tool
  // that breaks the contract (manifest-check.ts). In the isolate it is when
  // a call reads it: only the tool it calls, or every tool's description
  // for `tools/list`. Generated tools are getters (the compiler's
  // openapi-source.ts), so an unread one costs nothing.
  const served = Object.keys(tools).map((toolName): Tool => {
    const build = builtOnce(() => {
      const each = tools[toolName];
      if (each === undefined) {
        throw new Error(`${toolName} isn't a tool`);
      }
      return each.serve(toolName, connector);
    });
    return {
      name: toolName,
      get action() {
        return build().action;
      },
      get description() {
        return build().description;
      },
      call: async (input, meta, transport) =>
        await build().call(input, meta, transport),
    };
  });
  // An event reads through its read action alone, so on its own it reads
  // only what that tool's rules let it (tool-rules.ts): never a write,
  // never a path that delivers to people.
  const servedEvents = Object.entries(events).map(([eventName, each]) => {
    const action = actionName(tools, each.action);
    const read = Object.hasOwn(tools, action) ? tools[action] : undefined;
    if (read === undefined || !read.readOnly) {
      throw new Error(
        `${eventName}: ${each.kind === "sync" ? "a sync" : "an event"} is carried by one of the connector's own read-only tools, which ${action} isn't`
      );
    }
    return each.serve(eventName, {
      ...connector,
      read: { action, routes: read.routes, resource: read.resource },
    });
  });
  if (credentialHosts === undefined) {
    throw new Error(
      "The connector has several hosts: its auth names those its credential goes to (hosts)"
    );
  }
  const reader =
    declaration.mcp === undefined ? declaration.auth.addresses : undefined;
  // Read only when asked: a generated connector's tools are getters, and
  // a call's isolate reads only the tool it calls (above).
  const shapes = (): DeclaredShapes => ({
    ...(domain === undefined ? {} : { domain }),
    ...(base === undefined ? {} : { base }),
    ...(declaration.openapi === undefined
      ? {}
      : { openapi: declaration.openapi }),
    tools: Object.fromEntries(
      Object.entries(tools).map(([toolName, { routes, args, returns }]) => [
        toolName,
        { routes, args, returns },
      ])
    ),
  });
  // Assigned, not spread: spreading would read the manifest, which an
  // isolate builds only when it is read.
  return Object.assign(
    serveConnector(
      {
        name: id,
        title: name,
        ...(catalog === undefined ? {} : { catalog: catalogOf(catalog) }),
        provider: declaration.provider ?? id,
        ...(declaration.mcp === undefined
          ? { signIn: { ...declaration.auth.signIn, name } }
          : { mcp: declaration.mcp }),
        // Read when the manifest is built, which reads every tool.
        get scopes() {
          return [
            ...new Set(Object.values(tools).flatMap((each) => each.scopes)),
          ];
        },
        hosts,
        credentialHosts,
      },
      served,
      servedEvents,
      reader === undefined ? undefined : addressesReaderOf(reader, connector),
      shapes
    ),
    { declaration }
  );
};
