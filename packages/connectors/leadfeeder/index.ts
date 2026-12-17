import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Full details, signals, financials and enrichment spend the company's
  // Leadfeeder credits; those named are the ones its help centre or plugin
  // says use none. Who connects needs Leadfeeder's right "Manage API keys
  // and use API".
  id: "leadfeeder",
  name: "Leadfeeder",
  catalog: { category: "CRM", tags: ["Sales intelligence"] },
  mcp: {
    url: "https://mcp.leadfeeder.com/mcp",
    registration: "dcr",
    paid: {
      except: [
        "get_account_info",
        "search_companies",
        "search_contacts",
        "search_web_visits",
        "get_icps",
        "get_buyer_personas",
        "get_company_icp_matches",
        "get_tags",
        "create_tag",
        "assign_tags_to_company",
        "get_lists",
        "add_company_to_lists",
      ],
    },
  },
});
