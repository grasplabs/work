import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Texts and calls it sends spend the company's Quo credits; reading is
  // free.
  id: "quo",
  name: "Quo",
  catalog: { category: "Chat", tags: ["Business phone"] },
  mcp: { url: "https://mcp.quo.com/mcp", registration: "dcr" },
});
