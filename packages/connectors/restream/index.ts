import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Only creating a clips project, a change, uses something metered: the
  // Clips add-on's monthly allowance (its help center).
  id: "restream",
  name: "Restream",
  catalog: { category: "Design and media", tags: ["Live streaming"] },
  mcp: { url: "https://mcp.restream.io/mcp", registration: "dcr" },
});
