import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The server of Opik Cloud. A company that hosts Opik has an address of its own.
  id: "opik",
  name: "Opik",
  catalog: { category: "Developer tools", tags: ["AI observability"] },
  mcp: { url: "https://www.comet.com/opik/api/v1/mcp", registration: "dcr" },
});
