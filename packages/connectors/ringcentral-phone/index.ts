import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // RingCentral calls this server a preview.
  id: "ringcentral-phone",
  name: "RingCentral Phone",
  catalog: { category: "Chat", tags: ["Business phone"] },
  mcp: {
    url: "https://mcp.labs.ringcentral.com/ringex/phone",
    registration: "dcr",
  },
});
