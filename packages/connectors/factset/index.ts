import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // It only reads, and needs a FactSet licence. Its product page names every
  // tool but no cost, so none is named as free.
  id: "factset",
  name: "FactSet",
  catalog: {
    category: "Finance and accounting",
    tags: ["Market data", "Financial research"],
  },
  mcp: {
    url: "https://mcp.factset.com/content/v1",
    registration: "dcr",
    paid: true,
  },
});
