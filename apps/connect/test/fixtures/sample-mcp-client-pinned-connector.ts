/**
 * A built-in that takes the client each company registers, as `sample-chat`
 * does (sample-mcp-client-connector.ts), at a vendor whose sign-in is the
 * same for every company, so its manifest pins it, with a revocation
 * endpoint on a host of its own. Its server is a test's own
 * (mcp-built-ins.test.ts).
 */
import { defineConnector } from "@grasp-os/sdk/connector";

/** Where its server is. */
export const sampleFormsOrigin = "https://mcp.sample-forms.test";

/** Where its vendor revokes. */
export const sampleFormsRevocation = "https://auth.sample-forms.test/revoke";

export default defineConnector({
  id: "sample-forms",
  name: "Sample forms",
  catalog: { category: "Files and documents" },
  mcp: {
    url: `${sampleFormsOrigin}/mcp`,
    registration: "client",
    // As its server's metadata names them.
    oauth: {
      issuer: sampleFormsOrigin,
      authorizationEndpoint: `${sampleFormsOrigin}/authorize`,
      tokenEndpoint: `${sampleFormsOrigin}/token`,
      revocationEndpoint: sampleFormsRevocation,
    },
  },
});
