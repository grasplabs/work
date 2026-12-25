import { focusRingText, visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { useFold } from "../chat/use-fold.ts";
import { look } from "./look-styles.ts";
import { PlaybookWords } from "./playbook-words.tsx";

// What a Soul's own page is made of: a row of facts, then parts that are all
// alike, each its title at the start and a plain list beside it, or under it
// where there is no room. Hairlines alone, no boxes, and two inks.

const NARROW = "@container agents (width < 48rem)";
const PHONE = "@container agents (width < 40rem)";

const styles = stylex.create({
  // A hairline that begins with a short dark stroke.
  ruled: {
    position: "relative",
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
    "::before": {
      content: '""',
      position: "absolute",
      insetInlineStart: 0,
      insetBlockStart: `calc(-1 * ${size.hairline})`,
      width: 12,
      height: size.hairline,
      backgroundColor: colors.foreground,
    },
  },
  facts: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(auto-fit, minmax(120px, 1fr))",
      [PHONE]: "repeat(2, minmax(0, 1fr))",
    },
    columnGap: space["6"],
    rowGap: space["6"],
    margin: 0,
    paddingBlockStart: space["5"],
  },
  fact: { gap: "0.375rem" },
  value: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minHeight: "1.5rem",
    margin: 0,
    fontSize: "1rem",
    lineHeight: "1.5rem",
    overflowWrap: "anywhere",
  },
  part: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr) minmax(0, 2fr)",
      [NARROW]: "minmax(0, 1fr)",
    },
    columnGap: space["6"],
    rowGap: space["5"],
    paddingBlockStart: space["6"],
  },
  title: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: "1.375rem",
    lineHeight: "1.75rem",
    fontWeight: font.weightNormal,
    letterSpacing: "-0.01em",
    color: colors.foreground,
    textWrap: "balance",
  },
  body: { gap: space["4"] },
  line: {
    display: "flex",
    columnGap: space["4"],
    alignItems: "flex-start",
    paddingBlockStart: { default: space["4"], ":first-child": 0 },
    paddingBlockEnd: { default: space["4"], ":last-child": 0 },
    borderBlockStartWidth: { default: size.hairline, ":first-child": 0 },
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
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
  // Long words of somebody's own: their beginning, and all of them where they are opened.
  own: { whiteSpace: "normal" },
  short: {
    maxHeight: "9rem",
    overflow: "hidden",
    maskImage: "linear-gradient(black 60%, transparent)",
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

export const Facts = ({ children }: { children: ReactNode }) => (
  <dl {...stylex.props(styles.ruled, styles.facts)}>{children}</dl>
);

export const Fact = ({
  name,
  children,
}: {
  name: string;
  children: ReactNode;
}) => (
  <div {...stylex.props(look.stack, styles.fact)}>
    <dt {...stylex.props(look.small, look.muted)}>{name}</dt>
    <dd {...stylex.props(styles.value)}>{children}</dd>
  </div>
);

/** One thing in a part: what it is called, what there is to say of it, and what can be done with it. */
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

/** So many of a part are there at once. */
const SHOWN = 4;

export const Part = ({
  title,
  lines,
  whole = true,
  children,
}: {
  title: string;
  lines: readonly Line[];
  /** Whether `lines` is the whole list; when false, another control leads to the rest. */
  whole?: boolean;
  /** Under its list. */
  children?: ReactNode;
}) => {
  const id = useId();
  const [all, setAll] = useState(false);
  const { length } = lines;
  // One more is no reason to hide any, unless more waits on another page.
  const cut = (!whole && length > SHOWN) || (!all && length > SHOWN + 1);
  return (
    <section aria-labelledby={id} {...stylex.props(styles.ruled, styles.part)}>
      <h2 id={id} {...stylex.props(styles.title)}>
        {title}
      </h2>
      <div {...stylex.props(look.stack, styles.body)}>
        {length === 0 ? null : (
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
                        params={{ integration: line.leads }}
                        to="/connectors/$integration"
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
                  <span {...stylex.props(styles.end, styles.over)}>
                    {line.end}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {cut && whole ? (
          <button
            onClick={() => {
              setAll(true);
            }}
            type="button"
            {...stylex.props(wordsButton)}
          >
            <Trans>Show all {length}</Trans>
            <span {...stylex.props(visuallyHidden)}>: {title}</span>
          </button>
        ) : null}
        {children}
      </div>
    </section>
  );
};

/** Somebody's own words, which may run long: their beginning first. */
export const OwnWords = ({
  small = false,
  children,
}: {
  small?: boolean;
  children: string;
}) => {
  const { all, setAll, onScroll } = useFold();
  const long = children.length > 480 || children.split("\n").length > 6;
  return (
    <>
      <div
        onScroll={onScroll}
        {...stylex.props(styles.own, long && !all && styles.short)}
      >
        <PlaybookWords size={small ? "sm" : "message"}>
          {children}
        </PlaybookWords>
      </div>
      {long && !all ? (
        <button
          onClick={() => {
            setAll(true);
          }}
          type="button"
          {...stylex.props(wordsButton)}
        >
          <Trans>Read on</Trans>
        </button>
      ) : null}
    </>
  );
};
