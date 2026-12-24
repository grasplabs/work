import type { LinkToSend } from "@grasp-os/shared/onboarding";

import { toCsv } from "../csv.ts";

// The links the company's admin sends themselves, from what core gives
// (`onboarding.links()`): which are out, which are new since they last
// took some, and the list they take. Pure.

/** Someone's whole link, on this page's address. */
export const fullLink = (path: string, origin: string): string =>
  `${origin}${path}`;

/**
 * The links as a CSV file to mail-merge: a header row in the page's
 * language, then one row per person. Safe to open in a spreadsheet.
 */
export const linksCsv = (
  links: readonly LinkToSend[],
  origin: string,
  header: readonly [string, string, string, string]
): string =>
  toCsv([
    header,
    ...links.flatMap((link) =>
      link.path === null
        ? []
        : [[link.name, link.email, link.team, fullLink(link.path, origin)]]
    ),
  ]);
