import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // A Leapsome admin turns MCP (beta) on first, and says who may connect.
  id: "leapsome",
  name: "Leapsome",
  catalog: { category: "HR", tags: ["HR"] },
  mcp: { url: "https://www.leapsome.com/mcp", registration: "dcr" },
});
