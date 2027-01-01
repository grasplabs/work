import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import {
  ArrowLeftIcon,
  Icon,
  LogOutIcon,
  VolumeIcon,
  VolumeOffIcon,
} from "@grasp-os/ui/lib/icons";
import { media, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { GraspLogo } from "../connections/brand-logos.ts";
import { LightDarkButton } from "../frame/light-dark-button.tsx";
import { TopErrorBar } from "../frame/top-error.tsx";
import { fromTheTop } from "./field/poses.ts";
import { StephenField } from "./field/stephen-field.tsx";
import { LanguagePicker } from "./language-picker.tsx";
import { useLeave, useSound } from "./setup-frame.tsx";
import { useSayOnce } from "./step-say.ts";

// The frame of the two pages beside the setup: the one a member waits on,
// and the interviews' page alone. Full screen, outside the app: one quiet
// bar on top, Grasp's mark at its start, the language, his voice, light or
// dark, and the way out at its end; then the page, scrolling under the
// bar, which stays. Behind it, Stephen: the light of the page
// (field/stephen-field.tsx).

const styles = stylex.create({
  // Exactly the window's height: what is taller scrolls inside it, never the page as well.
  window: {
    position: "relative",
    isolation: "isolate",
    display: "flex",
    flexDirection: "column",
    height: "100svh",
  },
  bar: {
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[3],
    paddingBlock: space[4],
    paddingInline: { default: space[8], [media.maxSm]: space[4] },
  },
  mark: { display: "flex", [iconVars.size]: size.iconDefault },
  tools: { display: "flex", alignItems: "center", gap: space[1] },
  // The one place that scrolls. It holds what is laid out absolutely in it (a checkbox's hidden
  // input): placed by the page instead, a row far down a list stretched the page past its end.
  main: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    paddingInline: space[4],
  },
  // A page of wide tables, the room's width, its own Container its measure: from under the bar.
  wide: {
    width: "100%",
    paddingBlockStart: { default: space[16], [media.maxSm]: space[8] },
    paddingBlockEnd: { default: space[20], [media.maxSm]: space[12] },
  },
  // A few words, a little above the middle of the room, where the eye finds the middle.
  step: {
    display: "grid",
    justifyItems: "center",
    gap: space[4],
    maxWidth: "40rem",
    marginBlock: "auto",
    paddingBlockEnd: "16vh",
    textAlign: "center",
    textWrap: "balance",
  },
});

/** The size of every tool in the bar, all Damsko's `sm` (32). */
const tool = "icon-sm";

/** Stephen's voice, on or off. */
const Sound = () => {
  const { heard, name, onSwitch } = useSound();
  return (
    <Button
      // Its name says on or off; marked as pressed, Damsko would fill it like a chosen tool.
      aria-label={name}
      onClick={onSwitch}
      size={tool}
      tooltip={name}
      variant="ghost"
    >
      <Icon icon={heard ? VolumeIcon : VolumeOffIcon} />
    </Button>
  );
};

/** Leaving signs out; nothing is lost. */
const Leave = () => {
  const { t } = useLingui();
  const leave = useLeave();
  return (
    <Button
      aria-label={t`Leave for now`}
      onClick={() => {
        void leave();
      }}
      size={tool}
      tooltip={t`Leave for now`}
      variant="ghost"
    >
      <Icon icon={LogOutIcon} />
    </Button>
  );
};

export const CalmFrame = ({
  userId,
  onBack,
  children,
}: {
  /** Whose light or dark the bar's icon keeps. */
  userId: string;
  /** The way back, where the page was come to from the setup. */
  onBack?: () => void;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.window)}>
      <StephenField pose={fromTheTop}>
        {/* Every error is said here, at the very top, above the bar: it never covers the page. */}
        <TopErrorBar />
        <header {...stylex.props(styles.bar)}>
          <div {...stylex.props(styles.tools)}>
            {onBack === undefined ? null : (
              <Button
                aria-label={t`Back`}
                onClick={onBack}
                size={tool}
                tooltip={t`Back`}
                variant="ghost"
              >
                <Icon icon={ArrowLeftIcon} />
              </Button>
            )}
            <span {...stylex.props(styles.mark)}>
              <Icon icon={GraspLogo} label="Grasp" />
            </span>
          </div>
          <div {...stylex.props(styles.tools)}>
            <LanguagePicker />
            <Sound />
            <LightDarkButton owner={userId} size={tool} />
            <Leave />
          </div>
        </header>
        <main {...stylex.props(styles.main)}>{children}</main>
      </StephenField>
    </div>
  );
};

/** A page of wide tables in the frame. */
export const CalmWide = ({ children }: { children: ReactNode }) => (
  <div {...stylex.props(styles.wide)}>{children}</div>
);

/** A few words in the frame, which Stephen says in his own way as they first arrive. */
export const CalmWords = ({
  title,
  body,
  spoken,
}: {
  title: string;
  body: string;
  spoken: string;
}) => {
  useSayOnce(spoken, 250, true);
  return (
    <section {...stylex.props(styles.step)}>
      <Heading level={1} size="xl">
        {title}
      </Heading>
      <Text>{body}</Text>
    </section>
  );
};
