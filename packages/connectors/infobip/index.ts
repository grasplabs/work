import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Messages it sends are billed to the company's Infobip account.
  id: "infobip",
  name: "Infobip",
  catalog: { category: "Chat", tags: ["Customer messaging"] },
  mcp: { url: "https://mcp.infobip.com/message", registration: "dcr" },
});
