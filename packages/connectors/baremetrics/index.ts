import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "baremetrics",
  name: "Baremetrics",
  catalog: {
    category: "Finance and accounting",
    tags: ["Subscription analytics"],
  },
  mcp: { url: "https://app.baremetrics.com/mcp", registration: "dcr" },
});
