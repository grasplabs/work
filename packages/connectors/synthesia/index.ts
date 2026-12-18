import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Rendering a draft, and creating or editing a Syren video, use credits;
  // its MCP page marks each tool that does. Those named are its tools that
  // only read.
  id: "synthesia",
  name: "Synthesia",
  catalog: { category: "Design and media", tags: ["Video generation"] },
  mcp: {
    url: "https://mcp.synthesia.io/mcp",
    registration: "dcr",
    paid: {
      except: [
        "get_brand_context",
        "get_video",
        "get_video_draft_status",
        "get_video_generation_status",
        "list_brand_kits",
        "list_styles",
        "list_templates",
        "search_videos",
        "syren_get_export_status",
        "syren_get_frame",
        "syren_get_publish_status",
        "syren_get_status",
        "syren_list_videos",
        "syren_show_video",
        "whoami",
      ],
    },
  },
});
