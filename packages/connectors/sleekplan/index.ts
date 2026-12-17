import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Sleekplan's paid plans have it.
  id: "sleekplan",
  name: "Sleekplan",
  catalog: { category: "Support", tags: ["Product feedback"] },
  mcp: { url: "https://mcp.sleekplan.com/mcp", registration: "dcr" },
});
