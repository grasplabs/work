import type { ChatWriting } from "@grasp-os/shared/chat";
import {
  CodeBlock,
  CodeBlockContent,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@grasp-os/ui/components/code-block";
import {
  Markdown,
  MarkdownCodeBlockProvider,
} from "@grasp-os/ui/components/markdown";
import type { MarkdownCodeBlockRenderer } from "@grasp-os/ui/components/markdown";
import { Table } from "@grasp-os/ui/components/table";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useDeferredValue } from "react";
import type { ComponentProps } from "react";

import { prose } from "../../home/tray-styles.ts";
import { partsOf } from "../documents/coming.ts";
import { openingOf } from "../documents/work-files.ts";
import { citedAnswer } from "../thread/web-citations.ts";
import type { FoundPages } from "../thread/web-citations.ts";

const styles = stylex.create({
  // Its newest lines, the ones before them going out at its top: that fades
  // over the room there is above the first line until then.
  window: {
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    justifyContent: "flex-end",
    gap: space["4"],
    maxHeight: "15rem",
    overflow: "hidden",
    padding: space["4"],
    maskImage: `linear-gradient(transparent, black ${space["4"]})`,
  },
  // Never more than a few rows, so all of it, the tab's name on top.
  sheet: { maxHeight: "none", maskImage: "none" },
  part: { flexShrink: 0 },
  // Each line as full as it goes, so none changes as more words come.
  paragraph: { margin: 0, textWrap: "wrap" },
});

const Paragraph = ({ children, dir }: ComponentProps<"p">) => (
  <p dir={dir} {...stylex.props(styles.paragraph)}>
    {children}
  </p>
);

/** A table without Markdown's Copy and Download, which would do nothing here. */
const ComingTable = ({
  "aria-label": label,
  children,
}: ComponentProps<"table">) => (
  <Table aria-label={label} variant="card">
    {children}
  </Table>
);

const components = { p: Paragraph, table: ComingTable };

/** Code without Markdown's Copy, Download and Show more, which would do nothing here. */
const comingCode: MarkdownCodeBlockRenderer = ({ lang, code, closed }) => (
  <CodeBlock language={lang === "" ? "text" : lang} streaming={!closed}>
    <CodeBlockHeader>
      <CodeBlockTitle />
    </CodeBlockHeader>
    <CodeBlockContent lineNumbers maxLines={Number.POSITIVE_INFINITY}>
      {code}
    </CodeBlockContent>
  </CodeBlock>
);

/** The first part without the document's title, which its line says once it came: nothing until that is whole. */
const withoutTitle = (title: string | undefined, part: string): string => {
  if (part.startsWith("#") && !part.includes("\n")) {
    return "";
  }
  return title === undefined ? part : openingOf(title, part).body;
};

/**
 * The newest words of a document being written, for the eye alone: nothing in
 * it can be pressed or is read out, and a citation is its words, as its number
 * is only known once the document is whole. Made whole as one cut off is, not
 * `streaming`: a fade for each word costs a slow computer more than all else here.
 */
export const DocumentComing = ({
  document: { kind, title, markdown },
  found,
}: {
  document: ChatWriting;
  found: FoundPages;
}) => {
  // Apart from the chat around it, and after what the person types meanwhile.
  const words = useDeferredValue(markdown);
  if (kind === "soul") {
    // Plain text, as its card shows it.
    return (
      <div data-slot="document-coming" inert {...stylex.props(styles.window)}>
        <p dir="auto" {...stylex.props(prose.text, styles.part)}>
          {words}
        </p>
      </div>
    );
  }
  const parts = partsOf(words);
  // The one before the last fills the room while that has only begun.
  const from = Math.max(0, parts.length - 2);
  return (
    <div
      data-slot="document-coming"
      inert
      {...stylex.props(styles.window, kind === "sheet" && styles.sheet)}
    >
      <MarkdownCodeBlockProvider renderCodeBlock={comingCode}>
        {parts.slice(from).map((part, at) => {
          const place = from + at;
          // A spreadsheet's rows are whole, and cite nothing.
          const writing = kind !== "sheet" && place === parts.length - 1;
          return (
            <Markdown
              components={components}
              headingLevel={3}
              key={place}
              live="off"
              size="sm"
              style={styles.part}
              truncated={writing}
            >
              {kind === "sheet"
                ? part
                : citedAnswer(
                    place === 0 && kind !== "change"
                      ? withoutTitle(title, part)
                      : part,
                    found,
                    writing
                  ).words}
            </Markdown>
          );
        })}
      </MarkdownCodeBlockProvider>
    </div>
  );
};
