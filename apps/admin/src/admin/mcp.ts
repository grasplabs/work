/**
 * Grasp's admin as an MCP server, for Grasp's staff only (GRA-656): the
 * read-only tools of `@grasp-os/shared/admin/admin-tools`, served at
 * `POST /mcp` so Claude, ChatGPT or a bot can ask what the admin's pages
 * show. Threat model, and how each is closed:
 *
 * - Who can reach it. The route sits behind `withAccess` like every page
 *   (src/access.ts): the admin verifies the Access JWT itself, and
 *   without one, or with one Access never issued, for another application
 *   or naming no person (a service token), nothing here runs. An MCP
 *   client signs in through Access's Managed OAuth to the MCP's own
 *   Access application, on `/mcp` alone (`CF_ACCESS_MCP_AUD`), and
 *   holds the opaque OAuth access token Access issues for it; on each
 *   request Access turns that into the application's JWT, which is all
 *   the admin sees. Managed OAuth is on for that application alone, and
 *   stays off on the pages' one. There is no other credential, no token
 *   the admin keeps, and no key to leak.
 * - What that sign-in can do elsewhere. Nothing but read what the MCP
 *   shows: the admin takes its JWT on `/mcp` alone, never on a page, a
 *   server function or the live socket, and the deployer takes it for
 *   the grid read alone, never another read or an act
 *   (`@grasp-os/shared/access-token`, `staffOfToken`). So an
 *   outside MCP host, its logs or a staff member's bot holding the
 *   access token can ask what the MCP answers, and change nothing. Nor
 *   does `/mcp` take a JWT of the pages' application (a browser's, or
 *   one from `cloudflared access`), whose holder can act.
 * - A cross-site request riding a staff member's Access cookie. Only
 *   `POST /mcp` with a JSON body and no `Origin` is let past the admin's
 *   CSRF rule (`isMcpRequest`, src/access.ts): a browser sends `Origin`
 *   on every POST, so a page elsewhere can't call a tool with someone's
 *   cookie. A browser's own request from the admin keeps its `Origin`
 *   and takes the ordinary rule.
 * - A revoked staff member. Access stops them at the edge once they are
 *   out of its policy and their sessions are revoked; the admin checks
 *   expiry on every request, so the application's session length bounds
 *   any JWT already issued (decision D2 on GRA-656).
 * - A tool changing something, or saying what someone said. The tools
 *   are pure reads over the admin's views (`callAdminTool`): counts and
 *   team names, never interview text. This module adds no tool and holds
 *   no write path to the admin's database or to any core.
 * - Bad input. Each call's arguments are checked against the tool's own
 *   schema before anything is read; a bad one is a tool error that reads
 *   nothing.
 * - Cost. Listing reads nothing. A call naming one organization reads that
 *   one's core alone (`oneAsked`), any other every client once, a few at a
 *   time within the grid's deadline (`clientAdmins`), and each is limited
 *   per staff member (`ADMIN_MCP_RATE_LIMIT`, 30 a minute, each call one
 *   count): over it is a 429 that reads nothing. A request carries one
 *   message; a batch is refused, so no request holds more than one call.
 *   Cloudflare counts the limit per location, so a person whose requests
 *   reach several locations gets up to that much at each.
 * - What an answer says. It goes to an outside model, often beside tools
 *   that can act: its text carries ids, roles and numbers, a company's
 *   names only as data in its structured content, and no person's name
 *   at all (`callAdminTool`, decision D5 on GRA-656).
 *   The apps asked for name each app by an id nobody at a company wrote
 *   (`askedAppsForTools`); the app's name as a company asked for it is data in
 *   the structured content.
 * - Audit. Each call is recorded as `admin.mcp.call` by the staff member,
 *   before anything is read: the tool and the identifiers it was asked
 *   about, never free text beyond the organization asked for. Each core
 *   records its own `admin.snapshot.read` naming the same person.
 */
import "@tanstack/react-start/server-only";
import { Validator } from "@cfworker/json-schema";
import type { Schema } from "@cfworker/json-schema";
import type { Staff } from "@grasp-os/shared/access-token";
import type { AskedApp } from "@grasp-os/shared/admin/admin-integrations";
import {
  ADMIN_MCP_INSTRUCTIONS,
  ADMIN_TOOLS,
  callAdminTool,
  severalFit,
} from "@grasp-os/shared/admin/admin-tools";
import type { AdminToolAnswer } from "@grasp-os/shared/admin/admin-tools";
import type { AdminView } from "@grasp-os/shared/admin/admin-view";
import type { GridRow } from "@grasp-os/shared/deployer/organizations";
import { log } from "@grasp-os/shared/log";
import { boundedText } from "@grasp-os/shared/request-body";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { adminCaller } from "../clients/admin-call.ts";
import { clientAdmins } from "../clients/admin.ts";
import type { AdminReadOptions } from "../clients/admin.ts";
import { directoryOf } from "../clients/directory.ts";
import { audit, adminDatabase } from "../db/act.ts";
import { askedAppsForTools } from "./apps-asked.ts";
import { pipelineRead } from "./pipeline-read.ts";
import { organizationsOf, unansweredNote } from "./views.ts";
import { plural } from "./words.ts";

