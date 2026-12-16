/**
 * A built-in serving its vendor's MCP server that takes no sign-in, as
 * connect's tests load it: one `defineConnector` with `mcp`, its server a
 * test's own (mcp-open-servers.test.ts).
 */
import { defineConnector } from "@grasp-os/sdk/connector";

/** Where its server is. */
export const sampleReferenceOrigin = "https://mcp.sample-reference.test";

export default defineConnector({
  name: "sample-reference",
  title: "Sample reference",
  mcp: { url: `${sampleReferenceOrigin}/mcp`, registration: "none" },
});
