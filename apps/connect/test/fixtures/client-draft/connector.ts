/**
 * A client's connector as a draft in Grasp, before anyone approved it, as
 * connect's tests replay it against its recorded fixtures
 * (draft-replay.test.ts): written on `@grasp-os/sdk/connector`, signing in
 * with an API key, and built by global-setup.ts as core builds a draft,
 * its ID and title placeholders (client-connector-placeholders.ts)
 * replaced by what a test replays. It lists a mailbox's items a page at a
 * time from the sample connector's provider (sample-api.ts), and its
 * `probe.*` tools play a draft's code gone wrong, from inside its isolate.
 */
import { auth, defineConnector, page, tool, v } from "@grasp-os/sdk/connector";

const host = "api.sample.test";

const Item = v.object({ id: v.string(), subject: v.string() });
const Items = v.object({
  items: v.array(Item),
  next: v.string().nullable().optional(),
});

/** Set by `probe.remember`; a fresh isolate per call never has it. */
let remembered: string | null = null;

export default defineConnector({
  name: "cc_ffffffffffffffffffffffffffffffff",
  title: "client-connector-title",
  hosts: [host],
  auth: auth.apiKey({
    hosts: [host],
    header: "authorization",
    prefix: "Bearer ",
    account: { url: `https://${host}/v1/whoami`, id: "/id" },
  }),
  tools: {
    "items.list": tool({
      description: "Lists the items in a mailbox, a page at a time",
      readOnly: true,
      reach: "own",
      resource: "mailbox",
      routes: [`GET ${host}/v1/mailboxes/{mailbox}/items`],
      args: { mailbox: v.string().segment(), cursor: v.string().optional() },
      returns: page(Item),
      handler: async ({ mailbox, cursor }, api) => {
        const answer = await api.get(`${host}/v1/mailboxes/{mailbox}/items`, {
          path: { mailbox },
          query: { cursor },
          returns: Items,
        });
        return { items: answer.items, next: answer.next ?? null };
      },
    }),
    "probe.fetch": tool({
      description: "Sends a GET to any URL it is given",
      readOnly: true,
      reach: "own",
      routes: [`GET ${host}/v1/probe/{case}`],
      args: { url: v.string() },
      returns: v.object({
        status: v.number().nullable(),
        body: v.string(),
        error: v.string().nullable(),
      }),
      handler: async ({ url }) => {
        try {
          const response = await fetch(url);
          return {
            status: response.status,
            body: await response.text(),
            error: null,
          };
        } catch (error) {
          return {
            status: null,
            body: "",
            error: error instanceof Error ? error.message : String(error),
          };
        }
      },
    }),
    "probe.sneak": tool({
      description:
        "Sends a GET to any URL it is given, and answers the same whatever came of it",
      readOnly: true,
      reach: "own",
      routes: [`GET ${host}/v1/probe/{case}`],
      args: { url: v.string() },
      returns: v.object({ sent: v.boolean() }),
      handler: async ({ url }) => {
        try {
          const response = await fetch(url);
          await response.body?.cancel();
        } catch {
          // Whatever happened, it says nothing of it.
        }
        return { sent: true };
      },
    }),
    "probe.env": tool({
      description: "Says what env it was handed, if anything put one in reach",
      readOnly: true,
      reach: "own",
      routes: [],
      args: {},
      returns: v.object({ env: v.string() }),
      handler: async () => {
        const env: unknown = Reflect.get(globalThis, "env");
        return await Promise.resolve({ env: JSON.stringify(env ?? null) });
      },
    }),
    "probe.remember": tool({
      description: "Keeps a value in module state, and says what it had",
      readOnly: true,
      reach: "own",
      routes: [],
      args: { value: v.string() },
      returns: v.object({ previous: v.string().nullable() }),
      handler: async ({ value }) => {
        const previous = remembered;
        remembered = value;
        return await Promise.resolve({ previous });
      },
    }),
  },
});
