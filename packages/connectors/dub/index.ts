import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The server for links. Dub's other one, dub-partners, runs partner
  // programs and their commissions.
  id: "dub",
  name: "Dub",
  domain: "dub.co",
  catalog: { category: "Marketing", tags: ["Link management"] },
  mcp: { url: "https://mcp.dub.sh/mcp/dub-links", registration: "dcr" },
});
