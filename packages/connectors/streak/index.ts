import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs Streak's Pro plan or above.
  id: "streak",
  name: "Streak",
  catalog: { category: "CRM", tags: ["CRM"] },
  mcp: { url: "https://api.streak.com/mcp", registration: "dcr" },
});
