import { auth, defineConnector, tool, v } from "@grasp-os/sdk/connector";

import { customerTools } from "./customers.ts";
import { orderTools } from "./orders.ts";
import { productTools } from "./products.ts";
import { apiBase, flag, id, shopHost, text } from "./shopify.ts";

const Shop = v.object({
  id,
  name: text,
  domain: text,
  myshopify_domain: text,
  email: text,
  country_code: text,
  currency: text,
  enabled_presentment_currencies: v.array(v.string()).nullable().optional(),
  iana_timezone: text,
  primary_locale: text,
  taxes_included: flag,
  plan_display_name: text,
  created_at: text,
});

/**
 * One Shopify shop, read and never changed.
 *
 * Sign-in: the shop's owner makes an app in Shopify's developer dashboard,
 * under the same organization as the shop, installs it on the shop, and an
 * admin gives Grasp its client ID and secret. Connect trades them for a
 * token (OAuth 2.0's client credentials), which lasts a day, and does it
 * again when it lapses. What the app may read is what it was given there:
 * `read_orders`, `read_products` and `read_customers`, with
 * `read_all_orders` for orders older than 60 days, and Shopify's protected
 * customer data access for names, addresses and contact details. Grasp asks
 * for none of it, and cannot add to it.
 */
export default defineConnector({
  id: "shopify",
  name: "Shopify",
  domain: "shopify.com",
  catalog: { category: "Commerce", tags: ["Online store"] },
  hosts: [shopHost],
  base: apiBase,
  auth: auth.login({
    fields: { clientId: v.string(), clientSecret: v.string() },
    account: "clientId",
    request: {
      url: `https://${shopHost}/admin/oauth/access_token`,
      form: {
        grant_type: "client_credentials",
        client_id: "{clientId}",
        client_secret: "{clientSecret}",
      },
    },
    token: { from: "/access_token", header: "x-shopify-access-token" },
    expiresIn: "/expires_in",
  }),
  tools: {
    ...orderTools,
    ...productTools,
    ...customerTools,
    "shop.show": tool({
      description:
        "Reads the shop itself: its name, addresses on the web, currency, time zone and plan",
      readOnly: true,
      reach: "company",
      routes: ["GET /shop.json"],
      args: {},
      returns: Shop,
      handler: async ({ api }) => {
        const { shop } = await api.get("/shop.json", {
          returns: v.object({ shop: Shop }),
        });
        return shop;
      },
    }),
  },
});
