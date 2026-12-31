// Bouwmakers, software for construction companies, through its REST API: its
// reads alone, since the vendor doesn't offer writing as standard. The tools
// are generated (tools.gen.ts) from the spec beside this file, which the
// vendor keeps behind a password, so from a copy of it. The copy is trimmed
// first of what the generator never reads and this public repository keeps
// out: every `example` (the vendor's sample answers name real people) and
// `info`'s `description`, `contact` and `x-logo`. From the repo's root:
//
//   node scripts/connectors/connector-openapi.ts packages/connectors/bouwmakers/src \
//     https://apidocs.bouwmakers.nl/bouwmakers.yml --file <the copy> \
//     --scheme apikeyAuth --reach company --methods GET \
//     --server 'https://{company}.bouwmakers.nl/api/v1' \
//     --list result --page current_page
//
// Each customer has an address of its own under the vendor's, and every
// request names the customer's company (Beheer > Bedrijven) and who asks.
import { auth, defineConnector, v } from "@grasp-os/sdk/connector";

import { base, hosts, openapi, tools } from "./tools.gen.ts";

export default defineConnector({
  id: "bouwmakers",
  name: "Bouwmakers",
  domain: "bouwmakers.nl",
  catalog: { category: "Finance and accounting", tags: ["Construction"] },
  hosts,
  base,
  openapi,
  auth: auth.fields({
    fields: {
      companyId: v.string(),
      apiKey: v.string(),
      apiSecret: v.string(),
    },
    account: "companyId",
    headers: {
      "api-key": { base64: "{apiKey}:{apiSecret}" },
      "company-id": "{companyId}",
      "user-agent": "Grasp (joingrasp.com)",
    },
    check: {
      url: "https://{company}.bouwmakers.nl/api/v1/companies",
      holds: "/result/0/id",
    },
  }),
  tools,
});
