import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "prodpad",
  name: "ProdPad",
  catalog: { category: "Projects and tasks" },
  mcp: { url: "https://api.prodpad.com/mcp", registration: "dcr" },
});
