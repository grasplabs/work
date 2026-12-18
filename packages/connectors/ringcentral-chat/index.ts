import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // RingCentral calls this server a preview. The versioned address is the
  // one its setup guide gives, and its changelog says the server moved to.
  id: "ringcentral-chat",
  name: "RingCentral Chat",
  catalog: { category: "Chat", tags: ["Team chat"] },
  mcp: {
    url: "https://mcp.labs.ringcentral.com/ringex/v1.1.0/team-chat",
    registration: "dcr",
  },
});
