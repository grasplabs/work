import {
  mcpConnectorSource,
  urlConnectorFields,
} from "@grasp-os/compiler/connector-source";
import type { McpConnectorFields } from "@grasp-os/compiler/connector-source";
import { mcpManifestSchema } from "@grasp-os/runtime/connector";
import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import { connectionErrors } from "@grasp-os/shared/connections-api";
import { addConnectorSchema } from "@grasp-os/shared/connectors";
import type {
  AddBuiltConnector,
  AddConnector,
} from "@grasp-os/shared/connectors";
import type { Authority } from "@grasp-os/shared/permissions";
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, vi } from "vite-plus/test";
import { z } from "zod";

import builtCode from "#test-url-connector";

import {
  agentFor,
  classesNow,
  clientOrigin,
  connectWith,
  originOf,
  signedAs,
  someone,
} from "./connect.ts";
import type { Call } from "./connect.ts";
import { linearCopyOrigin, linearMcpFake } from "./linear-mcp-fake.ts";
import type { LinearMcpFake } from "./linear-mcp-fake.ts";
import { asFetchAnswers } from "./redirects.ts";
import { urlConnectorPlaceholders } from "./url-connector-placeholders.ts";

// The internet as the tests of connectors served through an MCP server
// see it (src/mcp/mcp-connectors.ts, threat model on GRA-1375): Linear's MCP
// server (test/linear-mcp-fake.ts), which the built-in Linear serves; the
// same server at an address of its own, which admins add by its URL; any
// other server a test stands up by its origin; and the DNS resolver
// connect asks when an admin adds one.

/**
 * Linear's server at an address of its own, as a company might run a
 * server like it: what the tests of a connector made from a URL add, since
 * Linear's own address is the built-in Linear's. Put back before each
 * test.
 */
export const linear = linearMcpFake(linearCopyOrigin);

/** Linear's own server, which the built-in Linear serves. */
export const linearItself = linearMcpFake();

/** Other servers a test stands up, by origin. */
export const servers = new Map<
  string,
  (request: Request) => Response | Promise<Response>
>();

/**
 * What the fake DNS answers for one record type: its addresses, a 503 of
 * the resolver itself, or SERVFAIL (DNS status 2).
 */
type Records = string[] | "unavailable" | "servfail";

/**
 * What each name resolves to, as the fake DNS answers: its A records
 * alone, with no AAAA, or each type's answer.
 */
export const dns = new Map<string, string[] | { A: Records; AAAA: Records }>();

/** Every request that left connect but the DNS lookups, as sent, its body as text. */
export const sent: {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}[] = [];

/** The DNS resolver's JSON answer for `url`'s name and type. */
const resolve = (url: URL): Response => {
  const name = url.searchParams.get("name") ?? "";
  const type = url.searchParams.get("type") === "AAAA" ? "AAAA" : "A";
  const all = dns.get(name);
  if (all === undefined) {
    return Response.json({ Status: 3 });
  }
  const records = Array.isArray(all) ? { A: all, AAAA: [] }[type] : all[type];
  if (records === "unavailable") {
    return new Response("unavailable", { status: 503 });
  }
  if (records === "servfail") {
    return Response.json({ Status: 2 });
  }
  return Response.json({
    Status: 0,
    Answer: records.map((data) => ({
      name,
      type: type === "A" ? 1 : 28,
      TTL: 60,
      data,
    })),
  });
};

