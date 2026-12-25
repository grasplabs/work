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
