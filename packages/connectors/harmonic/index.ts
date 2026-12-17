import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Calls count against each person's daily quota in their Harmonic plan,
  // not against the company's API credits.
  id: "harmonic",
  name: "Harmonic",
  catalog: { category: "CRM", tags: ["Sales intelligence"] },
  mcp: { url: "https://mcp.api.harmonic.ai/", registration: "dcr" },
});
