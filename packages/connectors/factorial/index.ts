import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // A question handed to Factorial One, its AI assistant, spends the company's
  // credits. Its other tools cost nothing, but Factorial publishes no names.
  id: "factorial",
  name: "Factorial",
  domain: "factorial.com",
  catalog: { category: "HR", tags: ["HR"] },
  mcp: {
    url: "https://mcp.factorialhr.com/",
    registration: "dcr",
    paid: true,
  },
});
