import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Generating a component spends the company's AI credits, and a free account
  // gets two components' code a day. 21st.dev's pricing page calls those named
  // free or unlimited on every plan. An ID starts with a letter.
  id: "twenty-first-dev",
  name: "21st.dev",
  catalog: { category: "Design and media", tags: ["UI components"] },
  mcp: {
    url: "https://21st.dev/api/mcp",
    registration: "dcr",
    paid: { except: ["search", "get_inspiration", "search_logo"] },
  },
});
