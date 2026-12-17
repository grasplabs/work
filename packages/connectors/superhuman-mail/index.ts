import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs the Business plan or higher; on Enterprise it is off until the
  // company asks Superhuman to turn it on.
  id: "superhuman-mail",
  name: "Superhuman Mail",
  catalog: { category: "Email and calendar", tags: ["Email", "Calendar"] },
  mcp: { url: "https://mcp.mail.superhuman.com/mcp", registration: "dcr" },
});
