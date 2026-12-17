/**
 * The sample cookie ERP (sample-cookie-connector.ts), as a connector that
 * also reads how long its session lasts from the login's answer, so
 * connect reads that answer's body for a session it finds in a cookie.
 */
import { auth, defineConnector, page, tool, v } from "@grasp-os/sdk/connector";

import {
  sampleCookieHost,
  sampleCookieName,
} from "./sample-cookie-connector.ts";

const Order = v.object({ id: v.string(), title: v.string() });
const Orders = v.object({ items: v.array(Order) });

export default defineConnector({
  name: "sample-cookie-expiry",
  title: "Sample cookie ERP with an expiry",
  hosts: [sampleCookieHost],
  base: "/session",
  auth: auth.login({
    fields: { user: v.string(), secret: v.string() },
    account: "user",
    request: {
      url: `https://${sampleCookieHost}/session/login`,
      form: { user: "{user}", secret: "{secret}", client: "grasp" },
    },
    token: { cookie: sampleCookieName },
    expiresIn: "/expires_in",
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
