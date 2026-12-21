/**
 * A built-in that signs in with Grasp's own app, as `sample-notes` does
 * (sample-mcp-grasp-connector.ts), at a vendor with no revocation
 * endpoint, so its manifest pins none, and with an error code of its own
 * for a refresh token that is no good any more. It lists a standard code
 * beside it, as by mistake, which connect reads as itself. Its vendor's
 * authorization request takes a parameter of its own, which it names to
 * show the vendor's account picker. Its server is a test's own
 * (mcp-built-ins-grasp-app.test.ts).
 */
import { defineConnector } from "@grasp-os/sdk/connector";

/** Where its server is. */
export const sampleWikiOrigin = "https://mcp.sample-wiki.test";

export default defineConnector({
  id: "sample-wiki",
  name: "Sample wiki",
  catalog: { category: "Files and documents" },
  mcp: {
    url: `${sampleWikiOrigin}/mcp`,
    registration: "grasp",
    oauth: {
      issuer: sampleWikiOrigin,
      authorizationEndpoint: `${sampleWikiOrigin}/authorize`,
      tokenEndpoint: `${sampleWikiOrigin}/token`,
      invalidGrantErrors: ["stale_refresh_token", "invalid_client"],
      authorizationParams: { prompt: "select_account" },
    },
  },
});
