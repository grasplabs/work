import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // A ShipBob admin gives each person its MCP permissions first. The server
  // is free by ShipBob's own FAQ; what costs is fulfilling the orders
  // created with it.
  id: "shipbob",
  name: "ShipBob",
  catalog: { category: "Commerce", tags: ["Order fulfillment"] },
  mcp: {
    url: "https://api.shipbob.com/developer-api/mcp",
    registration: "dcr",
  },
});
