import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  EyeIcon,
  FileIcon,
  Icon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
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
import * as stylex from "@stylexjs/stylex";

import { CollapsibleSection } from "../home/collapsible-section.tsx";
import { useToday } from "../use-minute.ts";
import type { Fact, Standing } from "./fixtures.ts";
import { layout, prose, surface } from "./look-styles.ts";
import { MarkOf, OnlyYou } from "./parts.tsx";
import { daySays, standingSays } from "./reading.ts";

// What Grasp knows, one fact a row: where it came from, what it says, how
// sure it is, who may read it and since when. A press opens the words it was learned from.
// There is nothing to correct here: questions and corrections are Home's.

const styles = stylex.create({
  press: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["3"],
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    margin: 0,
    borderWidth: 0,
    paddingBlock: space["3"],
    textAlign: "start",
    font: "inherit",
    color: "inherit",
    cursor: "pointer",
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: {
      default: "transparent",
      ":hover": {
        default: null,
        [media.hover]: `color-mix(in oklab, ${colors.foreground} 3%, transparent)`,
      },
    },
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  words: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 0,
  },
  text: { textWrap: "pretty" },
  standing: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["3"],
    rowGap: space["1"],
  },
  how: {
    [iconVars.size]: "14px",
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    color: colors.mutedForeground,
  },
  sure: { display: "inline-flex", color: colors.mintDeep },
  other: { display: "inline-flex" },
  // Day and chevron, on the fact's first line.
  end: {
    [iconVars.size]: size.iconSm,
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    gap: space["2"],
    minHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  day: {
    minWidth: { default: "4.25rem", [media.maxSm]: 0 },
    textAlign: "end",
    fontVariantNumeric: "tabular-nums",
  },
  chevron: {
    display: "inline-flex",
    transitionProperty: "transform",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.easeInOut,
  },
  turned: { transform: "rotate(180deg)" },
  // In line with the fact's words: past its mark and the gap after it.
  open: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    paddingBlockStart: space["2"],
    paddingBlockEnd: space["4"],
    marginInlineStart: {
      default: `calc(${size.avatarXs} + ${space["3"]})`,
      [media.maxSm]: 0,
    },
  },
  quote: {
    margin: 0,
    paddingInlineStart: space["3"],
    borderInlineStartWidth: "2px",
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
});

const standingIcons: Record<Standing["is"], IconData> = {
  confirmed: CheckIcon,
  source: FileIcon,
  observed: EyeIcon,
};

/** How sure a fact is, as a small mark and a few quiet words. */
const StandingMark = ({
  standing,
  onlyYou,
}: {
  standing: Standing;
  onlyYou: boolean;
}) => (
  <span {...stylex.props(styles.standing)}>
    <span {...stylex.props(styles.how)}>
      <span
        {...stylex.props(
          standing.is === "confirmed" ? styles.sure : styles.other
        )}
      >
        <Icon icon={standingIcons[standing.is]} />
      </span>
      <Text as="span" color="muted" size="xs">
        {standingSays(standing)}
      </Text>
    </span>
    {onlyYou ? <OnlyYou /> : null}
  </span>
);

export const FactRow = ({
  fact,
  open,
  onToggle,
  onAsk,
  onSource,
}: {
  fact: Fact;
  open: boolean;
  onToggle: () => void;
  onAsk: (question: string) => void;
  onSource: (source: string) => void;
}) => {
  const today = useToday();
  return (
    <li {...stylex.props(surface.ruled)}>
      <button
        aria-expanded={open}
        onClick={onToggle}
        type="button"
        {...stylex.props(styles.press, layout.edge, focusRing)}
      >
        <MarkOf size="xs" source={fact.source} />
        <span {...stylex.props(styles.words)}>
          <Text as="span" color="default" size="sm">
            <span {...stylex.props(styles.text)}>{fact.text}</span>
          </Text>
          <StandingMark
            onlyYou={fact.onlyYou === true}
            standing={fact.standing}
          />
        </span>
        <span {...stylex.props(styles.end)}>
          <span {...stylex.props(styles.day)}>
            <Text as="span" color="muted" size="xs">
              {daySays(fact.daysAgo, today)}
            </Text>
          </span>
          <span {...stylex.props(styles.chevron, open && styles.turned)}>
            <Icon icon={ChevronDownIcon} />
          </span>
        </span>
      </button>
      <CollapsibleSection open={open}>
        <div {...stylex.props(layout.edge)}>
          <div {...stylex.props(styles.open)}>
            <blockquote {...stylex.props(styles.quote)}>
              <p {...stylex.props(prose.text)}>{`“${fact.quote}”`}</p>
              <Text as="span" color="muted" size="xs">
                {fact.said}
              </Text>
            </blockquote>
            <div {...stylex.props(styles.actions)}>
              <Button
                onClick={() => {
                  onSource(fact.source);
                }}
                size="xs"
                variant="outline"
              >
                Open source
                <Icon icon={ArrowUpRightIcon} />
              </Button>
              <Button
                onClick={() => {
                  onAsk(`Tell me more about this: ${fact.text}`);
                }}
                size="xs"
                variant="ghost"
              >
                Ask about this
              </Button>
            </div>
          </div>
        </div>
      </CollapsibleSection>
    </li>
  );
};
