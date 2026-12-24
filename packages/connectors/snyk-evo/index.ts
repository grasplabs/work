import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Snyk's default US region; its other regions have servers of their own.
  // Snyk turns on Evo for the company first. No call costs: its plans page
  // charges Evo per contributor, machine or assessment.
  id: "snyk-evo",
  name: "Evo by Snyk",
  catalog: { category: "Developer tools", tags: ["Security"], region: "US" },
  mcp: { url: "https://evo.snyk.io/mcp", registration: "dcr" },
});
