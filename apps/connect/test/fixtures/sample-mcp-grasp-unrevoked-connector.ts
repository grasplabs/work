/**
 * A built-in that signs in with Grasp's own app, as `sample-notes` does
 * (sample-mcp-grasp-connector.ts), at a vendor with no revocation
 * endpoint, so its manifest pins none. Its server is a test's own
 * (mcp-built-ins-grasp-app.test.ts).
 */
import { defineConnector } from "@grasp-os/sdk/connector";

/** Where its server is. */
export const sampleWikiOrigin = "https://mcp.sample-wiki.test";

export default defineConnector({
  name: "sample-wiki",
  title: "Sample wiki",
  catalog: { group: "Files and documents" },
  mcp: {
    url: `${sampleWikiOrigin}/mcp`,
    registration: "grasp",
    oauth: {
      issuer: sampleWikiOrigin,
      authorizationEndpoint: `${sampleWikiOrigin}/authorize`,
      tokenEndpoint: `${sampleWikiOrigin}/token`,
    },
  },
});
