import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Imports use media minutes and AI edits use AI credits (its MCP page). It
  // publishes no full list of tools, so none is named as free.
  id: "descript",
  name: "Descript",
  catalog: { category: "Design and media", tags: ["Video", "Audio"] },
  mcp: {
    url: "https://api.descript.com/v2/mcp",
    registration: "dcr",
    paid: true,
  },
});
