import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  duration,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { arrival } from "../home/collapsible-section.tsx";
import { look } from "./look-styles.ts";
import { Presence } from "./parts.tsx";
import type { Doing } from "./parts.tsx";
import type { Teammate } from "./teammates.ts";

// The head of a tray a teammate stands in: its Orb, alive and looking at the
// pointer, and what it says for itself. Pressed, it nods and says the next
// true thing it has to say.

const styles = stylex.create({
  head: {
    display: "flex",
    alignItems: "center",
    flexWrap: { default: "nowrap", [media.maxSm]: "wrap" },
    columnGap: space["5"],
    rowGap: space["2"],
    minWidth: 0,
    paddingBlockStart: space["3"],
    paddingBlockEnd: space["4"],
  },
  // The ball stands on the tray's edge: its canvas has air around it.
  orb: {
    display: "inline-flex",
    flexShrink: 0,
    margin: `calc(-1 * ${space["4"]})`,
    marginInlineEnd: `calc(-1 * ${space["2"]})`,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.circle,
    backgroundColor: "transparent",
    outlineOffset: `calc(-1 * ${space["3"]})`,
  },
  press: {
    cursor: "pointer",
    transform: {
      default: "none",
      ":active": { default: "scale(0.96)", [media.reducedMotion]: "none" },
    },
    transitionProperty: "transform",
    transitionDuration: motionVars.press,
    transitionTimingFunction: duration.ease,
  },
  words: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    flexGrow: 1,
    flexBasis: { default: 0, [media.maxSm]: "12rem" },
    minWidth: 0,
  },
  // Two lines at most widths: the head keeps its height as the words change.
  says: {
    display: "block",
    minHeight: `calc(2 * ${size.iconDefault} + ${space["3"]})`,
  },
  line: { display: "block" },
  end: { flexShrink: 0, alignSelf: "flex-start" },
});

export const PresenceHead = ({
  name,
  palette,
  doing,
  state,
  lines,
  end,
}: {
  name: string;
  palette: Teammate["palette"];
  doing: Doing;
  /** What it is doing, in a few words. */
  state: string;
  /** What it has to say, each true now; a press goes on to the next. */
  lines: readonly string[];
  /** What stands at the head's end. */
  end?: ReactNode;
}) => {
  const [pressed, setPressed] = useState(0);
  const line = lines[pressed % Math.max(1, lines.length)] ?? "";
  const orb = (
    <Presence
      doing={doing}
      follow
      nodOn={`${doing}-${pressed}`}
      palette={palette}
      size="lg"
    />
  );
  return (
    <header {...stylex.props(styles.head, look.onTray)}>
      {lines.length > 1 ? (
        <button
          aria-label={`Ask ${name} how it is going`}
          onClick={() => {
            setPressed(pressed + 1);
          }}
          type="button"
          {...stylex.props(styles.orb, styles.press, focusRing)}
        >
          {orb}
        </button>
      ) : (
        <span {...stylex.props(styles.orb)}>{orb}</span>
      )}
      <div {...stylex.props(styles.words)}>
        <Heading level={2} size="xs">
          {name}
        </Heading>
        <Text color="muted" size="sm">
          {state}
        </Text>
        <output {...stylex.props(styles.says)}>
          <span key={line} {...stylex.props(styles.line, arrival.fade)}>
            <Text as="span" color="default" size="lg" variant="display">
              {line}
            </Text>
          </span>
        </output>
      </div>
      {end === undefined ? null : (
        <div {...stylex.props(styles.end)}>{end}</div>
      )}
    </header>
  );
};
