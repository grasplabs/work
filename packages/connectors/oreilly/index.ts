import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Its search server, for every O'Reilly member. The Expert server is an
  // add-on with an address of its own.
  id: "oreilly",
  name: "O'Reilly",
  catalog: { category: "Files and documents", tags: ["Training"] },
  mcp: {
    url: "https://api.oreilly.com/api/search/v1/mcp",
    registration: "dcr",
  },
});
