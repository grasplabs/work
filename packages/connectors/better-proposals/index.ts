import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "better-proposals",
  name: "Better Proposals",
  catalog: { category: "Files and documents", tags: ["Proposals"] },
  mcp: { url: "https://mcp.betterproposals.io/mcp", registration: "dcr" },
});
