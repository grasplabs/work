import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Every request counts against the company's plan or prepaid requests, by its
  // pricing page, which licenses only the Professional plan and up for business
  // use.
  id: "financial-datasets",
  name: "Financial Datasets",
  catalog: { category: "Finance and accounting", tags: ["Market data"] },
  mcp: {
    url: "https://mcp.financialdatasets.ai/",
    registration: "dcr",
    paid: true,
  },
});