/** Where the admin's MCP is served. */
export const adminMcpPath = "/mcp";

/** The most a request's body may be: one JSON-RPC message. */
const maxBodyBytes = 64 * 1024;

/** The longest organization name or id a call's audit keeps. */
const maxAuditedText = 100;

/** A tool's input schema as the validator takes it: plain JSON Schema. */
const schemaOf = (inputSchema: object): Schema =>
  // SAFETY: each `inputSchema` in ADMIN_TOOLS is a literal JSON Schema
  // object (`type`, `properties`, `required`, `additionalProperties`).
  inputSchema;

/** Each served tool's argument check, compiled once per isolate. */
const validators = new Map<string, Validator>(
  ADMIN_TOOLS.map((tool) => [
    tool.name,
    new Validator(schemaOf(tool.inputSchema), "2020-12"),
  ])
);

/** What a call's audit keeps of its arguments: the identifiers, bounded. */
const auditedArguments = (
  input: Record<string, unknown>
): Record<string, string> =>
  Object.fromEntries(
    ["organization", "phase", "measure"].flatMap((key) => {
      const value = input[key];
      return typeof value === "string"
        ? [[key, value.slice(0, maxAuditedText)]]
        : [];
    })
  );

/** A tool's answer as MCP carries it. */
const resultOf = (answer: AdminToolAnswer): CallToolResult => ({
  content: [{ type: "text", text: answer.text }],
  ...(answer.structured === undefined
    ? {}
    : { structuredContent: answer.structured }),
  ...(answer.failed === true ? { isError: true } : {}),
});

const toolError = (text: string): CallToolResult => ({
  content: [{ type: "text", text }],
  isError: true,
});

/** What answering a call takes, apart from the staff member. */
export interface AdminMcpOptions {
  /** How every client is read: the grid's limits, unless a test says otherwise. */
  reads?: AdminReadOptions;
  /** The day the digest counts to; today, in UTC, unless a test says otherwise. */
  today?: () => string;
}

/**
 * The one client whose id, or else whole name, as the admin has them, is
 * `asked`, so no other's core is asked or records a read; or why it can't
 * be told, for a name two share or one that has left. Undefined for
 * anything looser (a part of a name, or one only its core has): finding
 * that takes reading them all.
 */
const oneAsked = (
  rows: readonly GridRow[],
  asked: unknown
): GridRow | string | undefined => {
  if (typeof asked !== "string") {
    return undefined;
  }
  const wanted = asked.trim().toLowerCase();
  const byId = rows.filter(({ id }) => id.toLowerCase() === wanted);
  const fits =
    byId.length > 0
      ? byId
      : rows.filter(({ name }) => name.toLowerCase() === wanted);
  const [one] = fits;
  if (fits.length > 1) {
    return severalFit(fits.map(({ id }) => id));
  }
  return one?.status === "offboarded"
    ? `Organization ${one.id} is offboarded.`
    : one;
};

/**
 * Every one of `rows` whose core answered, as the admin's pages see it now,
 * and how many cores did not answer.
 */
const viewsNow = async (
  env: Env,
  staff: Staff,
  rows: readonly GridRow[],
  reads: AdminReadOptions | undefined
): Promise<{
  views: AdminView[];
  apps: AskedApp[];
  unanswered: number;
}> => {
  const admins = await clientAdmins(
    env,
    staff,
    rows,
    await adminCaller(env, await directoryOf(env)),
    reads
  );
  const organizations = organizationsOf(admins);
  const views = organizations.flatMap(({ view }) =>
    view === null ? [] : [view]
  );
  return {
    views,
    apps: askedAppsForTools(admins),
    unanswered: organizations.length - views.length,
  };
};

/**
 * The answer, with a note when some organizations did not answer: the model
 * then doesn't read a missing one as one with nothing to say, nor the one
 * that fits what was `asked` for as surely the one meant.
 */
const withUnanswered = (
  answer: AdminToolAnswer,
  unanswered: number,
  asked: unknown
): AdminToolAnswer => {
  if (unanswered === 0) {
    return answer;
  }
  const note =
    asked === undefined
      ? unansweredNote(unanswered)
      : `${unanswered} ${plural(unanswered, "organization", "organizations")} did not answer and may be the one meant: name it by its id to be sure.`;
  return { ...answer, text: `${answer.text}\n\n${note}` };
};

