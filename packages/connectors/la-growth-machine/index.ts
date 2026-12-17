import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Enriching leads spends the company's credits, also when a lead enters or
  // a campaign starts with enrichment on. Those named only read, and La
  // Growth Machine lists spending among what its write tools do.
  id: "la-growth-machine",
  name: "La Growth Machine",
  catalog: { category: "CRM", tags: ["Sales engagement"] },
  mcp: {
    url: "https://mcp.lagrowthmachine.com/",
    registration: "dcr",
    paid: {
      except: [
        "ask_your_outbound",
        "get_audience",
        "get_audience_leads",
        "get_bigquery_logs_guide",
        "get_campaign",
        "get_campaign_by_code",
        "get_campaign_leads_stats",
        "get_campaign_messages",
        "get_campaign_sequence",
        "get_campaign_stats",
        "get_campaign_steps",
        "get_conversation_messages",
        "get_conversations_to_reply",
        "get_credits",
        "get_enrich_result",
        "get_favourite_conversations",
        "get_lead_conversations",
        "get_lead_logs",
        "get_lead_message",
        "get_public_campaign_sequence",
        "get_sequence_graph_guide",
        "get_shared_campaign_sequence",
        "get_unread_conversations",
        "list_audiences",
        "list_campaigns",
        "list_identities",
        "list_identity_email_addresses",
        "list_lead_messages",
        "list_manual_tasks",
        "list_members",
        "list_public_campaigns",
        "list_workspaces",
        "preview_campaign_sequence",
        "search_conversations",
        "search_lead",
        "validate_campaign_sequence",
      ],
    },
  },
});
