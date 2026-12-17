import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Generating and transforming an image use AI credits, and no other tool
  // does, by its MCP page. Those named are its tools that only read. Those
  // Grasp never runs, by their names, aren't listed.
  id: "sanity",
  name: "Sanity",
  catalog: { category: "Design and media", tags: ["Content management"] },
  mcp: {
    url: "https://mcp.sanity.io/",
    registration: "dcr",
    paid: {
      except: [
        "assets_upload_status",
        "cors_origins_list",
        "documents_validate",
        "get_document",
        "get_project_studios",
        "get_schema",
        "list_datasets",
        "list_embeddings_indices",
        "list_organizations",
        "list_projects",
        "list_releases",
        "list_workspace_schemas",
        "media_library_get_document",
        "media_library_get_schema",
        "media_library_list",
        "media_library_list_asset_references",
        "media_library_query_documents",
        "query_documents",
        "read_docs",
        "schema_type_get",
        "search_docs",
        "usage_history_get",
        "usage_snapshot_get",
      ],
    },
  },
});
