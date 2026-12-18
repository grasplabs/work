import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // No tool spends Spark credits, by Productboard's MCP docs. A Productboard
  // admin turns each group's tools that read and that write on or off.
  id: "productboard",
  name: "Productboard",
  catalog: {
    category: "Projects and tasks",
    tags: ["Product management"],
  },
  mcp: { url: "https://mcp.productboard.com/", registration: "dcr" },
});
