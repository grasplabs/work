import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "meetgeek",
  name: "MeetGeek",
  catalog: { category: "Files and documents", tags: ["Meeting notes"] },
  mcp: { url: "https://mcp.meetgeek.ai/mcp", registration: "dcr" },
});
