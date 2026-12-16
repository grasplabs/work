/**
 * An app that signs in with OAuth 2.0, as connect's tests load it: one
 * connector, its provider record (`signIn`) included, and no change to
 * connect. Its provider is test/app-provider.ts's fake.
 */
import { defineConnector, tool, ToolError, v } from "@grasp-os/sdk/connector";

/** Where the app signs people in and issues tokens. */
export const sampleOAuthAuthHost = "auth.sample-oauth.test";

/** The app's API, which its connector calls. */
export const sampleOAuthApiHost = "api.sample-oauth.test";

const api = `https://${sampleOAuthApiHost}`;

const Item = v.object({ id: v.string(), title: v.string() });
const Items = v.object({ items: v.array(Item) });

export default defineConnector({
  name: "sample-oauth",
  title: "Sample OAuth app",
  auth: {
    signIn: {
      kind: "oauth2",
      authorizationEndpoint: `https://${sampleOAuthAuthHost}/oauth/authorize`,
      tokenEndpoint: `https://${sampleOAuthAuthHost}/oauth/token`,
      revocationEndpoint: `https://${sampleOAuthAuthHost}/oauth/revoke`,
      revokeByHand: `https://${sampleOAuthAuthHost}/account/apps`,
      scopes: ["items:read", "items:write", "offline"],
      // As some apps have it: a comma, and the client in HTTP Basic.
      scopeSeparator: ",",
      clientAuthentication: "client_secret_basic",
      authorizationParams: { access_type: "offline" },
      account: {
        url: `${api}/v1/me`,
        id: "/data/id",
        name: "/data/name",
        email: "/data/email",
      },
    },
  },
  hosts: [sampleOAuthApiHost],
  tools: {
    "items.list": tool({
      description: "Lists the items on a board",
      args: { board: v.string().min(1) },
      returns: Items,
      readOnly: true,
      reach: "own",
      scopes: ["items:read", "items:write"],
      resource: "board",
      routes: ["GET /v1/boards/{board}/items"],
      handler: async (_ctx, { board }) => {
        const response = await fetch(
          `${api}/v1/boards/${encodeURIComponent(board)}/items`
        );
        if (response.status === 403) {
          throw new ToolError("The app refused access", {
            code: "access_denied",
          });
        }
        if (!response.ok) {
          throw new ToolError(`The app answered ${response.status}`, {
            notPerformed: response.status >= 500,
          });
        }
        const checked = Items["~standard"].validate(await response.json());
        if (checked.issues !== undefined) {
          throw new Error("The provider returned invalid items");
        }
        return checked.value;
      },
    }),
  },
});
