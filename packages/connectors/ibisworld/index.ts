import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // It only reads, and the company's IBISWorld licence must include MCP. Its FAQ
  // says the price depends on expected use, so none of its tools is named as
  // free.
  id: "ibisworld",
  name: "IBISWorld",
  catalog: { category: "Data and analytics", tags: ["Market research"] },
  mcp: { url: "https://mcp.ibisworld.com/", registration: "dcr", paid: true },
});
