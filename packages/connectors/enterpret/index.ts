import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "enterpret",
  name: "Enterpret",
  catalog: { category: "Support", tags: ["Product feedback"] },
  mcp: {
    url: "https://wisdom-api.enterpret.com/server/mcp",
    registration: "dcr",
  },
});
