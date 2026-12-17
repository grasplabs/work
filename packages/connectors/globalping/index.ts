import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Each test above the free hourly number costs a credit, on Globalping's
  // page on credits. Those named run no test. Anyone with a measurement's ID
  // can read its result.
  id: "globalping",
  name: "Globalping",
  domain: "globalping.io",
  catalog: { category: "Developer tools", tags: ["Network monitoring"] },
  mcp: {
    url: "https://mcp.globalping.dev/mcp",
    registration: "dcr",
    paid: {
      except: [
        "locations",
        "limits",
        "getMeasurement",
        "compareLocations",
        "authStatus",
      ],
    },
  },
});
