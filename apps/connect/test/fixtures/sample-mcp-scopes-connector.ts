/**
 * A built-in serving its vendor's MCP server whose entry names the scopes
 * its sign-in asks for (`mcp.scopes`), as connect's tests load it: a
 * server that signs in with OAuth and registers clients itself. One of
 * the scopes it lists is one its server doesn't offer unless a test
 * makes it. Its server is a test's own (mcp-entry-scopes.test.ts).
 */
import { defineConnector } from "@grasp-os/sdk/connector";

/** Where its server is. */
export const sampleRegisterOrigin = "https://mcp.sample-register.test";

export default defineConnector({
  id: "sample-register",
  name: "Sample register",
  mcp: {
    url: `${sampleRegisterOrigin}/mcp`,
    registration: "dcr",
    scopes: ["read", "projects:read"],
  },
});
