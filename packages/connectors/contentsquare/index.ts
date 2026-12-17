import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // A Contentsquare Customer Admin sets it up first, under Connected apps in
  // the account settings. Calls that answer analytics use an allowance the
  // whole account shares, and more can be bought, by its help pages. They
  // don't name the tools that don't count, so none is named as free.
  id: "contentsquare",
  name: "Contentsquare",
  catalog: { category: "Data and analytics", tags: ["Product analytics"] },
  mcp: {
    url: "https://api.contentsquare.com/mcp",
    registration: "dcr",
    paid: true,
  },
});
