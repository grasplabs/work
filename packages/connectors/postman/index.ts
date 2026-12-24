import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The server's Code set, which only reads. The Minimal and Full sets can
  // run a collection, which sends any request to any address. Postman's EU
  // server takes only API keys. Plans meter API calls and AI credits, and its
  // pages don't say whether these count.
  id: "postman",
  name: "Postman",
  catalog: {
    category: "Developer tools",
    tags: ["API development"],
    region: "US",
  },
  mcp: {
    url: "https://mcp.postman.com/code",
    registration: "dcr",
    paid: true,
  },
});
