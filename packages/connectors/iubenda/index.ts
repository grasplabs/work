import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // What it can create depends on the company's iubenda plan. Its help page
  // names no charge for a tool.
  id: "iubenda",
  name: "iubenda",
  catalog: { category: "Other", tags: ["Privacy compliance"] },
  mcp: { url: "https://mcp-server.iubenda.com/mcp", registration: "dcr" },
});
