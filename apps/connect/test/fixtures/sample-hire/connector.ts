/**
 * An app generated from a spec that leaves out most of what a connector
 * needs (openapi.yaml beside this file, made up): its reads alone, at the
 * company's own name under the vendor's domain, its lists paged by number,
 * signed in with a key and its secret joined in one header, the company's
 * branch in another, and the caller's name the vendor asks of every
 * request. Generated, from the repo's root, with:
 *
 *   node scripts/connectors/connector-openapi.ts apps/connect/test/fixtures/sample-hire \
 *     https://docs.sample-hire.test/openapi.yaml \
 *     --file apps/connect/test/fixtures/sample-hire/openapi.yaml \
 *     --scheme hireKey --reach company --methods GET \
 *     --server 'https://{company}.sample-hire.test/v2' \
 *     --list entries --page sheet
 */
import { auth, defineConnector, v } from "@grasp-os/sdk/connector";

import { base, hosts, openapi, tools } from "./tools.gen.ts";

export default defineConnector({
  id: "sample-hire",
  name: "Sample hire",
  hosts,
  base,
  openapi,
  auth: auth.fields({
    fields: { branch: v.string(), key: v.string(), secret: v.string() },
    account: "branch",
    headers: {
      "x-hire-key": { prefix: "Hire ", base64: "{key}:{secret}" },
      "x-hire-branch": "{branch}",
      accept: "application/vnd.sample-hire+json",
      "user-agent": "Grasp (joingrasp.com)",
    },
    check: {
      url: "https://{company}.sample-hire.test/v2/depots",
      holds: "/entries/0/id",
    },
  }),
  tools,
});
