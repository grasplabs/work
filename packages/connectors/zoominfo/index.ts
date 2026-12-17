import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Enrichment and research spend the company's ZoomInfo credits. Those
  // named are free on ZoomInfo's tools page, searches and lookups included,
  // or, for browsing engagements, in its plugin.
  id: "zoominfo",
  name: "ZoomInfo",
  catalog: { category: "CRM", tags: ["Sales intelligence"] },
  mcp: {
    url: "https://mcp.zoominfo.com/mcp",
    registration: "dcr",
    paid: {
      except: [
        "search_companies",
        "search_contacts",
        "lookup",
        "find_similar_companies",
        "find_similar_contacts",
        "get_recommended_contacts",
        "browse_engagements",
        "get_gtm_context",
      ],
    },
  },
});
