import { defineTool } from "@earendil-works/pi-durable";
import { bool, lit, obj, opt, str, union } from "@earendil-works/pi-schema";
import type { Static } from "@earendil-works/pi-schema";
import { urlConnectorFields } from "@grasp-os/compiler/connector-source";
import { mcpManifestSchema } from "@grasp-os/runtime/connector";
import type { ChatConnectionProposal } from "@grasp-os/shared/connector-catalog";
import {
  addConnectorSchema,
  connectorClientIdSchema,
  connectorUrlMaxLength,
} from "@grasp-os/shared/connectors";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import { z } from "zod";

import {
  entryKey,
  hiddenEntries,
} from "../../connections/hidden-connectors.ts";
import { memberOf } from "../../connections/person.ts";
import { resultLimits } from "./code-mode.ts";
import { proposeAddMcpName } from "./messages.ts";
import type { AgentScope } from "./scope.ts";

// Proposing a custom MCP server from Grasp's web chat (`proposeAddMcp`; an app
// of the catalog is connecting.ts). Admins only, checked both when tools are
// offered and on execution. It validates the name, URL and sign-in method with
// the exact same schemas `ConnectionsRpc.addConnector` uses, but a client ID by
// its own (only the card learns where a client goes, by asking the server, and
// sends it with that host), checks whether connect already serves that server
// (`connectorAt`), and returns verified card details. It registers nothing
// itself: the admin reviews the exact URL and sign-in method and clicks Add MCP
// on the card, which calls `session.connections.addConnector` over their
// authenticated `/rpc` session.

/** Placeholder URL-connector ID for validating the generated MCP manifest. */
const sampleUrlConnectorId = "mcp_00000000000000000000000000000000";

const addMcpParameters = obj({
  name: str({
    minLength: 1,
    maxLength: 80,
    description: 'Display name for the MCP server, such as "Granola".',
  }),
  url: str({
    minLength: 1,
    maxLength: connectorUrlMaxLength,
    description:
      "The MCP server's https:// URL (origin and path only: no query, fragment or credentials). Plain http:// is only allowed when companyNetwork is true.",
  }),
  auth: union(
    [
      obj({
        kind: lit("oauth"),
        clientId: opt(
          str({
            minLength: 1,
            maxLength: 512,
            description:
              "Optional OAuth client ID issued by the vendor, only when the server does not register clients itself. Never pass a client secret.",
          })
        ),
      }),
      obj({
        kind: lit("header"),
        header: str({
          minLength: 1,
          maxLength: 64,
          description:
            'HTTP header name that carries the API key, such as "x-api-key" or "authorization".',
        }),
      }),
    ],
    {
      description:
        'How people sign in to the server: "oauth" (default for public MCP servers) or "header" for a key sent in a header.',
    }
  ),
  companyNetwork: opt(
    bool({
      description:
        "Set true only for a server inside the company's own network with no public address. Requires header auth.",
    })
  ),
});

/**
 * Core handler for proposing a custom MCP server by URL: checks admin role,
 * validates against `addConnectorSchema`, `connectorClientIdSchema` and
 * `mcpManifestSchema`, checks
 * `env.CONNECT.connectorAt(url)`, and returns the verified card proposal
 * without registering anything.
 */
export const proposeAddMcp = async (
  env: Env,
  personId: string,
  input: Static<typeof addMcpParameters>
): Promise<{ text: string; details: ChatConnectionProposal }> => {
  const member = await memberOf(env, personId);
  if (member === null || !isAdmin(member.identity.role)) {
    throw roleErrors.create("role.forbidden");
  }
  const typedClientId =
    input.auth.kind === "oauth" ? (input.auth.clientId?.trim() ?? "") : "";
  const url = input.url.trim();
  const candidate = {
    name: input.name,
    // As connect keeps it, so the card shows the host it is: one spelled
    // with another alphabet's look-alike letters in its `xn--` form.
    url: URL.parse(url)?.href ?? url,
    ...(input.companyNetwork === true ? { companyNetwork: true } : {}),
    auth:
      input.auth.kind === "header"
        ? { kind: "header" as const, header: input.auth.header.trim() }
        : { kind: "oauth" as const },
  };
  const parsed = addConnectorSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new Error(
      `proposeAddMcp refused: ${z.prettifyError(parsed.error)}\nCheck the name, URL (https:// origin and path only, no query/fragment/credentials) and header name.`
    );
  }
  // Not in `candidate`: adding takes a client only with the hosts the admin
  // was shown it is used at, which the card asks the server for.
  const clientId =
    typedClientId === ""
      ? undefined
      : connectorClientIdSchema.safeParse(typedClientId);
  if (clientId?.success === false) {
    throw new Error(
      `proposeAddMcp refused: ${z.prettifyError(clientId.error)}\nCheck the client ID.`
    );
  }
  const fields = urlConnectorFields(sampleUrlConnectorId, parsed.data);
  const mcp = mcpManifestSchema.safeParse(fields.mcp);
  if (!mcp.success) {
    throw new Error(
      "proposeAddMcp refused: public MCP servers must use https:// (plain http:// is only allowed when companyNetwork is true with header auth)."
    );
  }
  const existing = await env.CONNECT.connectorAt(parsed.data.url);
  if (existing !== null) {
    const [hidden, listed] = await Promise.all([
      hiddenEntries(env),
      env.CONNECT.listConnections(member.person),
    ]);
    const offered = !hidden.has(entryKey("connector", existing.id));
    const connected = listed.some(
      (connection) =>
        connection.status === "active" &&
        connection.source === "connector" &&
        connection.provider === existing.id
    );
    const details: ChatConnectionProposal = {
      kind: "existing_mcp",
      id: existing.id,
      name: existing.name,
      url: parsed.data.url,
      offered,
      connected,
    };
    return {
      text: `${existing.name} is already in the catalog (connector:${existing.id}, ${connected ? "connected" : "not connected yet"}). A card is shown to open and connect it directly.`,
      details,
    };
  }
  const details: ChatConnectionProposal = {
    kind: "add_mcp",
    name: parsed.data.name,
    url: parsed.data.url,
    ...(parsed.data.companyNetwork === true ? { companyNetwork: true } : {}),
    auth:
      parsed.data.auth.kind === "header"
        ? { kind: "header", header: parsed.data.auth.header }
        : {
            kind: "oauth",
            ...(clientId !== undefined && { clientId: clientId.data }),
          },
  };
  return {
    text: `Prepared a confirmation card to add custom MCP "${details.name}" (${details.url}, auth: ${details.auth.kind}). Nothing has been added yet — ask them to review the card and click Add MCP.`,
    details,
  };
};

/**
 * Admin-only tool that prepares a confirmation card for adding a custom MCP
 * server by URL (or linking straight to it if the server is already in the
 * catalog). Never adds anything itself.
 */
export const proposeAddMcpTool = (env: Env, scope: Omit<AgentScope, "runId">) =>
  defineTool<typeof addMcpParameters, ChatConnectionProposal>({
    name: proposeAddMcpName,
    callers: ["model"],
    outputLimits: resultLimits,
    description:
      "Prepares an inline confirmation card for an admin to add a custom MCP server by URL, or opens the existing connector if that server URL is already in the catalog. Never adds anything on its own: the admin reviews the exact URL and sign-in method and clicks Add MCP on the card. Default auth to OAuth unless the admin specifies a header API key. Never pass client secrets.",
    parameters: addMcpParameters,
    execute: async (input) => {
      const { text, details } = await proposeAddMcp(env, scope.personId, input);
      return {
        output: [{ type: "text" as const, text }],
        details,
      };
    },
  });
