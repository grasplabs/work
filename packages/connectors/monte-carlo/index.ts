import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Its docs: the server itself isn't metered, but having its agent triage or
  // troubleshoot an alert uses credits. Those named only read.
  id: "monte-carlo",
  name: "Monte Carlo",
  catalog: { category: "Data and analytics", tags: ["Data quality"] },
  mcp: {
    url: "https://mcp.getmontecarlo.com/mcp",
    registration: "dcr",
    paid: {
      except: [
        "get_agent_metadata",
        "get_agent_trace",
        "get_alerts",
        "get_asset_lineage",
        "get_monitors",
        "get_table",
        "get_use_case_tables",
        "search",
      ],
    },
  },
});
