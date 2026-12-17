import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs Storylane's Starter plan or above.
  id: "storylane",
  name: "Storylane",
  catalog: { category: "Marketing", tags: ["Product demos"] },
  mcp: { url: "https://mcp.storylane.io/mcp", registration: "dcr" },
});
