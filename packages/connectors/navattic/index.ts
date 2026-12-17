import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs Navattic's Startup plan or above.
  id: "navattic",
  name: "Navattic",
  catalog: { category: "Marketing", tags: ["Product demos"] },
  mcp: { url: "https://app.navattic.com/api/mcp", registration: "dcr" },
});
