/**
 * An app generated from a spec that documents its paging once, for all of
 * its lists (openapi.yaml beside this file, made up): its reads alone,
 * each list read by an offset and a limit, of at most three items a page,
 * whether its operation declares them or not. Generated, from the repo's
 * root, with:
 *
 *   node scripts/connectors/connector-openapi.ts apps/connect/test/fixtures/sample-tally \
 *     https://docs.sample-tally.test/openapi.yaml \
 *     --file apps/connect/test/fixtures/sample-tally/openapi.yaml \
 *     --reach company --methods GET \
 *     --list objects --offset offset --limit limit --most 3 --every-list
 */
import { auth, defineConnector, v } from "@grasp-os/sdk/connector";

import { base, hosts, openapi, signIn, tools } from "./tools.gen.ts";

export default defineConnector({
  id: "sample-tally",
  name: "Sample tally",
  hosts,
  base,
  openapi,
  auth: auth.fields({
    fields: { tally: v.string(), key: v.string() },
    account: "tally",
    headers: { [signIn.header]: "{key}", "x-tally": "{tally}" },
    check: { url: "https://api.sample-tally.test/v1/totals", holds: "/total" },
  }),
  tools,
});
