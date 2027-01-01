import type { Slide } from "@grasp-os/shared/slides";
import { parseMarkdown } from "@grasp-os/ui/components/markdown";

/**
 * Whether a slide says a title and at most a line or two, so it stands as a
 * title slide, on the page and in the file alike: the `at`th of all, where
 * the first may say them as a list too. Told by what its words are, as
 * a table may be written without a mark at the start of its lines.
 */
export const isTitleSlide = (
  { title, body }: Pick<Slide, "body" | "title">,
  at: number
): boolean =>
  title !== "" &&
  body.length <= 160 &&
  parseMarkdown(body).children.every(
    ({ type }) => type === "paragraph" || (type === "list" && at === 0)
  );
