import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Serves accounts in Vapi's US region only. Placing a call and running a
  // simulation, both changes, are billed.
  id: "vapi",
  name: "Vapi",
  catalog: { category: "AI", tags: ["Voice agents"], region: "US" },
  mcp: { url: "https://mcp.vapi.ai/mcp", registration: "dcr" },
});
