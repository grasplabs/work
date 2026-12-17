import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // It only reads. A company needs the Essentiel plan or above.
  id: "pennylane",
  name: "Pennylane",
  catalog: { category: "Finance and accounting", tags: ["Accounting"] },
  mcp: { url: "https://mcp.pennylane.com/mcp", registration: "dcr" },
});
