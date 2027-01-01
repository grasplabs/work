import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { ChevronDownIcon, Icon } from "@grasp-os/ui/lib/icons";
import { focusRing, focusRingText } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { look } from "./look-styles.ts";

// What a Soul's own page is made of: rows, each of which says in one line how
// it stands, and opens in its place for all there is to it. Hairlines alone,
// no boxes, and two inks.

const NARROW = "@container agents (width < 48rem)";

/** What a row is called, beside how it stands. */
const COLUMNS = {
  default: "minmax(0, 1fr) minmax(0, 2fr)",
  [NARROW]: "minmax(0, 1fr)",
};

const styles = stylex.create({
  row: {
    borderBlockStartWidth: { default: size.hairline, ":first-child": 0 },
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  // Its hover reaches a little past the words, which stay on the page's line.
  top: {
    [iconVars.size]: size.iconSm,
    display: "flex",
    alignItems: "center",
    gap: space["4"],
    width: `calc(100% + 2 * ${space["3"]})`,
    minHeight: "3.5rem",
    marginInline: `calc(-1 * ${space["3"]})`,
    paddingInline: space["3"],
    paddingBlock: space["3"],
    borderRadius: radius.xl,
    fontSize: "1rem",
    lineHeight: "1.5rem",
  },
  press: {
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.accent },
    },
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
  },
  title: { margin: 0 },
  // As far in as a chevron lets the rows around it be.
  only: {
    paddingInlineEnd: `calc(${space["3"]} + ${space["4"]} + ${size.iconSm})`,
    fontWeight: font.weightNormal,
  },
  columns: {
    display: "grid",
    gridTemplateColumns: COLUMNS,
    columnGap: space["6"],
    flexGrow: 1,
    minWidth: 0,
    alignItems: "center",
  },
  says: { display: "flex", alignItems: "center", minWidth: 0 },
  chevron: {
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
    transitionProperty: "transform",
    transitionDuration: { default: duration.ui, [media.reducedMotion]: "0s" },
  },
  turned: { transform: "rotate(0.5turn)" },
  // Under how it stands, as wide as reads well.
  body: {
    display: "grid",
    gridTemplateColumns: COLUMNS,
    columnGap: space["6"],
    paddingBlockStart: space["2"],
    paddingBlockEnd: space["8"],
    // As far in as the chevron above lets the columns be.
    paddingInlineEnd: {
      default: `calc(${space["4"]} + ${size.iconSm})`,
      [NARROW]: 0,
    },
  },
  inside: {
    gridColumnStart: { default: 2, [NARROW]: 1 },
    gap: space["4"],
    maxWidth: "40rem",
  },
  line: {
    display: "flex",
    columnGap: space["4"],
    alignItems: "flex-start",
    paddingBlock: space["3"],
    ":first-child": { paddingBlockStart: 0 },
    ":last-child": { paddingBlockEnd: 0 },
  },
  // One that leads somewhere answers the pointer as a whole: its name's link lies over it.
  leads: { position: "relative" },
  ground: {
    position: "absolute",
    insetBlock: space["1"],
    insetInline: `calc(-1 * ${space["3"]})`,
    borderRadius: radius.xl,
    backgroundColor: colors.accent,
    opacity: { default: 0, [stylex.when.ancestor(":hover")]: 1 },
    transitionProperty: "opacity",
    transitionDuration: duration.ui,
  },
  over: { position: "relative" },
  through: { position: "relative", pointerEvents: "none" },
  link: {
    position: "static",
    color: "inherit",
    textDecorationLine: "none",
    // Words over the ground, and its press over the whole line.
    "::after": { content: '""', position: "absolute", inset: 0 },
  },
  words: { flexGrow: 1, flexBasis: 0, gap: space["1"] },
  name: {
    zIndex: 1,
    margin: 0,
    fontSize: "1rem",
    lineHeight: "1.5rem",
    color: colors.foreground,
    overflowWrap: "anywhere",
  },
  about: {
    margin: 0,
    fontSize: "1rem",
    lineHeight: "1.5rem",
    textWrap: "pretty",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  mark: { flexShrink: 0, paddingBlockStart: space["1"] },
  end: { display: "flex", alignItems: "center", flexShrink: 0 },
});

const words = stylex.create({
  press: {
    alignSelf: "flex-start",
    textDecorationLine: {
      default: "none",
      ":hover": "underline",
    },
    textUnderlineOffset: "0.2em",
  },
});

/** Plain words that do something, among plain words. */
export const wordsButton = [look.press, words.press, focusRingText];

/** Rows that belong together. */
export const Rows = ({ children }: { children: ReactNode }) => (
  <div>{children}</div>
);

/** What a row is called, and in one line how it stands. */
const Top = ({ title, says }: { title: string; says: ReactNode }) => (
  <span {...stylex.props(styles.columns)}>
    <span {...stylex.props(look.medium)}>{title}</span>{" "}
    <span {...stylex.props(look.muted, styles.says)}>
      {typeof says === "string" ? (
        <span {...stylex.props(look.line)}>{says}</span>
      ) : (
        says
      )}
    </span>
  </span>
);

