import { Bubble, BubbleContent } from "@grasp-os/ui/components/bubble";
import { Button } from "@grasp-os/ui/components/button";
import {
  CalendarIcon,
  Icon,
  LockIcon,
  PencilIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { durations } from "@grasp-os/ui/lib/tokens.values";
import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";

import { arrivalShown, isArriving } from "./arrivals.ts";

// What a new agent says the first time its page opens, straight from the
// New agent stage (arrivals.ts): it seems to type for a moment, says hello,
// then how it stands, then offers what a person may want next. Everything
// it offers is the page's own setting; nothing here is kept.

const rise = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(8px)" },
  to: { opacity: 1, transform: "translateY(0)" },
});

const beat = stylex.keyframes({
  "0%": { opacity: 0.3 },
  "40%": { opacity: 1 },
  "80%": { opacity: 0.3 },
  "100%": { opacity: 0.3 },
});

const styles = stylex.create({
  talk: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["2"],
    width: "100%",
    // Room for all it says from the start, so the page below never jumps.
    minHeight: { default: "9rem", "@media (max-width: 40rem)": "12.5rem" },
  },
  rise: {
    width: "100%",
    animationName: { default: rise, [media.reducedMotion]: "none" },
    animationDuration: duration.ui,
    animationTimingFunction: duration.ease,
    animationFillMode: "both",
  },
  typing: { display: "flex", alignItems: "center", gap: space["1"] },
  dot: {
    width: 6,
    height: 6,
    marginBlock: space["2"],
    borderRadius: radius.circle,
    backgroundColor: colors.mutedForeground,
    animationName: { default: beat, [media.reducedMotion]: "none" },
    animationDuration: duration.agentIndicatorCircle,
    animationIterationCount: "infinite",
  },
  second: { animationDelay: duration.agentIndicatorCircleStep },
  third: { animationDelay: `calc(2 * ${duration.agentIndicatorCircleStep})` },
  next: {
    display: "flex",
    flexWrap: "wrap",
    gap: space["2"],
    marginBlockStart: space["1"],
  },
});

/** How many of its lines are said, of three: hello, how it stands, what next. */
const allSaid = 3;

/** What the new agent knows of itself. */
export interface ArrivalFacts {
  agentId: string;
  name: string;
  /** Whether it was told how to work. */
  told: boolean;
  /** Whether it runs on a schedule. */
  scheduled: boolean;
  /** Whether nobody may ask it anything yet. */
  nobody: boolean;
  /** One of the person's own: no audience and no schedule. */
  own: boolean;
}

/** The greeting of an agent just made; nothing on any other visit to its page. */
export const AgentArrival = ({
  agentId,
  name,
  told,
  scheduled,
  nobody,
  own,
  onInstructions,
  onAccess,
  onSchedule,
}: ArrivalFacts & {
  onInstructions: () => void;
  onAccess: () => void;
  onSchedule: () => void;
}) => {
  const { t } = useLingui();
  const still = useReducedMotion();
  const [lines, setLines] = useState(() =>
    isArriving(agentId) ? 0 : undefined
  );
  const said = still && lines !== undefined ? allSaid : lines;
  useEffect(() => {
    arrivalShown(agentId);
  }, [agentId]);
  useEffect(() => {
    if (said === undefined || said === allSaid) {
      return nothing;
    }
    const timer = setTimeout(
      () => {
        setLines(said + 1);
      },
      said === 0 ? durations.work : durations.arrive
    );
    return () => {
      clearTimeout(timer);
    };
  }, [said]);

  if (said === undefined) {
    return null;
  }
  let stands = t`I know what to do, and I'm ready.`;
  if (!told) {
    stands = t`Tell me how you'd like me to work, and I'm ready.`;
  } else if (nobody) {
    stands = t`I know what to do. Choose who I work for, and I'm ready.`;
  } else if (scheduled) {
    stands = t`I know what to do, and I'll start on schedule.`;
  }
  return (
    <section
      aria-label={t`Hello from ${name}`}
      aria-live="polite"
      data-slot="agent-arrival"
      {...stylex.props(styles.talk)}
    >
      {said > 0 ? (
        <div {...stylex.props(styles.rise)}>
          <Bubble variant="muted">
            <BubbleContent>{t`Hi! I'm ${name}, your new agent.`}</BubbleContent>
          </Bubble>
        </div>
      ) : null}
      {said > 1 ? (
        <div {...stylex.props(styles.rise)}>
          <Bubble variant="muted">
            <BubbleContent>{stands}</BubbleContent>
          </Bubble>
        </div>
      ) : (
        <div
          aria-hidden="true"
          data-slot="agent-typing"
          {...stylex.props(styles.rise)}
        >
          <Bubble variant="muted">
            <BubbleContent>
              <span {...stylex.props(styles.typing)}>
                <span {...stylex.props(styles.dot)} />
                <span {...stylex.props(styles.dot, styles.second)} />
                <span {...stylex.props(styles.dot, styles.third)} />
              </span>
            </BubbleContent>
          </Bubble>
        </div>
      )}
      {said === allSaid ? (
        <div {...stylex.props(styles.next, styles.rise)}>
          <Button
            onClick={onInstructions}
            shape="pill"
            size="sm"
            variant="secondary"
          >
            <Icon icon={PencilIcon} />
            {told ? t`Adjust my instructions` : t`Write my instructions`}
          </Button>
          {own ? null : (
            <>
              <Button
                onClick={onAccess}
                shape="pill"
                size="sm"
                variant="secondary"
              >
                <Icon icon={LockIcon} />
                {t`Choose my access`}
              </Button>
              <Button
                onClick={onSchedule}
                shape="pill"
                size="sm"
                variant="secondary"
              >
                <Icon icon={CalendarIcon} />
                {scheduled ? t`Change my schedule` : t`Give me a schedule`}
              </Button>
            </>
          )}
        </div>
      ) : null}
    </section>
  );
};
