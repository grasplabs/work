import type { ActionShows } from "@grasp-os/shared/held-actions";

import type { Brand } from "../../connections/brands.ts";

/** What a call makes, as its tool says (`ActionShows`). */
export type Makes = ActionShows["kind"];

/** A product one connection reaches: its own mark and name, and where a person finds what was made. */
interface Product {
  brand: Brand;
  name: string;
  opens: string;
}

/**
 * The products of the two suites whose one connection reaches several, by
 * what a call makes: an email through Google Workspace is sent by Gmail,
 * which is the mark and the name a person knows it by. Every other
 * connection is one product, with its own mark (connections/provider-mark.tsx).
 */
const products: Readonly<
  Record<string, Readonly<Partial<Record<Makes, Product>>>>
> = {
  google: {
    email: {
      brand: "gmail",
      name: "Gmail",
      opens: "https://mail.google.com/mail/#sent",
    },
    event: {
      brand: "google-calendar",
      name: "Google Calendar",
      opens: "https://calendar.google.com/calendar",
    },
  },
  microsoft: {
    email: {
      brand: "outlook",
      name: "Outlook",
      opens: "https://outlook.office.com/mail/sentitems",
    },
    event: {
      brand: "outlook",
      name: "Outlook",
      opens: "https://outlook.office.com/calendar",
    },
  },
};

/** The product of `provider` that a call making `makes` goes to, where its connection reaches several. */
export const productOf = (
  provider: string,
  makes: Makes | undefined
): Product | undefined =>
  makes !== undefined && Object.hasOwn(products, provider)
    ? products[provider]?.[makes]
    : undefined;
