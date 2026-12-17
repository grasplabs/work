import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Analyzing a page for test ideas, a change, uses an idea credit on the
  // free plan, by its page for that tool.
  id: "kameleoon",
  name: "Kameleoon",
  catalog: { category: "Data and analytics", tags: ["A/B testing"] },
  mcp: { url: "https://mcp.kameleoon.com/mcp", registration: "dcr" },
});
