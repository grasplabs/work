import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Requests past the free monthly allowance and collected records are billed,
  // on Bright Data's pricing page. Its docs don't say which tools are always
  // free, so none is named as such.
  id: "bright-data",
  name: "Bright Data",
  catalog: { category: "Data and analytics", tags: ["Web data"] },
  mcp: {
    url: "https://mcp.brightdata.com/mcp",
    registration: "dcr",
    paid: true,
  },
});
