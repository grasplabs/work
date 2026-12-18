import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Enrichment and company search spend the company's Apollo credits. Those
  // named cost 0 credits on Apollo's own pages for them, and its plugin calls
  // the organization lookup free.
  id: "apollo",
  name: "Apollo.io",
  catalog: { category: "CRM", tags: ["Sales intelligence"] },
  mcp: {
    url: "https://mcp.apollo.io/mcp",
    registration: "dcr",
    paid: {
      except: [
        "apollo_users_api_profile",
        "apollo_mixed_people_api_search",
        "apollo_organizations_lookup",
        "apollo_contacts_search",
        "apollo_contacts_create",
        "apollo_contacts_bulk_create",
        "apollo_contact_stages_index",
        "apollo_account_stages_index",
        "apollo_email_accounts_index",
        "apollo_emailer_campaigns_search",
        "apollo_emailer_campaigns_approve",
        "apollo_emailer_campaigns_add_contact_ids",
        "apollo_emailer_campaigns_remove_or_stop_contact_ids",
      ],
    },
  },
});
