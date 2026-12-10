import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import { CheckIcon, Icon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { formatList } from "../format.ts";
import { SkillTile } from "./skill-card/skill-tile.tsx";

// A skill in the skills library (skills-page.tsx) as one calm row, for a library of hundreds: its
// mark (skill-tile.tsx), its title and when Grasp uses it on one line, and at its end a quiet tick
// for a skill in use or a word for one that waits. The whole row is one press that opens the skill
// to read; it has no edge, only a soft fill under the pointer. Rows stand two to a line where the
// library has room. A long list shows its first rows, then one line that names what follows and
// shows the rest.

/** How many rows a long list shows before its line that shows the rest. */
export const rowsShown = 6;

const ring = `${size.ringWidth} solid ${colors.ring}`;

const styles = stylex.create({
  room: { containerType: "inline-size", width: "100%", minWidth: 0 },
  grid: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      "@container (width >= 40rem)": "repeat(2, minmax(0, 1fr))",
    },
    columnGap: space["6"],
    rowGap: space["1"],
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    width: "100%",
    minWidth: 0,
    margin: 0,
    paddingBlock: space["2"],
    paddingInline: space["2"],
    borderWidth: 0,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: {
      default: "transparent",
      ":hover": { default: "transparent", [media.hover]: colors.sidebarHover },
    },
    color: colors.foreground,
    fontFamily: font.sans,
    textAlign: "start",
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": ring },
    outlineOffset: size.ringOffset,
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  words: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minWidth: 0,
  },
  title: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
  },
  description: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  end: {
    display: "inline-flex",
    flexShrink: 0,
    alignItems: "center",
    paddingInlineStart: space["2"],
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    whiteSpace: "nowrap",
  },
  // The line that shows the rest: plain muted words at the rows' inset, darker under the pointer.
  more: {
    justifySelf: "start",
    marginBlockStart: space["3"],
    marginInline: 0,
    paddingBlock: space["1"],
    paddingInline: space["2"],
    borderWidth: 0,
    borderRadius: radius.md,
    backgroundColor: "transparent",
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: {
      default: colors.mutedForeground,
      ":hover": {
        default: colors.mutedForeground,
        [media.hover]: colors.foreground,
      },
    },
    textAlign: "start",
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": ring },
    outlineOffset: size.ringOffset,
    transitionProperty: "color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  list: { display: "flex", flexDirection: "column" },
});

/** What stands at a row's end: a tick for a skill in use, or a word for one that waits. */
export type SkillRowEnd = { kind: "active" } | { kind: "note"; text: string };

/** One skill in the library as a row: its mark, its title and when Grasp uses it, and its state. */
export const SkillRow = ({
  name,
  title,
  description,
  connections,
  end,
  onOpen,
}: {
  /** The skill's name, which its mark is read from too. */
  name: string;
  /** Its name as people read it. */
  title: string;
  /** When Grasp uses it, cut to one line. */
  description: string | null | undefined;
  /** The connections it requires, once its text is read. */
  connections?: readonly string[] | undefined;
  end: SkillRowEnd;
  /** Opens the skill to read. */
  onOpen: () => void;
}) => {
  // A title cut short is whole in its tooltip; one that fits has none.
  const [cut, setCut] = useState(false);
  const measure = (row: HTMLElement) => {
    const words = row.querySelector<HTMLElement>("[data-row-title]");
    setCut(words !== null && words.scrollWidth > words.clientWidth);
  };
  return (
    <Tooltip disabled={!cut}>
      <TooltipTrigger asChild>
        <button
          data-skill-row=""
          onClick={onOpen}
          onFocus={(event) => {
            measure(event.currentTarget);
          }}
          onPointerEnter={(event) => {
            measure(event.currentTarget);
          }}
          type="button"
          {...stylex.props(styles.row)}
        >
          <SkillTile
            connections={connections}
            description={description}
            name={name}
          />
          <span {...stylex.props(styles.words)}>
            <span data-row-title="" {...stylex.props(styles.title)}>
              {title}
            </span>
            {description === null ||
            description === undefined ||
            description === "" ? null : (
              <span {...stylex.props(styles.description)}>{description}</span>
            )}
          </span>
          <span {...stylex.props(styles.end)}>
            {end.kind === "active" ? <Icon icon={CheckIcon} /> : end.text}
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent>{title}</TooltipContent>
    </Tooltip>
  );
};

/**
 * The rows of a list of skills, two to a line where there is room. A list longer than `rowsShown`
 * shows that many, then a line naming the next two and how many more, which shows them all;
 * `whole` shows every row at once (a search, which finds what it finds).
 */
export const SkillRows = ({
  rows,
  whole,
  empty,
}: {
  /** Each row, with its title for the line that names what follows. */
  rows: readonly { key: string; title: string; row: ReactNode }[];
  whole: boolean;
  empty?: ReactElement | null;
}) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  if (rows.length === 0) {
    return empty ?? null;
  }
  const all = whole || open || rows.length <= rowsShown;
  const shown = all ? rows : rows.slice(0, rowsShown);
  const hidden = all ? [] : rows.slice(rowsShown);
  const named = hidden.slice(0, 2).map(({ title }) => title);
  const rest = hidden.length - named.length;
  const list = formatList(
    rest === 0
      ? named
      : [...named, plural(rest, { one: "# more", other: "# more" })]
  );
  return (
    <div {...stylex.props(styles.list)}>
      <div {...stylex.props(styles.room)}>
        <div {...stylex.props(styles.grid)}>
          {shown.map(({ key, row }) => (
            <div key={key}>{row}</div>
          ))}
        </div>
      </div>
      {hidden.length === 0 ? null : (
        <button
          onClick={() => {
            setOpen(true);
          }}
          type="button"
          {...stylex.props(styles.more)}
        >
          {t({ message: `See ${list}`, context: "skills not shown yet" })}
        </button>
      )}
    </div>
  );
};
