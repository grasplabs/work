import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Each person turns on MCP access in their Inbox Zero account settings.
  id: "inbox-zero",
  name: "Inbox Zero",
  catalog: { category: "Email and calendar", tags: ["Email"] },
  mcp: { url: "https://www.getinboxzero.com/mcp", registration: "dcr" },
});
