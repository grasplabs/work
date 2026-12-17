/**
 * An app that signs in with a call (`auth.login`) on a host each client
 * runs on its own: its host is a template (`{host}`), which the admin
 * would give with the fields. The connect form asks for no template's
 * host yet, so the catalog leaves it out, and core neither lists its
 * tools nor connects it.
 */
import { auth, defineConnector, page, tool, v } from "@grasp-os/sdk/connector";

const Order = v.object({ id: v.string(), title: v.string() });
const Orders = v.object({ items: v.array(Order) });

export default defineConnector({
  name: "sample-login-host",
  title: "Sample login app on a host of its own",
  hosts: ["{host}"],
  base: "/api",
  auth: auth.login({
    fields: { userName: v.string(), password: v.string() },
    account: "userName",
    request: {
      url: "https://{host}/api/auth/login",
      json: { userName: "{userName}", password: "{password}" },
    },
    token: { from: "/token", header: "authorization", prefix: "Bearer " },
  }),
  tools: {
    "orders.list": tool({
      description: "Lists the orders",
      readOnly: true,
      reach: "own",
      routes: ["GET /orders"],
      args: {},
      returns: page(Order),
      handler: async ({ api }, _args) => {
        const answer = await api.get("/orders", { returns: Orders });
        return { items: answer.items, next: null };
      },
    }),
  },
});
