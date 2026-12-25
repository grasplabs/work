import { Markdown } from "@grasp-os/ui/components/markdown";

// How a Soul works, in its owner's words or those Stephen wrote down for them:
// headings, steps and lists drawn as such, and each line as its own.

export const PlaybookWords = ({
  size,
  children,
}: {
  size: "message" | "sm";
  children: string;
}) => (
  <Markdown headingLevel={4} live="off" size={size} softBreaks>
    {children}
  </Markdown>
);

/** What it says of itself first; undefined where that is a heading, a list or a step, leads into one, or has marks in it. */
export const openingOf = (playbook: string): string | undefined => {
  const first = playbook.trimStart().split("\n", 1)[0]?.trim() ?? "";
  return first === "" ||
    first.length > 200 ||
    /^(?:[#>+-]|\d+[.)])|[*_`[]|:$/u.test(first)
    ? undefined
    : first;
};
