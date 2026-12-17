import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "workable",
  name: "Workable",
  catalog: { category: "HR", tags: ["Recruiting", "HR"] },
  mcp: { url: "https://mcp.workable.com/mcp", registration: "dcr" },
});
