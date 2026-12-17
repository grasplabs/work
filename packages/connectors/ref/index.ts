import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Every search and every page it reads spends the company's Ref credits.
  id: "ref",
  name: "Ref",
  catalog: { category: "Developer tools", tags: ["Documentation search"] },
  mcp: { url: "https://api.ref.tools/mcp", registration: "dcr", paid: true },
});
