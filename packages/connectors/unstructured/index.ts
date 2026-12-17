import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Each page it processes is billed, on Unstructured's billing page. Its docs
  // don't say which tools are free, so none is named as such.
  id: "unstructured",
  name: "Unstructured",
  catalog: {
    category: "Files and documents",
    tags: ["Document processing"],
  },
  mcp: {
    url: "https://mcp.transform.unstructured.io/",
    registration: "dcr",
    paid: true,
  },
});
