import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Only sending costs money, on Elastic Email's pricing page. Campaigns and
  // contacts need one of its marketing plans, not an Email API plan.
  id: "elastic-email",
  name: "Elastic Email",
  catalog: { category: "Marketing", tags: ["Email marketing"] },
  mcp: { url: "https://mcp.elasticemail.com/", registration: "dcr" },
});
