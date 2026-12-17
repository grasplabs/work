import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Heavy operations use the plan's monthly budget (its pricing page);
  // routine reads are free, but its pages don't say which tools are which.
  id: "frase",
  name: "Frase",
  catalog: { category: "Marketing", tags: ["SEO", "Content"] },
  mcp: {
    url: "https://next.frase.io/api/mcp",
    registration: "dcr",
    paid: true,
  },
});
