// e-Boekhouden.nl, bookkeeping for small Dutch companies, through its REST
// API: its reads alone. The tools are generated (tools.gen.ts) from the
// vendor's public spec beside this file, from a copy of it. The copy is
// trimmed first of what the generator never reads and this public
// repository keeps out: every `example` (the vendor's sample answers name
// a company, and people with their mail addresses). From the repo's root:
//
//   node scripts/connectors/connector-openapi.ts packages/connectors/e-boekhouden/src \
//     https://api.e-boekhouden.nl/openapi/v1.json --file <the copy> \
//     --scheme bearer --reach company --methods GET \
//     --list items --offset offset --limit limit --most 2000
//
// The person makes an API token in e-Boekhouden (Beheer > API-tokens).
// Connect posts it to `/v1/session` for a session token that lasts as long
// as the answer's `expiresIn` says, sent as a bearer token, and posts it
// again once the session runs out. The vendor asks each session for a
// `source` too, 1 to 10 letters, digits, spaces or underscores, that
// names the integration to its support: the name the person gives this
// account, which is shown where the token never is. It is the account's
// ID too, so each administration needs a label of its own: a second
// connection given the same label is that account, and its token
// replaces the first's. A label outside the vendor's pattern is refused
// at the vendor, as a sign-in it refused. A login field has no help text
// in the connect form yet (its label is its name), so the form can't say
// this before the person types it.
//
// The spec's server is the API's root, so the connector has no base path
// (the generated `base` is empty). Each list that pages declares `offset`
// and `limit` (at most 2000) as query counts, and answers its page in
// `items`, so its tool reads by offset and asks for 2000 unless told less.
// The two lists that declare neither (ledger balances, product groups)
// answer in one page.
import { auth, defineConnector, v } from "@grasp-os/sdk/connector";

import { hosts, openapi, tools } from "./tools.gen.ts";

export default defineConnector({
  id: "e-boekhouden",
  name: "e-Boekhouden.nl",
  domain: "e-boekhouden.nl",
  catalog: { category: "Finance and accounting", tags: ["Accounting"] },
  hosts,
  openapi,
  auth: auth.login({
    fields: { source: v.string(), apiToken: v.string() },
    account: "source",
    request: {
      url: "https://api.e-boekhouden.nl/v1/session",
      json: { accessToken: "{apiToken}", source: "{source}" },
    },
    token: { from: "/token", header: "authorization", prefix: "Bearer " },
    expiresIn: "/expiresIn",
  }),
  tools,
});
