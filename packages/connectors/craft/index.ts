import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // A connection reaches the one Craft space its person picks.
  id: "craft",
  name: "Craft",
  catalog: { category: "Files and documents", tags: ["Documents"] },
  mcp: { url: "https://mcp.craft.do/my/mcp", registration: "dcr" },
});
