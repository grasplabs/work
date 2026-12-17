import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Without Tactiq's Team plan it only lists and searches meetings.
  id: "tactiq",
  name: "Tactiq",
  catalog: { category: "Files and documents", tags: ["Meeting notes"] },
  mcp: { url: "https://mcp.tactiq.io/", registration: "dcr" },
});
