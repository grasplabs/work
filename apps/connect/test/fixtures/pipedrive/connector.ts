/**
 * Pipedrive, as a connector generated from its vendor's OpenAPI spec
 * (GRA-2319): tools.gen.ts is the compiler's, from openapi.yaml beside
 * this file (scripts/connectors/connector-openapi.ts), and this file adds what no
 * spec says: whose account a key is, and a sync of its deals
 * (deals-sync.ts). A test fixture, not a release connector: an App lists
 * deals through it in core's tests (resource-connectors-openapi.test.ts),
 * and connect's tests poll its sync (declared-syncs.test.ts), each
 * against a fake of Pipedrive.
 */
import { auth, defineConnector } from "@grasp-os/sdk/connector";

import { deals } from "./deals-sync.ts";
import { base, hosts, openapi, signIn, tools } from "./tools.gen.ts";

export default defineConnector({
  // Not `pipedrive`, which is the release connector serving its MCP server.
  id: "sample-pipedrive",
  name: "Pipedrive",
  hosts,
  base,
  openapi,
  auth: auth.apiKey({
    ...signIn,
    account: {
      url: "https://api.pipedrive.com/api/v1/users/me",
      id: "/data/id",
      name: "/data/name",
      email: "/data/email",
    },
  }),
  tools,
  events: { deals },
});
