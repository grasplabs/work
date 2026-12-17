import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // What it generates uses the plan's credits (its MCP page). It publishes no
  // list of tools, so none is named as free.
  id: "runway",
  name: "Runway",
  domain: "runway.com",
  catalog: {
    category: "Design and media",
    tags: ["Image generation", "Video generation"],
  },
  mcp: {
    url: "https://mcp.runwayml.com/mcp",
    registration: "dcr",
    paid: true,
  },
});
