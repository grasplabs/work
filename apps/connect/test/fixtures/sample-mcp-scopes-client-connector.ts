/**
 * A built-in that takes the client each company registers at a vendor
 * whose sign-in its manifest pins, and whose entry names the scopes its
 * sign-in asks for (`mcp.scopes`), as connect's tests load it. Its server
 * is a test's own (mcp-entry-scopes.test.ts).
 */
import { defineConnector } from "@grasp-os/sdk/connector";

/** Where its server is. */
export const sampleRegisterClientOrigin =
  "https://mcp.sample-register-client.test";

export default defineConnector({
  id: "sample-register-client",
  name: "Sample register with a company's client",
  mcp: {
    url: `${sampleRegisterClientOrigin}/mcp`,
    registration: "client",
    // As its server's metadata names them (linear-mcp-fake.ts).
    oauth: {
      issuer: sampleRegisterClientOrigin,
      authorizationEndpoint: `${sampleRegisterClientOrigin}/authorize`,
      tokenEndpoint: `${sampleRegisterClientOrigin}/token`,
      revocationEndpoint: `${sampleRegisterClientOrigin}/token`,
    },
    scopes: ["read"],
  },
});
