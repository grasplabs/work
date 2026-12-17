import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Lookups draw on the company's Brand API quota, billed beyond it (its
  // limits and billing page). Only the tool named makes no API call, by its
  // MCP page.
  id: "brandfetch",
  name: "Brandfetch",
  domain: "brandfetch.com",
  catalog: { category: "Design and media", tags: ["Brand assets"] },
  mcp: {
    url: "https://mcp.brandfetch.io/mcp",
    registration: "dcr",
    paid: { except: ["build_logo_urls"] },
  },
});
