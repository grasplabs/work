import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "jotform",
  name: "Jotform",
  catalog: { category: "Forms and surveys", tags: ["Forms"] },
  mcp: { url: "https://mcp.jotform.com/", registration: "dcr" },
});
