import { z } from "zod";

import { linkLimits } from "./app-link-limits.ts";
import { defineErrorFamily } from "./errors.ts";

// An App's external links (spec 10.7.7, 32.3), as core, the page around a
// page's frame and the SDK say them to each other: the refusals, and the
// messages of the frame's link port read as what they are. The rules for
// which URL may open are in app-link-limits.ts, with nothing imported.

/** Why a link wasn't opened. */
export const linkErrors = defineErrorFamily({
  "link.invalid": "This link can't be opened.",
  "link.not_allowed": "This App isn't allowed to open links to this site.",
  "link.declined": "The link wasn't opened.",
  "link.asking_paused":
    "Another link is waiting for your answer, or you just turned one down. Try again in a moment.",
  "link.unavailable": "Links can't be opened here.",
  "link.confirmation_required": "Confirm the link to open it.",
});

/** An alias of a links resource, as an App declares it. */
export const linkResourceSchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/u);

/** A URL, as a frame or the page sends it: bounded, decided elsewhere. */
const linkUrlSchema = z.string().min(1).max(linkLimits.urlLength);

/**
 * A link a frame asks the page to open (`PageBridge.openLink`): a links
 * resource of its App and a URL, read by the page before anything else.
 */
export const frameLinkSchema = z.strictObject({
  resource: linkResourceSchema,
  url: linkUrlSchema,
});

/** How the person asked for a link the page opens (`PagesApi.openLink`). */
export const linkIntentSchema = z.enum(["activation", "confirmation"]);

/** What core decided of a link: the URL to open, its origin, the dialog. */
export interface LinkDecision {
  /** The URL as core parsed it: the one to open. */
  readonly url: string;
  /** Its origin, in ASCII: what the confirmation names. */
  readonly origin: string;
  /** Whether the person must confirm it, whatever they clicked. */
  readonly confirm: boolean;
}
