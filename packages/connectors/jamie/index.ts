import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Jamie's Pro, Team and Enterprise plans have it.
  id: "jamie",
  name: "Jamie",
  catalog: { category: "Files and documents", tags: ["Meeting notes"] },
  mcp: { url: "https://mcp.meetjamie.ai/mcp", registration: "dcr" },
});
