import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Bird bills what it sends, and each phone number or email address it
  // looks up (lookup_phone_number, lookup_email), which only reads. Its
  // docs don't say which tools are free, so none is named as such.
  id: "bird",
  name: "Bird",
  catalog: { category: "Chat", tags: ["Customer messaging"] },
  mcp: {
    url: "https://mcp.bird.com/",
    registration: "dcr",
    paid: true,
  },
});
