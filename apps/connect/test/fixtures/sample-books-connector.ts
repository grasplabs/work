/**
 * An app each client reaches at its own name under the vendor's domain,
 * such as books software at `acme.sample-books.test`: one connector
 * written on `@grasp-os/sdk/connector` whose host is a template of one
 * label (`{company}.sample-books.test`), given with an API key by whoever
 * connects it, and filled by connect's egress alone. Its account lookup
 * names no address, so its connections are the company's alone.
 */
import { auth, defineConnector, page, tool, v } from "@grasp-os/sdk/connector";

/** Its host template: the company's name under the vendor's domain. */
export const sampleBooksTemplate = "{company}.sample-books.test";

/** The header the app takes its key in. */
export const sampleBooksHeader = "x-books-key";

const Item = v.object({ id: v.string(), title: v.string() });
const Items = v.object({ items: v.array(Item) });

export default defineConnector({
  name: "sample-books",
  title: "Sample books app",
  hosts: [sampleBooksTemplate],
  base: "/v1",
  auth: auth.apiKey({
    header: sampleBooksHeader,
    account: { url: `https://${sampleBooksTemplate}/v1/me`, id: "/id" },
  }),
  tools: {
    "ledgers.list": tool({
      description: "Lists the ledgers",
      readOnly: true,
      reach: "company",
      routes: ["GET /ledgers"],
      args: {},
      returns: page(Item),
      handler: async ({ api }, _args) => {
        const answer = await api.get("/ledgers", { returns: Items });
        return { items: answer.items, next: null };
      },
    }),
  },
});
