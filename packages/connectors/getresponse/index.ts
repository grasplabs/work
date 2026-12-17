import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Free on every plan. It saves drafts and never sends or publishes (its MCP
  // page).
  id: "getresponse",
  name: "GetResponse",
  catalog: { category: "Marketing", tags: ["Email marketing"] },
  mcp: { url: "https://mcp.getresponse.com/", registration: "dcr" },
});
