import { page, tool, v } from "@grasp-os/sdk/connector";

import {
  Address,
  amount,
  askedId,
  flag,
  id,
  listFilter,
  listed,
  nameFilter,
  otherId,
  pageArgs,
  paging,
  text,
  time,
} from "./shopify.ts";

/**
 * An order. Left out on purpose: what opens it without signing in (its
 * `token`, `cart_token`, `checkout_token` and `order_status_url`), and what
 * the buyer's browser told (`browser_ip`, `client_details`,
 * `landing_site`).
 */
const Order = v.object({
  id,
  name: text,
  order_number: amount,
  created_at: text,
  processed_at: text,
  updated_at: text,
  closed_at: text,
  cancelled_at: text,
  cancel_reason: text,
  financial_status: text,
  fulfillment_status: text,
  test: flag,
  currency: text,
  presentment_currency: text,
  taxes_included: flag,
  total_line_items_price: text,
  total_discounts: text,
  subtotal_price: text,
  total_tax: text,
  total_price: text,
  total_outstanding: text,
  current_total_discounts: text,
  current_subtotal_price: text,
  current_total_tax: text,
  current_total_price: text,
  payment_gateway_names: v.array(v.string()).nullable().optional(),
  discount_codes: v
    .array(v.object({ code: text, amount: text, type: text }))
    .nullable()
    .optional(),
  source_name: text,
  po_number: text,
  note: text,
  tags: text,
  email: text,
  phone: text,
  customer: v
    .object({
      id,
      first_name: text,
      last_name: text,
      email: text,
      phone: text,
    })
    .nullable()
    .optional(),
  billing_address: Address.nullable().optional(),
  shipping_address: Address.nullable().optional(),
  line_items: v
    .array(
      v.object({
        id,
        product_id: otherId,
        variant_id: otherId,
        title: text,
        variant_title: text,
        sku: text,
        vendor: text,
        price: text,
        total_discount: text,
        quantity: amount,
        current_quantity: amount,
        fulfillable_quantity: amount,
        fulfillment_status: text,
      })
    )
    .nullable()
    .optional(),
  shipping_lines: v
    .array(v.object({ title: text, code: text, price: text }))
    .nullable()
    .optional(),
  fulfillments: v
    .array(
      v.object({
        id,
        created_at: text,
        status: text,
        shipment_status: text,
        tracking_company: text,
        tracking_number: text,
        tracking_url: text,
      })
    )
    .nullable()
    .optional(),
  refunds: v
    .array(v.object({ id, created_at: text, processed_at: text, note: text }))
    .nullable()
    .optional(),
});

/** Shopify leaves older orders out without a word, so the tools say it. */
const recentOnly =
  "Only orders of the last 60 days are there, unless the shop's app also has the read_all_orders scope: no sign of an older order doesn't mean there was none.";

export const orderTools = {
  "orders.list": tool({
    description: `Lists the shop's orders: their amounts, states, items, customer and addresses. Only open ones, unless status says otherwise (any for all). ${recentOnly} ids is a comma-separated list. ${paging}`,
    readOnly: true,
    reach: "company",
    routes: ["GET /orders.json"],
    args: {
      status: v.enum(["open", "closed", "cancelled", "any"]).optional(),
      financial_status: v
        .enum([
          "authorized",
          "pending",
          "paid",
          "partially_paid",
          "refunded",
          "voided",
          "partially_refunded",
          "any",
          "unpaid",
        ])
        .optional(),
      fulfillment_status: v
        .enum(["shipped", "partial", "unshipped", "any", "unfulfilled"])
        .optional(),
      created_at_min: time,
      created_at_max: time,
      processed_at_min: time,
      processed_at_max: time,
      updated_at_min: time,
      updated_at_max: time,
      name: nameFilter,
      ids: listFilter,
      ...pageArgs,
    },
    returns: page(Order),
    handler: async (_ctx, args) =>
      await listed("/orders.json", "orders", v.array(Order), args),
  }),
  "orders.get": tool({
    description: `Reads one order by its id (not its number, such as #1001: find that with orders.list and name). ${recentOnly}`,
    readOnly: true,
    reach: "company",
    routes: ["GET /orders/{order_id}.json"],
    args: { order_id: askedId },
    returns: Order,
    handler: async ({ api }, { order_id }) => {
      const { order } = await api.get("/orders/{order_id}.json", {
        path: { order_id },
        returns: v.object({ order: Order }),
      });
      return order;
    },
  }),
};
