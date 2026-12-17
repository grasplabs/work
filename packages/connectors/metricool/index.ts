import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // On every plan. Its AI credits are for the assistant and alt texts in its
  // app (its pricing page), neither of them a tool of the server's.
  id: "metricool",
  name: "Metricool",
  catalog: { category: "Marketing", tags: ["Social media"] },
  mcp: { url: "https://ai.metricool.com/mcp", registration: "dcr" },
});
