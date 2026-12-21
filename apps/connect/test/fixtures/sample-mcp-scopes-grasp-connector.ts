/**
 * A built-in signed in to with Grasp's own app at its vendor, whose entry
 * names the scopes its sign-in asks for (`mcp.scopes`), as connect's
 * tests load it. Its tests give the deployment Grasp's app there
 * themselves. Its server is a test's own (mcp-entry-scopes.test.ts).
 */
import { defineConnector } from "@grasp-os/sdk/connector";

/** Where its server is. */
export const sampleRegisterGraspOrigin =
  "https://mcp.sample-register-grasp.test";

export default defineConnector({
  id: "sample-register-grasp",
  name: "Sample register with Grasp's app",
  mcp: {
    url: `${sampleRegisterGraspOrigin}/mcp`,
    registration: "grasp",
    // As its server's metadata names them (linear-mcp-fake.ts).
    oauth: {
      issuer: sampleRegisterGraspOrigin,
      authorizationEndpoint: `${sampleRegisterGraspOrigin}/authorize`,
      tokenEndpoint: `${sampleRegisterGraspOrigin}/token`,
      revocationEndpoint: `${sampleRegisterGraspOrigin}/token`,
    },
    scopes: ["read"],
  },
});
