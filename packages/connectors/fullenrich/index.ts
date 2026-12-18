import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Enrichments and exports spend the company's FullEnrich credits, and a
  // search is free only within a preview limit. FullEnrich says only of the
  // credit balance that reading it is always free.
  id: "fullenrich",
  name: "FullEnrich",
  catalog: { category: "CRM", tags: ["Sales intelligence"] },
  mcp: {
    url: "https://mcp.fullenrich.com/mcp",
    registration: "dcr",
    paid: {
      except: ["get_credits"],
    },
  },
});
