import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Each screenshot it renders counts towards the plan's quota, and nothing
  // else does, on ScreenshotOne's pricing page.
  id: "screenshotone",
  name: "ScreenshotOne",
  catalog: { category: "Developer tools", tags: ["Screenshots"] },
  mcp: {
    url: "https://mcp.screenshotone.com/",
    registration: "dcr",
    paid: { except: ["get-usage"] },
  },
});
