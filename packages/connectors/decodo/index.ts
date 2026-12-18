import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Every page it reads and every search spends requests of the company's
  // Decodo plan.
  id: "decodo",
  name: "Decodo",
  catalog: { category: "Data and analytics", tags: ["Web data"] },
  mcp: { url: "https://mcp.decodo.com/mcp", registration: "dcr", paid: true },
});
