import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Its web tools alone, each of which spends the company's credits. Its full
  // server, at /mcp, also runs any code in sandboxes.
  id: "hyperbrowser",
  name: "Hyperbrowser",
  catalog: { category: "Developer tools", tags: ["Web data"] },
  mcp: {
    url: "https://mcp.hyperbrowser.ai/mcp/web",
    registration: "dcr",
    paid: true,
  },
});
