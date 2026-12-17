import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Every lookup spends records of the company's Blitz plan.
  id: "blitz",
  name: "Blitz API",
  catalog: { category: "CRM", tags: ["Sales intelligence"] },
  mcp: {
    url: "https://api.blitz-api.ai/mcp",
    registration: "dcr",
    paid: true,
  },
});
