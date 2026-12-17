import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs a paid Featurebase plan, and the right to manage its API keys.
  id: "featurebase",
  name: "Featurebase",
  catalog: { category: "Support", tags: ["Product feedback"] },
  mcp: { url: "https://mcp.featurebase.app/", registration: "dcr" },
});
