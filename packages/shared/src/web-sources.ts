import { z } from "zod";

/**
 * The address of a web source's icon, as core signed it (`signWebIcon`): 1456
 * characters at most, for one of 512 (`webIconUrlMaxLength`) JSON escapes whole.
 */
export const webIconTokenSchema = z
  .string()
  .max(1456)
  .regex(/^[\w-]+\.[\w-]+$/u);

/** Where core serves the icon of a web source's site. */
export const webIconPath = "/api/web/icon";

/** The address of an icon, as core signed it (`WebSource.icon`): in the query, which no log keeps. */
export const webIconUrl = (icon: string): string => `${webIconPath}?of=${icon}`;

/** Most characters of a web source's hover excerpt (`WebSource.excerpt`). */
export const webSourceExcerptMaxLength = 320;

/** Canonical ISO calendar date or UTC timestamp for a web source publication date. */
const webSourcePublishedAt =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/u;

/** One public web page returned by a `webSearch` or `openPage` tool call, for sources and hover cards. */
export const webSourceSchema = z.object({
  title: z.string(),
  url: z.string(),
  host: z.string(),
  excerpt: z.string().max(webSourceExcerptMaxLength).optional(),
  publishedAt: z.string().regex(webSourcePublishedAt).optional(),
  id: z
    .string()
    .regex(/^w[1-9]\d*$/u)
    .optional(),
  /** Its site's icon, as core signed it, for `webIconUrl`. */
  icon: webIconTokenSchema.optional(),
});

export type WebSource = z.infer<typeof webSourceSchema>;
