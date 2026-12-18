import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Enrichment and full profiles spend the company's Surfe credits, and
  // searches do past its allowance. Those named have the cost "Free" on
  // Surfe's tools page, the two that resolve a person or company included.
  id: "surfe",
  name: "Surfe",
  catalog: { category: "CRM", tags: ["Sales intelligence"] },
  mcp: {
    url: "https://mcp.surfe.com/v2/mcp",
    registration: "dcr",
    paid: {
      except: [
        "people_filters",
        "people_resolve",
        "people_enrich_get",
        "people_enrich_organization_list",
        "companies_filters",
        "companies_resolve",
        "lists_browse",
        "lists_get",
        "lists_create",
        "lists_query",
        "lists_update",
        "lists_lifecycle",
        "lists_copy",
        "lists_exceptions_get",
        "lists_exceptions_put",
        "lists_exceptions_remove",
        "lists_selection_get",
        "lists_rows_add",
        "lists_contacts_add",
        "lists_companies_add",
        "lists_contact_update",
        "account_status",
        "account_whoami",
      ],
    },
  },
});
