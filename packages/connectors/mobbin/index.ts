import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs a paid Mobbin plan.
  id: "mobbin",
  name: "Mobbin",
  catalog: { category: "Design and media", tags: ["Design inspiration"] },
  mcp: { url: "https://api.mobbin.com/mcp", registration: "dcr" },
});
