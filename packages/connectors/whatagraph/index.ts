import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Reading works on every plan; building reports depends on it.
  id: "whatagraph",
  name: "Whatagraph",
  catalog: { category: "Data and analytics", tags: ["Marketing reports"] },
  mcp: { url: "https://mcp.whatagraph.com/mcp", registration: "dcr" },
});
