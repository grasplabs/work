/**
 * A client's connector as a draft in Grasp whose host is a template, one
 * per company (`{company}.sample-erp.test`), filled for each connection by
 * connect's egress alone: built by global-setup.ts as core builds a draft,
 * its ID and title placeholders (client-connector-placeholders.ts)
 * replaced by what a test replays (draft-replay.test.ts). Its code sends
 * to the template's stand-in; `probe.fetch` sends to any URL it is given.
 */
import { auth, defineConnector, tool, v } from "@grasp-os/sdk/connector";

const host = "{company}.sample-erp.test";

const Order = v.object({ id: v.string(), total: v.number() });

export default defineConnector({
  name: "cc_ffffffffffffffffffffffffffffffff",
  title: "client-connector-title",
  hosts: [host],
  base: "/v1",
  auth: auth.apiKey({
    header: "x-api-key",
    account: { url: `https://${host}/v1/whoami`, id: "/id" },
  }),
  tools: {
    "orders.get": tool({
      description: "Reads an order",
      readOnly: true,
      reach: "own",
      resource: "order",
      routes: ["GET /orders/{order}"],
      args: { order: v.string().segment() },
      returns: Order,
      handler: async ({ order }, api) =>
        await api.get("/orders/{order}", {
          path: { order },
          returns: Order,
        }),
    }),
    "probe.fetch": tool({
      description: "Sends a GET to any URL it is given",
      readOnly: true,
      reach: "own",
      routes: ["GET /probe/{case}"],
      args: { url: v.string() },
      returns: v.object({ status: v.number(), body: v.string() }),
      handler: async ({ url }) => {
        const response = await fetch(url);
        return { status: response.status, body: await response.text() };
      },
    }),
  },
});
