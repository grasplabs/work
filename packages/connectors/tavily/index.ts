import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Searching, reading, crawling, mapping and researching each spend API
  // credits, by Tavily's credits page.
  id: "tavily",
  name: "Tavily",
  catalog: { category: "Data and analytics", tags: ["Web search"] },
  mcp: {
    url: "https://mcp.tavily.com/mcp",
    registration: "dcr",
    paid: true,
  },
});
