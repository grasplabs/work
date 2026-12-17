import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Agents run on the company's credits, taken per action (its pricing page),
  // and its pages don't call any tool free.
  id: "jasper",
  name: "Jasper",
  catalog: { category: "Marketing", tags: ["Content"] },
  mcp: {
    url: "https://mcp.jasper.ai/",
    registration: "dcr",
    paid: true,
  },
});
