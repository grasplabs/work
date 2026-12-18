import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { ArrowLeftIcon, Icon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { media, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { arrival } from "../home/collapsible-section.tsx";
import { prose, surface } from "../home/home-mail-styles.ts";
import { look } from "./look-styles.ts";
import { CitedWords, Cites, Failed } from "./parts.tsx";
import { TeammateAvatar } from "./teammate-avatar.tsx";
import type { NewTeammate, Shadow } from "./teammates.ts";
import { unwaited, useAct } from "./use-act.ts";

// A new teammate's first look at the work, while it still sleeps: a recent
// email as it was answered, beside how it would have answered it. It stirs
// under the pointer, and a press wakes it up.

const styles = stylex.create({
  root: {
    boxSizing: "border-box",
    alignItems: "center",
    width: "100%",
    maxWidth: "56rem",
    gap: space["5"],
    paddingInline: space["4"],
    paddingBlock: space["4"],
  },
  sleeper: {
    display: "grid",
    justifyItems: "center",
    gap: space["2"],
    padding: space["2"],
    borderRadius: radius.xl,
  },
  words: { alignItems: "center", gap: space["1"], textAlign: "center" },
  tray: { width: "100%", boxSizing: "border-box" },
  letter: { gap: space["1"], padding: space["4"] },
  pair: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(2, minmax(0, 1fr))",
      [media.maxSm]: "minmax(0, 1fr)",
    },
    gap: space["2"],
  },
  side: { gap: space["3"], padding: space["4"] },
  sideHead: { justifyContent: "space-between" },
  rests: { marginBlockStart: "auto" },
  actions: { justifyContent: "center", flexWrap: "wrap" },
});

const Side = ({
  title,
  when,
  own,
  children,
}: {
  title: string;
  when: string;
  /** The teammate's own words, on the ground of what goes out. */
  own: boolean;
  children: ReactNode;
}) => (
  <section
    aria-label={title}
    {...stylex.props(
      look.stack,
      surface.block,
      own ? surface.outgoing : surface.raised,
      styles.side
    )}
  >
    <div {...stylex.props(look.row, styles.sideHead)}>
      <Heading level={3} size="2xs">
        {title}
      </Heading>
      <span {...stylex.props(look.tiny, look.muted)}>{when}</span>
    </div>
    {children}
  </section>
);

const Compared = ({
  shadow: { mail, sent, sentAfter, wrote },
  name,
  whose,
}: {
  shadow: Shadow;
  name: string;
  whose: string;
}) => (
  <div {...stylex.props(surface.tray, styles.tray)}>
    <div
      {...stylex.props(
        look.stack,
        surface.block,
        surface.raised,
        styles.letter
      )}
    >
      <span {...stylex.props(look.tiny, look.muted)}>
        {`${mail.from} wrote`}
      </span>
      <span {...stylex.props(look.small, look.medium)}>{mail.subject}</span>
      <p {...stylex.props(prose.text)}>{mail.text}</p>
    </div>
    <div {...stylex.props(styles.pair)}>
      <Side own={false} title={`What ${whose} wrote`} when={sentAfter}>
        <p {...stylex.props(prose.text)}>{sent}</p>
      </Side>
      <Side own title={`What ${name} would draft`} when="Right away">
        <p {...stylex.props(prose.text)}>
          <CitedWords cites={wrote.cites} text={wrote.text} />
        </p>
        <div {...stylex.props(styles.rests)}>
          <Cites cites={wrote.cites} />
        </div>
      </Side>
    </div>
  </div>
);

export const ShadowDay = ({
  made: { name, look: drawn },
  shadow,
  whose = "you",
  onWake,
  onBack,
}: {
  made: NewTeammate;
  /** Null where no recent email is like what it owns. */
  shadow: Shadow | null;
  /** Whose mail it was, by first name; none for the person's own. */
  whose: string | undefined;
  onWake: () => Promise<void>;
  onBack: () => void;
}) => {
  const [near, setNear] = useState(false);
  const { act, busy, failed } = useAct();
  const wake = async () => {
    await act(onWake);
  };
  const stir = {
    onPointerEnter: () => {
      setNear(true);
    },
    onPointerLeave: () => {
      setNear(false);
    },
    onFocus: () => {
      setNear(true);
    },
    onBlur: () => {
      setNear(false);
    },
  };
  return (
    <div {...stylex.props(look.stack, styles.root, arrival.rise)}>
      <button
        aria-label={`Wake ${name} up`}
        disabled={busy}
        onClick={() => {
          unwaited(wake());
        }}
        type="button"
        {...stir}
        {...stylex.props(look.press, look.gives, styles.sleeper, focusRing)}
      >
        <TeammateAvatar
          look={drawn}
          mood={near ? "stirring" : "paused"}
          size="xl"
        />
      </button>
      <div {...stylex.props(look.stack, styles.words)}>
        <Heading level={2} size="lg">
          {shadow === null ? `${name} is ready` : "While it was asleep"}
        </Heading>
        <Text as="p" color="muted" size="sm">
          {shadow === null
            ? `${name} asks you before anything goes out. Once it is awake, try it with a customer email.`
            : `${shadow.gain}. Nothing was sent.`}
        </Text>
      </div>
      {shadow === null ? null : (
        <Compared name={name} shadow={shadow} whose={whose} />
      )}
      <div {...stylex.props(look.row, styles.actions)}>
        <Button disabled={busy} onClick={onBack} variant="ghost">
          <Icon icon={ArrowLeftIcon} />
          Change it
        </Button>
        <span {...stir}>
          <Button disabled={busy} focusableWhenDisabled onClick={wake}>
            Wake it up
          </Button>
        </span>
      </div>
      <Failed why={failed} />
    </div>
  );
};
