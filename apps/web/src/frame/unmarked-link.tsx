import { createLink } from "@tanstack/react-router";
import type { ComponentPropsWithRef } from "react";

// A router link that never says it is the page open (`aria-current`), for
// a link inside something that says so itself (a tree's item, which the
// tree marks) or that is a way somewhere rather than a page (Grasp's
// mark): a screen reader hears one current page, never two. The router's
// own way to draw its link as another element (`createLink`).

/** An anchor with every prop the router gives it but `aria-current`. */
const Anchor = ({
  "aria-current": _page,
  children,
  ...props
}: ComponentPropsWithRef<"a">) => <a {...props}>{children}</a>;

/** A router link that never marks itself as the page open. */
export const UnmarkedLink = createLink(Anchor);

/** An anchor that says it is the page open where the sidebar row it is drawn as does. */
const RowAnchor = ({
  "aria-current": _page,
  "data-active": active,
  children,
  ...props
}: ComponentPropsWithRef<"a"> & { "data-active"?: string }) => (
  <a
    {...props}
    aria-current={active === "true" ? "page" : undefined}
    data-active={active}
  >
    {children}
  </a>
);

/**
 * A sidebar row's link, marked as the page open by its row alone
 * (`current`), where a more exact row may stand for the same page.
 */
export const RowLink = createLink(RowAnchor);
