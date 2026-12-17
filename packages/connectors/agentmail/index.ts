import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "agentmail",
  name: "AgentMail",
  catalog: { category: "Email and calendar", tags: ["Email"] },
  mcp: { url: "https://mcp.agentmail.to/mcp", registration: "dcr" },
});
