import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Klaviyo bills AI credits, one of its tools answers analytics questions,
  // and no page of its own says calls through the server are free.
  id: "klaviyo",
  name: "Klaviyo",
  catalog: {
    category: "Marketing",
    tags: ["Email marketing", "SMS marketing"],
  },
  mcp: {
    url: "https://mcp.klaviyo.com/mcp",
    registration: "dcr",
    paid: true,
  },
});
