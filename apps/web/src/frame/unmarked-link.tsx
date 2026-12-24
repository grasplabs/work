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
