/**
 * An app whose searches cost money, as connect's tests load it: one
 * connector written on `@grasp-os/sdk/connector` that declares one tool
 * `paid`, beside a read and a change that cost nothing.
 */
import { auth, defineConnector, page, tool, v } from "@grasp-os/sdk/connector";

/** The app's API, which its connector calls and its key is checked at. */
export const samplePaidHost = "api.sample-paid.test";

const Person = v.object({ id: v.string() });
const People = v.object({ items: v.array(Person) });

export default defineConnector({
  name: "sample-paid",
  title: "Sample paid app",
  hosts: [samplePaidHost],
  auth: auth.apiKey({
    header: "x-api-key",
    account: {
      url: `https://${samplePaidHost}/me`,
      id: "/id",
      email: "/email",
    },
  }),
  tools: {
    "matches.list": tool({
      description: "Searches the app's people, billed by the search",
      readOnly: true,
      reach: "own",
      paid: true,
      routes: ["GET /matches"],
      args: { query: v.string() },
      returns: page(Person),
      handler: async ({ api }, { query }) => {
        const { items } = await api.get("/matches", {
          query: { query },
          returns: People,
        });
        return { items, next: null };
      },
    }),
    "people.list": tool({
      description: "Lists the people saved already",
      readOnly: true,
      reach: "own",
      routes: ["GET /people"],
      args: {},
      returns: page(Person),
      handler: async ({ api }, _args) => {
        const { items } = await api.get("/people", { returns: People });
        return { items, next: null };
      },
    }),
    "people.create": tool({
      description: "Saves a person",
      readOnly: false,
      reach: "own",
      routes: ["POST /people"],
      args: { name: v.string() },
      returns: Person,
      handler: async ({ api }, { name }) =>
        await api.post("/people", {
          body: { name },
          returns: Person,
        }),
    }),
  },
});
