import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Making media spends the account's Picsart credits. Its public pages don't
  // name its tools, so none is named as free.
  id: "picsart",
  name: "Picsart",
  catalog: {
    category: "Design and media",
    tags: ["Image generation", "Video generation"],
  },
  mcp: {
    url: "https://api.picsart.com/gen-ai/mcp",
    registration: "dcr",
    paid: true,
  },
});