/** Stands the internet up for each test of the file. */
export const mcpInternet = (): void => {
  beforeEach(async () => {
    // Each test adds its servers again, to a server that forgot it.
    await env.DB.batch([
      env.DB.prepare("DELETE FROM connector_blocked_tools"),
      env.DB.prepare("DELETE FROM connectors"),
      // A client's versions are never deleted (migration 0056), and
      // each client connector test has its own.
      env.DB.prepare("DELETE FROM connector_versions WHERE number IS NULL"),
    ]);
    linear.reset();
    linearItself.reset();
    servers.clear();
    sent.length = 0;
    dns.clear();
    dns.set(new URL(linear.origin).hostname, ["34.120.10.2"]);
    dns.set(new URL(linearItself.origin).hostname, ["34.120.10.1"]);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      // As `fetch` does: nothing leaves once its deadline passed.
      request.signal.throwIfAborted();
      if (url.hostname === "cloudflare-dns.com") {
        return resolve(url);
      }
      sent.push({
        method: request.method,
        url: url.href,
        headers: Object.fromEntries(request.headers),
        body: await request.clone().text(),
      });
      const fake = [linear, linearItself].find(
        (each) => each.origin === url.origin
      );
      if (fake !== undefined) {
        return await asFetchAnswers(
          request,
          async () => await fake.handle(request)
        );
      }
      const server = servers.get(url.origin);
      return server === undefined
        ? new Response("Not Found", { status: 404 })
        : await asFetchAnswers(request, async () => await server(request));
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
};

/**
 * `server`'s metadata at `path` from now on, as `change` makes it, on top of
 * what an earlier call changed.
 */
export const answeringMetadata = (
  server: LinearMcpFake,
  path: string,
  change: (metadata: Record<string, unknown>) => Record<string, unknown>
): void => {
  const { handle: own } = server;
  const spy = vi.spyOn(server, "handle");
  const handle = spy.getMockImplementation() ?? own;
  spy.mockImplementation(async (request) => {
    const answer = await handle(request);
    if (new URL(request.url).pathname !== path) {
      return answer;
    }
    const metadata: Record<string, unknown> = await answer.json();
    return Response.json(change(metadata));
  });
};

export const admin = (): ConnectionPerson => someone("admin");

const literal = (value: string): string => JSON.stringify(value);

/**
 * What a core sends connect for the connector `fields` describe, with
 * `origin` as the deployment's, and the `client` an admin entered: its
 * source generated from the fields, and its code as the compiler built it
 * with placeholders (global-setup.ts `writeUrlConnector`), each field put
 * in its placeholder's place as a JSON string literal, which is a
 * JavaScript one. Nothing of it is checked here: what connect refuses of
 * it is connect's own.
 */
export const builtConnector = (
  person: ConnectionPerson,
  fields: McpConnectorFields,
  {
    origin = clientOrigin,
    client,
  }: { origin?: string; client?: AddBuiltConnector["client"] } = {}
): AddBuiltConnector => {
  const { name, title, mcp } = fields;
  const { registration } = mcp;
  const filled: [string, string][] = [
    [urlConnectorPlaceholders.name, literal(name)],
    [urlConnectorPlaceholders.title, literal(title)],
    [urlConnectorPlaceholders.url, literal(new URL(mcp.url).href)],
    [
      urlConnectorPlaceholders.registration,
      // The value of `registration` in the code's `mcp` object literal,
      // so the `network` beside it is written after it there.
      `${
        typeof registration === "string"
          ? literal(registration)
          : `{header:${literal(registration.header)}}`
      }${mcp.network === "company" ? ',network:"company"' : ""}`,
    ],
  ];
  let code = builtCode;
  for (const [placeholder, value] of filled) {
    code = code.replace(literal(placeholder), () => value);
  }
  return {
    person,
    origin,
    id: name,
    source: mcpConnectorSource(fields),
    code,
    compiler: "test",
    ...(client === undefined ? {} : { client }),
  };
};

/** An ID for a connector made from a URL, as core makes one. */
export const urlConnectorId = (): string =>
  `mcp_${crypto.randomUUID().replaceAll("-", "")}`;

/**
 * What core sends connect when `person` asks for the connector `request`
 * names (core's connections/connections.ts `addConnector`), with `origin` as
 * the deployment's: refused, as core refuses them, for fields that aren't a
 * connector's; it leaves the role for connect to refuse.
 */
export const generatedConnector = (
  person: ConnectionPerson,
  request: AddConnector,
  origin: string = clientOrigin
): AddBuiltConnector => {
  const parsed = addConnectorSchema.safeParse(request);
  if (!parsed.success) {
    throw connectionErrors.create("connection.invalid");
  }
  const fields = urlConnectorFields(urlConnectorId(), parsed.data);
  if (!mcpManifestSchema.safeParse(fields.mcp).success) {
    throw connectionErrors.create("connection.invalid");
  }
  const { auth } = parsed.data;
  return builtConnector(person, fields, {
    origin,
    ...(auth.kind === "oauth" && auth.client !== undefined
      ? { client: auth.client }
      : {}),
  });
};

/** Adds Linear's server as a connector, as `person` would: its ID. */
export const addLinear = async (
  person: ConnectionPerson = admin(),
  url: string = linear.url,
  name = "Linear"
): Promise<string> => {
  const { id } = await exports.default.addConnector(
    generatedConnector(person, { name, url, auth: { kind: "oauth" } })
  );
  return id;
};

/** Starts connecting `person` to `connector`: Linear's sign-in URL. */
export const startLinear = async (
  connector: string,
  person: ConnectionPerson,
  scope: "personal" | "shared" = "personal"
): Promise<string> => {
  const { url } = await exports.default.startConnection({
    person,
    provider: connector,
    scope,
    origin: clientOrigin,
    returnTo: "/connectors",
  });
  return url;
};

/**
 * Connects `person` to `connector` end to end, as their browser and core
 * would: start, consent at its `server`, come back with its answer.
 */
export const connectLinear = async (
  connector: string,
  person: ConnectionPerson,
  scope: "personal" | "shared" = "personal",
  server: LinearMcpFake = linear
): Promise<string> => {
  const { code, state, iss } = server.consent(
    await startLinear(connector, person, scope)
  );
  const { connectionId } = await exports.default.finishConnection({
    ...classesNow,
    person,
    state,
    code,
    iss,
  });
  return connectionId;
};

/** A held action as `listPendingActions` shows it. */
type HeldAction = Awaited<
  ReturnType<typeof exports.default.listPendingActions>
>[number];

/** A chat's agent acting for `person`, where connect holds writes. */
export const chatAgent = (person: ConnectionPerson): Authority =>
  agentFor(person.userId, "agent-chat", "interactive");

/**
 * Confirms the one action held for `person`, as they would in Grasp, or
 * `listed`, the one they were shown earlier.
 */
export const confirmHeld = async (
  person: ConnectionPerson,
  authority: Authority,
  call: Pick<Call, "connectionId" | "action">,
  listed?: HeldAction,
  db?: D1Database
) => {
  const [waiting] =
    listed === undefined
      ? await exports.default.listPendingActions(person, "grasp")
      : [listed];
  const connect = db === undefined ? exports.default : connectWith({ DB: db });
  return await connect.confirmAction({
    person,
    id: waiting?.id ?? "",
    inputHash: waiting?.inputHash ?? "",
    capability: await signedAs(authority, {
      ...call,
      idempotencyKey: waiting?.idempotencyKey,
      origin: originOf(authority),
      classesOn: classesNow.classes,
      decision: { kind: "confirm", pendingActionId: waiting?.id ?? "" },
    }),
  });
};

const rpcRequestSchema = z.object({ id: z.number(), method: z.string() });

/** The JSON-RPC request `request` carries: its ID and method. */
export const rpcOf = async (
  request: Request
): Promise<z.infer<typeof rpcRequestSchema>> =>
  rpcRequestSchema.parse(await request.clone().json());

/** An MCP server that takes a fixed key in `x-api-key`, with one read. */
export const keyServer = (origin: string, key: string): string => {
  dns.set(new URL(origin).hostname, ["34.120.10.3"]);
  servers.set(origin, async (request) => {
    if (request.headers.get("x-api-key") !== key) {
      return new Response(null, { status: 401 });
    }
    const { id, method } = await rpcOf(request);
    const result =
      method === "tools/list"
        ? {
            resultType: "complete",
            ttlMs: 300_000,
            tools: [
              {
                name: "list_notes",
                inputSchema: { type: "object", properties: {} },
              },
            ],
          }
        : {
            resultType: "complete",
            content: [{ type: "text", text: "[]" }],
          };
    return Response.json({ jsonrpc: "2.0", id, result });
  });
  return `${origin}/mcp`;
};

/** The code and details connect refused with, as core gets them. */
export const refusalOf = async (
  promise: Promise<unknown>
): Promise<{ code: string | undefined; details: unknown }> => {
  try {
    await promise;
  } catch (error) {
    return {
      code: connectionErrors.codeOf(error),
      details: error instanceof Error ? Reflect.get(error, "details") : null,
    };
  }
  throw new Error("Expected a refusal");
};

/**
 * A server at `origin` that signs people in, at `path`, whose issuer
 * registers no clients unless its metadata is changed to (`issuer`).
 */
export const signInServer = (
  origin: string,
  {
    path = "/mcp",
    resource = {},
    issuer = {},
  }: {
    path?: "/mcp" | "/";
    resource?: Record<string, unknown>;
    issuer?: Record<string, unknown>;
  } = {}
): string => {
  const url = `${origin}${path}`;
  dns.set(new URL(origin).hostname, ["34.120.10.4"]);
  servers.set(origin, (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === path) {
      return new Response(null, {
        status: 401,
        headers: { "www-authenticate": "Bearer" },
      });
    }
    if (
      pathname ===
      `/.well-known/oauth-protected-resource${path === "/" ? "" : path}`
    ) {
      return Response.json({
        resource: url,
        authorization_servers: [origin],
        ...resource,
      });
    }
    if (pathname === "/.well-known/oauth-authorization-server") {
      return Response.json({
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_post", "none"],
        ...issuer,
      });
    }
    return new Response("Not Found", { status: 404 });
  });
  return url;
};
