import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "marker-io",
  name: "Marker.io",
  catalog: { category: "Projects and tasks", tags: ["Bug reporting"] },
  mcp: { url: "https://connect.marker.io/mcp", registration: "dcr" },
});
