import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Which tools it serves depends on the company's Egnyte plan and AI
  // add-on.
  id: "egnyte",
  name: "Egnyte",
  catalog: { category: "Files and documents", tags: ["File storage"] },
  mcp: { url: "https://mcp-server.egnyte.com/mcp", registration: "dcr" },
});
