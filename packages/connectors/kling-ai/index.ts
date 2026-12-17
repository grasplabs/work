import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The server for accounts on kling.ai. Those on klingai.com, for China, have
  // their own, and an entry holds one address. Generating spends the account's
  // Kling credits. Those named are the connection check, which its plugin's
  // guide says uses none.
  id: "kling-ai",
  name: "Kling AI",
  catalog: {
    category: "Design and media",
    tags: ["Video generation", "Image generation"],
  },
  mcp: {
    url: "https://kling.ai/mcp/plugin",
    registration: "dcr",
    paid: { except: ["query_membership_and_credits", "who_am_i"] },
  },
});
