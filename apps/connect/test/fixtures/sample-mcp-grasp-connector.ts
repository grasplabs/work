/**
 * A built-in serving its vendor's MCP server that registers no clients
 * itself, where Grasp registered its own app (`registration: "grasp"`),
 * as connect's tests load it: Grasp's client is its entry in
 * `APP_OAUTH_CLIENTS` (test/provider-config.ts). Its vendor's
 * authorization request takes a parameter of its own, which it names to
 * show the vendor's account picker. Its server is a test's own
 * (mcp-built-ins-grasp-app.test.ts, mcp-built-ins-install.test.ts).
 */
import { defineConnector } from "@grasp-os/sdk/connector";

/** Where its server is. */
export const sampleNotesOrigin = "https://mcp.sample-notes.test";

export default defineConnector({
  id: "sample-notes",
  name: "Sample notes",
  catalog: { category: "Files and documents" },
  mcp: {
    url: `${sampleNotesOrigin}/mcp`,
    registration: "grasp",
    // As its server's metadata names them (linear-mcp-fake.ts).
    oauth: {
      issuer: sampleNotesOrigin,
      authorizationEndpoint: `${sampleNotesOrigin}/authorize`,
      tokenEndpoint: `${sampleNotesOrigin}/token`,
      revocationEndpoint: `${sampleNotesOrigin}/token`,
      authorizationParams: { prompt: "select_account" },
    },
    // Where the vendor counts the installations of Grasp's app that a
    // person can reach (mcp-built-ins-install.test.ts).
    installations: {
      url: `${sampleNotesOrigin}/user/installations`,
      count: "/total_count",
    },
  },
});
