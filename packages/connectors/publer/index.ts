import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs the Business or Enterprise plan. Their AI prompts are unlimited
  // (its pricing page).
  id: "publer",
  name: "Publer",
  catalog: { category: "Marketing", tags: ["Social media"] },
  mcp: { url: "https://mcp.publer.com/", registration: "dcr" },
});
