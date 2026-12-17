/**
 * An app each company has a host of its own at, under the vendor's name
 * (`acme.sample-company.test`), as connect's tests load it: one connector
 * written on `@grasp-os/sdk/connector` that signs in with OAuth 2.0, whose
 * token response names the company's host (`hostsFrom`), which connect
 * checks against its template and fills in as each request leaves. Its
 * authorization server and API are test/egress-credentials.test.ts's fake.
 * `items.send.create` says where its nested args hold what its card shows as an
 * email (pending.test.ts).
 */
import { auth, defineConnector, page, tool, v } from "@grasp-os/sdk/connector";

/** Where the app signs people in and issues tokens. */
export const sampleCompanyLoginHost = "login.sample-company.test";

/** Its host template: one label, the company's, under the app's name. */
export const sampleCompanyTemplate = "{company}.sample-company.test";

/** Where its token response names the company's host. */
export const sampleCompanyHostField = "api_domain";

const login = `https://${sampleCompanyLoginHost}`;

const Item = v.object({ id: v.string(), title: v.string() });
const Items = v.object({ items: v.array(Item) });

export default defineConnector({
  name: "sample-company",
  title: "Sample company app",
  hosts: [sampleCompanyTemplate],
  base: "/v1",
  auth: auth.oauth2({
    authorizeUrl: `${login}/oauth/authorize`,
    tokenUrl: `${login}/oauth/token`,
    scopes: {
      "items:read": "Read your items",
      "items:write": "Send your items",
    },
    hostsFrom: { [sampleCompanyTemplate]: `/${sampleCompanyHostField}` },
    account: {
      url: `https://${sampleCompanyTemplate}/v1/me`,
      id: "/id",
      name: "/name",
      email: "/email",
    },
  }),
  tools: {
    "items.list": tool({
      description: "Lists your items",
      readOnly: true,
      reach: "own",
      scopes: ["items:read"],
      routes: ["GET /items"],
      args: {},
      returns: page(Item),
      handler: async ({ api }, _args) => {
        const answer = await api.get("/items", { returns: Items });
        return { items: answer.items, next: null };
      },
    }),
    "items.send.create": tool({
      description: "Sends an item to people, as a message",
      readOnly: false,
      reach: "others",
      scopes: ["items:write"],
      routes: ["POST /items/send"],
      args: {
        message: v.object({
          subject: v.string(),
          body: v.object({ content: v.string() }),
          toRecipients: v.array(
            v.object({ emailAddress: v.object({ address: v.string() }) })
          ),
        }),
      },
      describe: {
        title: "Send an item",
        fields: [{ label: "Message", arg: "message" }],
        shows: {
          kind: "email",
          to: ["message", "toRecipients", "emailAddress", "address"],
          subject: ["message", "subject"],
          body: ["message", "body", "content"],
        },
      },
      returns: v.object({ id: v.string() }),
      handler: async ({ api }, { message }) =>
        await api.post("/items/send", {
          body: { message },
          returns: v.object({ id: v.string() }),
        }),
    }),
  },
});
