import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Lookups and searches spend the company's Lusha credits; those named are
  // the ones Lusha says are free.
  id: "lusha",
  name: "Lusha",
  catalog: { category: "CRM", tags: ["Sales intelligence"] },
  mcp: {
    url: "https://mcp.lusha.com/",
    registration: "dcr",
    paid: {
      except: [
        "prospecting_contact_filters",
        "prospecting_company_filters",
        "saved_searches_list",
        "lookalike_contact_filters",
        "lookalike_company_filters",
        "signals_contact_filters",
        "signals_company_filters",
        "recommendations_contacts_filters",
        "recommendations_companies_filters",
        "icp_filters_get",
        "icp_profiles_get",
        "icp_profile_create",
        "icp_profile_update",
        "icp_profile_status_set",
        "icp_profile_delete",
        "icp_suggestion_dismiss",
        "table_columns_catalog",
        "waterfall_status_get",
        "waterfall_settings_update",
        "account_usage",
      ],
    },
  },
});