/**
 * The MCP server for one request, answering as `staff`. The tools are the
 * admin's own, with their JSON Schemas as written, so they're served
 * through the protocol's request handlers rather than registered as
 * Zod-typed tools.
 */
const serverFor = (
  env: Env,
  staff: Staff,
  token: string,
  options: AdminMcpOptions
): McpServer => {
  const mcp = new McpServer(
    { name: "grasp-admin", version: "1.0.0" },
    {
      capabilities: { tools: {} },
      instructions: ADMIN_MCP_INSTRUCTIONS,
    }
  );
  const { server } = mcp;
  // Listing reads nothing.
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: ADMIN_TOOLS.map((tool) => ({ ...tool })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name } = request.params;
    const input = request.params.arguments ?? {};
    const validator = validators.get(name);
    if (validator === undefined) {
      return toolError(`There is no tool ${name}.`);
    }
    const checked = validator.validate(input);
    if (!checked.valid) {
      return toolError(
        `The arguments don't fit ${name}'s schema: ${checked.errors
          .map((error) => error.error)
          .join("; ")}`
      );
    }
    // Recorded before anything is read, so a call that fails is still an
    // audited attempt.
    await audit(adminDatabase(env.ADMIN_DB), staff, {
      action: "admin.mcp.call",
      target: name,
      detail: auditedArguments(input),
    });
    const grid = await pipelineRead(env, token, { kind: "grid" });
    const one = oneAsked(grid, input.organization);
    if (typeof one === "string") {
      return toolError(one);
    }
    const { views, apps, unanswered } = await viewsNow(
      env,
      staff,
      one === undefined ? grid : [one],
      options.reads
    );
    if (one !== undefined && views.length === 0) {
      return toolError(`Organization ${one.id} did not answer.`);
    }
    const today = options.today?.() ?? new Date().toISOString().slice(0, 10);
    return resultOf(
      withUnanswered(
        callAdminTool(
          name,
          one === undefined ? input : { ...input, organization: one.id },
          views,
          today,
          apps
        ),
        unanswered,
        input.organization
      )
    );
  });
  return mcp;
};

const plain = (
  status: number,
  text: string,
  headers: Record<string, string> = {}
) =>
  new Response(text, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      ...headers,
    },
  });

/** The request's body as JSON, or why it can't be one. */
const bodyOf = async (
  request: Request
): Promise<{ body: unknown } | { refused: Response }> => {
  let text: string | undefined;
  try {
    text = await boundedText(request.body, maxBodyBytes);
  } catch {
    // It took too long to arrive, or broke off.
    return { refused: plain(408, "The request took too long to arrive.") };
  }
  if (text === undefined) {
    return { refused: plain(413, "Too large.") };
  }
  try {
    const body: unknown = JSON.parse(text);
    return { body };
  } catch {
    return { refused: plain(400, "Not JSON.") };
  }
};

/** A JSON-RPC message, as far as whether it calls a tool. */
const messageSchema = z.object({ method: z.unknown() }).loose();

/** Whether `body`, one JSON-RPC message, calls a tool. */
const callsTool = (body: unknown): boolean =>
  messageSchema.safeParse(body).data?.method === "tools/call";

/**
 * Answers one request to the admin's MCP from `staff`, whom Access
 * verified: stateless Streamable HTTP, a JSON answer per POST. GET (a
 * standing event stream) and DELETE (ending a session) have nothing to
 * serve without sessions.
 */
export const adminMcp = async (
  request: Request,
  staff: Staff,
  token: string,
  env: Env,
  options: AdminMcpOptions = {}
): Promise<Response> => {
  if (request.method !== "POST") {
    return plain(405, "Method not allowed.", { allow: "POST" });
  }
  const read = await bodyOf(request);
  if ("refused" in read) {
    return read.refused;
  }
  // One message a request: the protocol dropped batches (2025-06-18), and
  // a batch would run several calls under one of the limit's counts.
  if (Array.isArray(read.body)) {
    return Response.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32_600, message: "Send one message a request." },
      },
      { status: 400 }
    );
  }
  if (callsTool(read.body)) {
    const { success } = await env.ADMIN_MCP_RATE_LIMIT.limit({
      key: staff.email,
    });
    if (!success) {
      log.warn("admin.mcp_limited", { staff: staff.email });
      return plain(429, "Too many calls: wait a minute.", {
        "retry-after": "60",
      });
    }
  }
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  // One server and transport per request: nothing outlives it.
  await serverFor(env, staff, token, options).connect(transport);
  return await transport.handleRequest(request, { parsedBody: read.body });
};