/** One that only says something. */
export const Said = ({ title, says }: { title: string; says: ReactNode }) => (
  <section {...stylex.props(styles.row)}>
    <h2 {...stylex.props(styles.title, styles.top, styles.only)}>
      <Top says={says} title={title} />
    </h2>
  </section>
);

export const Row = ({
  id,
  title,
  says,
  keeps = false,
  open,
  led,
  onOpen,
  children,
}: {
  /** Of its button, which focus is given to where another part of the page leads here. */
  id: string;
  title: string;
  /** How it stands, for as long as what it opens doesn't say so itself. */
  says?: ReactNode;
  /** What it opens doesn't say it: it stands there open too. */
  keeps?: boolean;
  open: boolean;
  /** The address leads here. */
  led: boolean;
  onOpen: (open: boolean) => void;
  children: ReactNode;
}) => {
  // Drawn from its first opening on, so what was begun in it stays as it closes.
  const [opened, setOpened] = useState(open);
  if (open && !opened) {
    setOpened(true);
  }
  const top = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (led) {
      top.current?.focus();
    }
  }, [led]);
  return (
    <Collapsible asChild onOpenChange={onOpen} open={open}>
      <section aria-labelledby={id} {...stylex.props(styles.row)}>
        <h2 {...stylex.props(styles.title)}>
          <CollapsibleTrigger asChild>
            <button
              id={id}
              ref={top}
              type="button"
              {...stylex.props(look.press, styles.top, styles.press, focusRing)}
            >
              <Top says={open && !keeps ? undefined : says} title={title} />
              <span
                aria-hidden="true"
                {...stylex.props(styles.chevron, open && styles.turned)}
              >
                <Icon icon={ChevronDownIcon} />
              </span>
            </button>
          </CollapsibleTrigger>
        </h2>
        <CollapsibleContent asChild>
          <div>
            <div {...stylex.props(styles.body)}>
              <div {...stylex.props(look.stack, styles.inside)}>
                {opened ? children : null}
              </div>
            </div>
          </div>
        </CollapsibleContent>
      </section>
    </Collapsible>
  );
};

/** One thing in a row: what it is called, what there is to say of it, and what can be done with it. */
export interface Line {
  id: string;
  name: string;
  /** Under its name, in the quiet ink. */
  about?: ReactNode;
  /** The connector it is about: a press anywhere on it but its end leads there. */
  leads?: string | undefined;
  /** Before its name. */
  mark?: ReactNode;
  /** At its end. */
  end?: ReactNode;
  /** Under its words. */
  foot?: ReactNode;
}

/** So many of them are there at once. */
const SHOWN = 4;

export const Lines = ({
  lines,
  whole = true,
}: {
  lines: readonly Line[];
  /** Whether `lines` is the whole list; when false, another control leads to the rest. */
  whole?: boolean;
}) => {
  const [all, setAll] = useState(false);
  const { length } = lines;
  // One more is no reason to hide any, unless more waits on another page.
  const cut = (!whole && length > SHOWN) || (!all && length > SHOWN + 1);
  return length === 0 ? null : (
    <>
      <ul
        // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
        role="list"
        {...stylex.props(look.list)}
      >
        {(cut ? lines.slice(0, SHOWN) : lines).map((line) => (
          <li
            key={line.id}
            {...stylex.props(
              styles.line,
              line.leads !== undefined && styles.leads,
              stylex.defaultMarker()
            )}
          >
            {line.leads === undefined ? null : (
              <span aria-hidden="true" {...stylex.props(styles.ground)} />
            )}
            {line.mark === undefined ? null : (
              <span {...stylex.props(styles.mark, styles.through)}>
                {line.mark}
              </span>
            )}
            <div {...stylex.props(look.stack, styles.words)}>
              <h3 {...stylex.props(look.medium, styles.name)}>
                {line.leads === undefined ? (
                  line.name
                ) : (
                  <Link
                    params={{ connector: line.leads }}
                    to="/connectors/$connector"
                    {...stylex.props(styles.link, focusRingText)}
                  >
                    {line.name}
                  </Link>
                )}
              </h3>
              {line.about === undefined ? null : (
                <div
                  {...stylex.props(
                    look.muted,
                    styles.about,
                    line.leads !== undefined && styles.through
                  )}
                >
                  {line.about}
                </div>
              )}
              {line.foot}
            </div>
            {line.end === undefined ? null : (
              <span {...stylex.props(styles.end, styles.over)}>{line.end}</span>
            )}
          </li>
        ))}
      </ul>
      {cut && whole ? (
        <button
          onClick={() => {
            setAll(true);
          }}
          type="button"
          {...stylex.props(wordsButton)}
        >
          <Trans>Show all {length}</Trans>
        </button>
      ) : null}
    </>
  );
};
