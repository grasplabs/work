/**
 * A built-in serving its vendor's MCP server that registers no clients
 * itself, as connect's tests load it: each company's admin enters the
 * client it registered there (`registration: "client"`). Its server is a
 * test's own (mcp-built-ins.test.ts).
 */
import { defineConnector } from "@grasp-os/sdk/connector";

/** Where its server is. */
export const sampleChatOrigin = "https://mcp.sample-chat.test";

export default defineConnector({
  id: "sample-chat",
  name: "Sample chat",
  catalog: { category: "Chat" },
  mcp: { url: `${sampleChatOrigin}/mcp`, registration: "client" },
});
