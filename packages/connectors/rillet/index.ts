import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "rillet",
  name: "Rillet",
  catalog: { category: "Finance and accounting", tags: ["Accounting"] },
  mcp: { url: "https://api.rillet.com/mcp", registration: "dcr" },
});
