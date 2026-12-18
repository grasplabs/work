import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // New prompts and projects draw on the plan's credits, and suggesting
  // topics or prompts on an hourly allowance (its tools page), which calls no
  // tool free.
  id: "peec-ai",
  name: "Peec AI",
  catalog: { category: "Marketing", tags: ["AI search"] },
  mcp: {
    url: "https://api.peec.ai/mcp",
    registration: "dcr",
    paid: true,
  },
});
