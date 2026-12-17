import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Every Flourish plan includes it, and it uses no Flourish AI credits, by its
  // product page.
  id: "flourish",
  name: "Flourish",
  catalog: {
    category: "Data and analytics",
    tags: ["Data visualization"],
  },
  mcp: { url: "https://app.flourish.studio/mcp", registration: "dcr" },
});
