import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs a paid Juicebox plan. Leads its agents find, full profiles and
  // contact details each use up that plan's credits. Named as free are the
  // tools that return none of them and start nothing.
  id: "juicebox",
  name: "Juicebox",
  catalog: { category: "HR", tags: ["Recruiting"] },
  mcp: {
    url: "https://mcp.juicebox.ai/v1",
    registration: "dcr",
    paid: {
      except: [
        "get_agent_schema",
        "get_network",
        "get_schema",
        "get_sequence",
        "list_candidate_labels",
        "list_sequence_runs",
        "list_sequences",
        "preview_enrollment_cost",
      ],
    },
  },
});
