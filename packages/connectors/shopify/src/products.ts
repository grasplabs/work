import { page, tool, v } from "@grasp-os/sdk/connector";

import {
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

/** One version of a product that is sold: a size, a colour. */
const Variant = v.object({
  id,
  product_id: otherId,
  title: text,
  sku: text,
  barcode: text,
  price: text,
  compare_at_price: text,
  option1: text,
  option2: text,
  option3: text,
  position: amount,
  inventory_item_id: otherId,
  inventory_management: text,
  inventory_policy: text,
  inventory_quantity: amount,
  requires_shipping: flag,
  taxable: flag,
  weight: amount,
  weight_unit: text,
  created_at: text,
  updated_at: text,
});

const product = {
  id,
  title: text,
  handle: text,
  status: text,
  vendor: text,
  product_type: text,
  tags: text,
  created_at: text,
  updated_at: text,
  published_at: text,
  options: v
    .array(
      v.object({
        name: text,
        values: v.array(v.string()).nullable().optional(),
      })
    )
    .nullable()
    .optional(),
  variants: v.array(Variant).nullable().optional(),
};

/** A product as the list gives it: without its description, a page of HTML. */
const ListedProduct = v.object(product);
const Product = v.object({ ...product, body_html: text });

export const productTools = {
  "products.list": tool({
    description: `Lists the shop's products, with their variants, prices and stock, without their descriptions. ids and handle are comma-separated lists. ${paging}`,
    readOnly: true,
    reach: "company",
    routes: ["GET /products.json"],
    args: {
      ids: listFilter,
      handle: listFilter,
      product_type: nameFilter,
      collection_id: askedId.optional(),
      created_at_min: time,
      created_at_max: time,
      published_at_min: time,
      published_at_max: time,
      ...pageArgs,
    },
    returns: page(ListedProduct),
    handler: async (_ctx, args) =>
      await listed("/products.json", "products", v.array(ListedProduct), args),
  }),
  "products.get": tool({
    description:
      "Reads one product by its id, with its description (HTML), variants, prices and stock",
    readOnly: true,
    reach: "company",
    routes: ["GET /products/{product_id}.json"],
    args: { product_id: askedId },
    returns: Product,
    handler: async ({ api }, { product_id }) => {
      const answer = await api.get("/products/{product_id}.json", {
        path: { product_id },
        returns: v.object({ product: Product }),
      });
      return answer.product;
    },
  }),
  "products.variants.list": tool({
    description: `Lists the variants of one product, with their prices and stock. ${paging}`,
    readOnly: true,
    reach: "company",
    routes: ["GET /products/{product_id}/variants.json"],
    args: { product_id: askedId, ...pageArgs },
    returns: page(Variant),
    handler: async (_ctx, { product_id, ...args }) =>
      await listed(
        `/products/${product_id}/variants.json`,
        "variants",
        v.array(Variant),
        args
      ),
  }),
  "variants.get": tool({
    description: "Reads one variant of a product by the variant's own id",
    readOnly: true,
    reach: "company",
    routes: ["GET /variants/{variant_id}.json"],
    args: { variant_id: askedId },
    returns: Variant,
    handler: async ({ api }, { variant_id }) => {
      const { variant } = await api.get("/variants/{variant_id}.json", {
        path: { variant_id },
        returns: v.object({ variant: Variant }),
      });
      return variant;
    },
  }),
};
