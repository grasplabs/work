import type { ChatSheet } from "@grasp-os/shared/chat-task";
import { isChatSheet } from "@grasp-os/shared/chat-task";
import type { calculateSheet } from "@grasp-os/shared/sheets";
import { slidesOf } from "@grasp-os/shared/slides";
import {
  colors,
  font,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { cellText } from "./sheet-text.ts";
import { isSlides } from "./work-files.ts";
import { PageView, SlideView } from "./work-view.tsx";
import type { Version } from "./written.ts";

/** What the cells of each tab come to. */
type Values = ReturnType<typeof calculateSheet>["values"];

// What an agent wrote, drawn small: the top of its first page, its first
// rows or its first slide, by the same hands that draw it whole. A picture
// of it only: nothing in it is read out, pressed or reached by a key.

const styles = stylex.create({
  frame: {
    position: "relative",
    flexShrink: 0,
    overflow: "hidden",
    boxSizing: "border-box",
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.sm,
    backgroundColor: colors.card,
    boxShadow: shadow.sm,
    pointerEvents: "none",
    userSelect: "none",
  },
  page: { width: "2.75rem", height: "3.5rem" },
  sheet: { width: "4rem", height: "2.75rem" },
  slide: { width: "4rem", height: "2.25rem" },
  // Drawn at the size it is read at, then made small from its corner.
  drawn: {
    position: "absolute",
    insetBlockStart: 0,
    left: 0,
    transformOrigin: "0 0",
  },
  drawnPage: {
    boxSizing: "border-box",
    width: "27.5rem",
    padding: space["10"],
    transform: "scale(0.1)",
  },
  drawnSheet: { transform: "scale(0.16)" },
  drawnSlide: { width: "26.6667rem", transform: "scale(0.15)" },
  table: {
    borderCollapse: "collapse",
    fontFamily: font.sans,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  cell: {
    paddingBlock: space["2"],
    paddingInline: space["3"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    textAlign: "start",
    fontWeight: font.weightNormal,
  },
  number: { textAlign: "end" },
  head: {
    backgroundColor: colors.successSubtle,
    fontWeight: font.weightSemibold,
  },
});

/** As much of a text as its first page can show, cut between two of its parts where it can be. */
const firstPage = (markdown: string): string => {
  const most = 1200;
  if (markdown.length <= most) {
    return markdown;
  }
  const start = markdown.slice(0, most);
  const part = start.lastIndexOf("\n\n");
  return part > 0 ? start.slice(0, part) : start;
};

const SheetTop = ({
  sheet: {
    tabs: [first],
  },
  values,
}: {
  sheet: ChatSheet;
  values: Values;
}) => {
  const { i18n } = useLingui();
  const columns = first?.columns.slice(0, 5) ?? [];
  return (
    <table {...stylex.props(styles.table)}>
      <thead>
        <tr>
          {columns.map(({ name, type = "text" }, at) => (
            <th
              key={at}
              {...stylex.props(
                styles.cell,
                styles.head,
                type !== "text" && styles.number
              )}
            >
              {name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {(values[0] ?? []).slice(0, 6).map((row, rowAt) => (
          <tr key={rowAt}>
            {columns.map((column, at) => (
              <td
                key={at}
                {...stylex.props(
                  styles.cell,
                  (column.type ?? "text") !== "text" && styles.number
                )}
              >
                {cellText(row[at] ?? null, column, i18n.locale)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
};

/** `values`: what the cells of a spreadsheet come to. */
export const WorkThumb = ({
  version: { document, found },
  values,
}: {
  version: Version;
  values: Values;
}) => {
  if (isChatSheet(document)) {
    return (
      <div
        aria-hidden="true"
        inert
        {...stylex.props(styles.frame, styles.sheet)}
      >
        <div {...stylex.props(styles.drawn, styles.drawnSheet)}>
          <SheetTop sheet={document} values={values} />
        </div>
      </div>
    );
  }
  const { title, markdown } = document;
  const slide = isSlides(document) ? slidesOf(markdown)[0] : undefined;
  return (
    <div
      aria-hidden="true"
      inert
      {...stylex.props(
        styles.frame,
        slide === undefined ? styles.page : styles.slide
      )}
    >
      <div
        {...stylex.props(
          styles.drawn,
          slide === undefined ? styles.drawnPage : styles.drawnSlide
        )}
      >
        {slide === undefined ? (
          <PageView
            found={found}
            markdown={firstPage(markdown)}
            title={title}
          />
        ) : (
          <SlideView at={0} found={found} slide={slide} />
        )}
      </div>
    </div>
  );
};
