import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Every call, a read too, uses a request of the monthly API quota of the
  // company's Holded plan, by its pricing page, and what goes over is billed.
  id: "holded",
  name: "Holded",
  catalog: {
    category: "Finance and accounting",
    tags: ["Accounting", "ERP"],
  },
  mcp: {
    url: "https://mcp.holded.com/mcp",
    registration: "dcr",
    paid: true,
  },
});
