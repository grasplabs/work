import { page, tool, v } from "@grasp-os/sdk/connector";

import {
  Address,
  amount,
  askedId,
  flag,
  id,
  listFilter,
  listed,
  otherId,
  pageArgs,
  paging,
  text,
  time,
} from "./shopify.ts";

/**
 * A customer of the shop. Left out on purpose: `multipass_identifier`,
 * which signs them in to the shop.
 */
const Customer = v.object({
  id,
  first_name: text,
  last_name: text,
  email: text,
  verified_email: flag,
  phone: text,
  state: text,
  note: text,
  tags: text,
  currency: text,
  orders_count: amount,
  total_spent: text,
  last_order_id: otherId,
  last_order_name: text,
  tax_exempt: flag,
  email_marketing_consent: v.object({ state: text }).nullable().optional(),
  sms_marketing_consent: v.object({ state: text }).nullable().optional(),
  default_address: Address.nullable().optional(),
  addresses: v.array(Address).nullable().optional(),
  created_at: text,
  updated_at: text,
});

export const customerTools = {
  "customers.list": tool({
    description: `Lists the shop's customers, with their contact details, addresses, number of orders and what they spent. ids is a comma-separated list. ${paging}`,
    readOnly: true,
    reach: "company",
    routes: ["GET /customers.json"],
    args: {
      ids: listFilter,
      created_at_min: time,
      created_at_max: time,
      updated_at_min: time,
      updated_at_max: time,
      ...pageArgs,
    },
    returns: page(Customer),
    handler: async (_ctx, args) =>
      await listed("/customers.json", "customers", v.array(Customer), args),
  }),
  "customers.get": tool({
    description:
      "Reads one customer of the shop by their id: contact details, addresses, number of orders and what they spent",
    readOnly: true,
    reach: "company",
    routes: ["GET /customers/{customer_id}.json"],
    args: { customer_id: askedId },
    returns: Customer,
    handler: async ({ api }, { customer_id }) => {
      const { customer } = await api.get("/customers/{customer_id}.json", {
        path: { customer_id },
        returns: v.object({ customer: Customer }),
      });
      return customer;
    },
  }),
  "customers.search.list": tool({
    description: `Searches the shop's customers, the latest to order first. query is words, or a field and its value, such as email:ada@example.com, last_name:Jansen, city:Utrecht or tag:vip. A field Shopify doesn't know gives every customer. ${paging}`,
    readOnly: true,
    reach: "company",
    routes: ["GET /customers/search.json"],
    args: { query: v.string().min(1).max(1024).optional(), ...pageArgs },
    returns: page(Customer),
    handler: async (_ctx, args) =>
      await listed(
        "/customers/search.json",
        "customers",
        v.array(Customer),
        args
      ),
  }),
};
