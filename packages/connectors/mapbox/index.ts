import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Mapbox bills a company per API request, by its pricing page. Those named
  // work offline and send none, by its MCP server's page.
  id: "mapbox",
  name: "Mapbox",
  catalog: { category: "Developer tools", tags: ["Maps"] },
  mcp: {
    url: "https://mcp.mapbox.com/mcp",
    registration: "dcr",
    paid: {
      except: [
        "area_tool",
        "bbox_tool",
        "bearing_tool",
        "buffer_tool",
        "centroid_tool",
        "convex_tool",
        "destination_tool",
        "difference_tool",
        "distance_tool",
        "intersect_tool",
        "length_tool",
        "midpoint_tool",
        "nearest_point_on_line_tool",
        "nearest_point_tool",
        "points_within_polygon_tool",
        "simplify_tool",
        "union_tool",
      ],
    },
  },
});
