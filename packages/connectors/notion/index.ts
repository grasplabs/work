import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "notion",
  name: "Notion",
  catalog: {
    category: "Files and documents",
    tags: ["Documents", "Wiki"],
  },
  mcp: { url: "https://mcp.notion.com/mcp", registration: "dcr" },
});
