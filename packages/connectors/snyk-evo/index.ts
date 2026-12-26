import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The first of Snyk's two US regions; its other regions have servers of
  // their own. So no `region`: "US" would tell the second's accounts wrong.
  // Snyk turns on Evo for the company first. No call costs: its plans page
  // charges Evo per contributor, machine or assessment.
  id: "snyk-evo",
  name: "Evo by Snyk",
  catalog: { category: "Developer tools", tags: ["Security"] },
  mcp: { url: "https://evo.snyk.io/mcp", registration: "dcr" },
});
