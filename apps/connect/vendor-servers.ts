import type {
  CatalogDeclaration,
  ConnectorDeclaration,
  McpDeclaration,
} from "@grasp-os/runtime/connector";

/**
 * A built-in that only serves its vendor's own MCP server: what
 * `defineConnector` takes for one, with its place in the catalog. Data
 * alone, which build.ts makes the connector's one-call module of.
 */
export type VendorServer = Extract<
  ConnectorDeclaration,
  { mcp: McpDeclaration }
> & { catalog: CatalogDeclaration };

/**
 * The release's built-ins that only serve their vendor's own MCP server, in
 * the catalog's order, by name: every tool comes from the server's
 * tools/list, classed by the rules. With `registration: "dcr"` the server
 * registers Grasp itself, so no Grasp OAuth app is needed; with `"client"`
 * each company's admin enters the client of an app they registered at the
 * vendor; with `"grasp"` everyone signs in with Grasp's own app there, the
 * stage's `APP_OAUTH_CLIENTS` entry `connector:<name>`, or with the company's
 * where the stage has none. `name` is the connector's ID, which its connections and
 * permissions are kept by: it never changes.
 *
 * Adding a vendor is adding it here, and its tagline in the web's
 * connections/descriptions.ts. A connector with tools of its own is a
 * package in packages/connectors instead.
 */
export const vendorServers: readonly VendorServer[] = [
  {
    name: "attio",
    title: "Attio",
    catalog: { group: "CRM", categories: ["CRM"] },
    mcp: { url: "https://mcp.attio.com/mcp", registration: "dcr" },
  },
  {
    // Every lookup spends records of the company's Blitz plan.
    name: "blitz",
    title: "Blitz API",
    catalog: { group: "CRM", categories: ["Sales intelligence"] },
    mcp: { url: "https://api.blitz-api.ai/mcp", registration: "dcr" },
  },
  {
    // The client is a Canva integration's with Canva MCP turned on.
    name: "canva",
    title: "Canva",
    catalog: { group: "Design and media", categories: ["Design"] },
    mcp: {
      url: "https://api.canva.com/connect/v1/mcp",
      registration: "client",
    },
  },
  {
    name: "discord",
    title: "Discord",
    catalog: { group: "Chat", categories: ["Team chat"] },
    mcp: {
      url: "https://mcp.discord.com/mcp",
      registration: "grasp",
      oauth: {
        issuer: "https://discord.com",
        authorizationEndpoint: "https://discord.com/api/oauth2/authorize",
        tokenEndpoint: "https://discord.com/api/oauth2/token",
        revocationEndpoint: "https://discord.com/api/oauth2/token/revoke",
      },
    },
  },
  {
    // The app must issue tokens that expire: only those come with the
    // refresh token a connection needs. GitHub names no revocation endpoint.
    name: "github",
    title: "GitHub",
    catalog: { group: "Developer tools", categories: ["Source control"] },
    mcp: {
      url: "https://api.githubcopilot.com/mcp/",
      registration: "grasp",
      oauth: {
        issuer: "https://github.com/login/oauth",
        authorizationEndpoint: "https://github.com/login/oauth/authorize",
        tokenEndpoint: "https://github.com/login/oauth/access_token",
      },
    },
  },
  {
    name: "granola",
    title: "Granola",
    catalog: { group: "Files and documents", categories: ["Meeting notes"] },
    mcp: { url: "https://mcp.granola.ai/mcp", registration: "dcr" },
  },
  {
    name: "lemlist",
    title: "lemlist",
    catalog: { group: "CRM", categories: ["Sales engagement"] },
    mcp: { url: "https://app.lemlist.com/mcp", registration: "dcr" },
  },
  {
    name: "linear",
    title: "Linear",
    catalog: { group: "Projects and tasks", categories: ["Issue tracking"] },
    mcp: { url: "https://mcp.linear.app/mcp", registration: "dcr" },
  },
  {
    name: "notion",
    title: "Notion",
    catalog: {
      group: "Files and documents",
      categories: ["Documents", "Wiki"],
    },
    mcp: { url: "https://mcp.notion.com/mcp", registration: "dcr" },
  },
  {
    name: "sentry",
    title: "Sentry",
    catalog: { group: "Developer tools", categories: ["Error monitoring"] },
    mcp: { url: "https://mcp.sentry.dev/mcp", registration: "dcr" },
  },
];
