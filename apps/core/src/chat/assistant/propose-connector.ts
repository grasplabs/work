import { defineTool } from "@earendil-works/pi-durable";
import { bool, lit, obj, opt, str, union } from "@earendil-works/pi-schema";
import type { Static } from "@earendil-works/pi-schema";
import { urlConnectorFields } from "@grasp-os/compiler/connector-source";
import { mcpManifestSchema } from "@grasp-os/runtime/connector";
import { canConnect } from "@grasp-os/shared/connector-catalog";
import type {
  CatalogEntry,
  ChatConnectionProposal,
} from "@grasp-os/shared/connector-catalog";
import {
  addConnectorSchema,
  connectorClientIdSchema,
  connectorUrlMaxLength,
} from "@grasp-os/shared/connectors";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import { z } from "zod";

import {
  entryKey,
  hiddenEntries,
} from "../../connections/hidden-connectors.ts";
import { catalogListing } from "../../connections/offered.ts";
import { memberOf } from "../../connections/person.ts";
import { resultLimits } from "./code-mode.ts";
import { proposeAddMcpName, proposeConnectAppName } from "./messages.ts";
import type { AgentScope } from "./scope.ts";

// Proposing a custom MCP server or an app connection from Grasp's web chat:
// - `proposeAddMcp` (admins only, checked both when tools are offered and on
//   execution): validates the name, URL and sign-in method with the exact
//   same schemas `ConnectionsRpc.addConnector` uses, but a client ID by its
//   own (only the card learns where a client goes, by asking the server, and
//   sends it with that host), checks whether connect
//   already serves that server (`connectorAt`), and returns verified card
//   details. It registers nothing itself: the admin reviews the exact URL
//   and sign-in method and clicks Add MCP on the card, which calls
//   `session.connections.addConnector` over their authenticated `/rpc`
//   session.
// - `proposeConnectApp` (any web chat user): resolves an app against the
//   real catalog entries visible to that person (by ID, name, or product
//   name such as "Gmail" -> Google Workspace) and returns a verified card
//   linking straight to its connector page.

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

const connectAppParameters = obj({
  app: str({
    minLength: 1,
    maxLength: 120,
    description:
      'The name, product name, or catalog ID of the app to connect (for example "Linear", "Gmail", "Outlook", "Notion", or "HubSpot").',
  }),
});

/** A name as it is compared: letters and digits only, case-insensitive. */
const plain = (name: string): string =>
  name.toLocaleLowerCase().replaceAll(/[^\p{L}\p{N}]/gu, "");

/** Source precedence when two entries tie: native before connector. */
const sourceRank = (source: CatalogEntry["source"]): number =>
  source === "native" ? 0 : 1;

interface VisibleEntry extends CatalogEntry {
  offered: boolean;
}

/**
 * Finds the catalog entry matching `query` by ID, name, or product name.
 * Exact matches always win; substring matches resolve only when unambiguous
 * or when the best match starts with the query.
 */
const matchCatalogEntry = (
  entries: readonly VisibleEntry[],
  query: string
): { match?: VisibleEntry; suggestions: VisibleEntry[] } => {
  const wanted = plain(query);
  if (wanted === "") {
    return { suggestions: [] };
  }
  const scored: { entry: VisibleEntry; rank: number; starts: boolean }[] = [];
  for (const entry of entries) {
    const id = plain(entry.id);
    const name = plain(entry.name);
    const products = (entry.products ?? []).map(plain);
    if (id === wanted || name === wanted) {
      scored.push({ entry, rank: 0, starts: true });
    } else if (products.includes(wanted)) {
      scored.push({ entry, rank: 1, starts: true });
    } else if (
      wanted.length >= 3 &&
      (name.includes(wanted) ||
        id.includes(wanted) ||
        products.some((product) => product.includes(wanted)))
    ) {
      scored.push({
        entry,
        rank: 2,
        starts: name.startsWith(wanted) || id.startsWith(wanted),
      });
    }
  }
  scored.sort(
    (a, b) =>
      a.rank - b.rank ||
      Number(b.entry.offered) - Number(a.entry.offered) ||
      sourceRank(a.entry.source) - sourceRank(b.entry.source) ||
      Number(b.starts) - Number(a.starts) ||
      a.entry.name.length - b.entry.name.length
  );
  const [best] = scored;
  if (best === undefined) {
    return { suggestions: [] };
  }
  if (best.rank <= 1 || scored.length === 1 || best.starts) {
    return { match: best.entry, suggestions: [] };
  }
  return { suggestions: scored.slice(0, 3).map(({ entry }) => entry) };
};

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

/**
 * Web-chat tool that resolves a catalog app and renders a clean inline card
 * linking straight to its connector page.
 */
export const proposeConnectAppTool = (
  env: Env,
  scope: Omit<AgentScope, "runId">
) =>
  defineTool<typeof connectAppParameters, ChatConnectionProposal>({
    name: proposeConnectAppName,
    callers: ["model"],
    outputLimits: resultLimits,
    description:
      "Looks up an app in Grasp's connector catalog (by name, product name like Gmail or Outlook, or catalog ID) and shows an inline card so the person can open and connect it directly.",
    parameters: connectAppParameters,
    execute: async ({ app }) => {
      const member = await memberOf(env, scope.personId);
      if (member === null) {
        throw permissionErrors.create("permission.person_inactive");
      }
      const [catalog, listing, listed] = await Promise.all([
        env.CONNECT.catalog(),
        catalogListing(env, member.identity.role),
        env.CONNECT.listConnections(member.person),
      ]);
      const visible: VisibleEntry[] = catalog.entries
        .filter(
          ({ source, id, supersededBy }) =>
            supersededBy === undefined && listing.listedTo(source, id)
        )
        .map((entry) => ({
          ...entry,
          offered: !listing.hidden.has(entryKey(entry.source, entry.id)),
        }));
      const { match, suggestions } = matchCatalogEntry(visible, app);
      if (match === undefined) {
        const hint =
          suggestions.length > 0
            ? ` Closest matches: ${suggestions.map(({ name }) => name).join(", ")}.`
            : "";
        const next = isAdmin(member.identity.role)
          ? " If it has an MCP server URL, you can propose adding it with proposeAddMcp."
          : " The person can request it on the Connectors page.";
        throw new Error(
          `No app matching ${JSON.stringify(app)} was found in the catalog.${hint}${next}`
        );
      }
      const connected = listed.some(
        (connection) =>
          connection.status === "active" &&
          connection.source === match.source &&
          connection.provider === match.id
      );
      const connectable = canConnect(match, member.identity);
      const details: ChatConnectionProposal = {
        kind: "connect_app",
        source: match.source,
        id: match.id,
        name: match.name,
        offered: match.offered,
        connected,
        canConnect: connectable,
      };
      let summary: string;
      if (connected) {
        summary = `${match.name} is already connected. A card is shown to open its page.`;
      } else if (!match.offered) {
        summary = `${match.name} is in the catalog but currently hidden. A card is shown to open its page.`;
      } else if (connectable) {
        summary = `Prepared a card to connect ${match.name}. The person can click Connect ${match.name} on the card.`;
      } else {
        summary = `${match.name} is in the catalog, but only an organization admin can connect it for the company. A card is shown to open its page.`;
      }
      return {
        output: [{ type: "text" as const, text: summary }],
        details,
      };
    },
  });
