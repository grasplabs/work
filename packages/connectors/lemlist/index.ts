import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "lemlist",
  name: "lemlist",
  catalog: { category: "CRM", tags: ["Sales engagement"] },
  mcp: { url: "https://app.lemlist.com/mcp", registration: "dcr" },
});
