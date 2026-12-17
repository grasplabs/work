import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The store's owner turns on its Management MCP first, and an
  // administrator chooses what each person may reach with it.
  id: "bigcommerce",
  name: "BigCommerce",
  catalog: { category: "Commerce", tags: ["Online store"] },
  mcp: { url: "https://api.bigcommerce.com/mcp", registration: "dcr" },
});
