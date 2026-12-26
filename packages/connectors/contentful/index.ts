import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The company installs the Contentful MCP app in each space and environment
  // first. The vendor's default address; its EU data residency has another.
  // AI actions use AI Consumption Units, billed beyond the plan's (its usage
  // limits page). Its docs don't say which tools are free, so none is named
  // as such.
  id: "contentful",
  name: "Contentful",
  catalog: {
    category: "Design and media",
    tags: ["Content management"],
    region: "US",
  },
  mcp: {
    url: "https://mcp.contentful.com/mcp",
    registration: "dcr",
    paid: true,
  },
});
