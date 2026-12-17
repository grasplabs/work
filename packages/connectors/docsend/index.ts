import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs the Standard plan or higher, with MCP on in DocSend's company
  // settings (AI use).
  id: "docsend",
  name: "DocSend",
  catalog: { category: "Files and documents", tags: ["Document sharing"] },
  mcp: { url: "https://docsend.com/mcp", registration: "dcr" },
});
