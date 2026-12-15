import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, LoaderIcon, UsersIcon } from "@grasp-os/ui/lib/icons";
import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";

import type { LinkedCrumb } from "./crumb.tsx";
import { ItemBar } from "./item-shell.tsx";

// Something new Build it made (an App, a workflow), while Grasp's agent
// builds its first version beside it in the chat: one calm state in place
// of the App's preview or the workflow's Flow, which never shows what is
// half made, broken or empty meanwhile, and Share off.
// Two states only: being set up while Grasp works on it, else the page
// as it is (the App's start, or an empty canvas, when nothing came of
// it). The page never says a build failed: the chat beside it says what
// happened, a question, a stop, or an error with Continue.

/** The bar's width (item-shell.tsx) below which Share is its icon alone, as an App's is (drafts/share-with-team.tsx). */
const narrowBar = "@container bar (width < 36rem)";

const styles = stylex.create({
  // Share's words, hidden from the eye where the bar is narrow, still its
  // name, as Run's are (workflows/start-run.tsx): the name and the reason
  // keep their room on a phone.
  barWords: {
    position: { default: null, [narrowBar]: "absolute" },
    width: { default: null, [narrowBar]: 1 },
    height: { default: null, [narrowBar]: 1 },
    overflow: { default: null, [narrowBar]: "hidden" },
    clipPath: { default: null, [narrowBar]: "inset(50%)" },
    whiteSpace: { default: null, [narrowBar]: "nowrap" },
  },
  // In place of the preview or the Flow, on the page's soft ground.
  place: {
    display: "flex",
    flexGrow: 1,
    minHeight: 0,
    alignItems: "center",
    justifyContent: "center",
    padding: space[6],
    backgroundColor: colors.muted,
  },
});

/**
 * Share, off while Grasp sets it up, with why beside it on every width, as
 * a disabled button's reason stands (a tooltip never opens on a
 * button that is off). Still reached by the keys, so its reason is read.
 */
export const ShareOnceReady = () => {
  const { t } = useLingui();
  const why = useId();
  return (
    <>
      <span id={why}>
        <Text as="span" color="muted" size="xs">
          {t`Share once it's ready`}
        </Text>
      </span>
      <Button aria-describedby={why} disabled focusableWhenDisabled size="sm">
        <Icon icon={UsersIcon} />
        <span
          {...stylex.props(styles.barWords)}
        >{t`Share with your team`}</span>
      </Button>
    </>
  );
};

/** That Grasp sets it up, beside its actions. */
export const SettingUpBadge = () => {
  const { t } = useLingui();
  return <Badge>{t`Setting up`}</Badge>;
};

/** An App's bar while Grasp sets it up: "Setting up", and Share off. */
export const SettingUpBar = ({
  back,
  name,
}: {
  back: LinkedCrumb;
  name: string;
}) => (
  <ItemBar
    actions={<ShareOnceReady />}
    back={back}
    inSidebar
    name={name}
    // On the App's studio surface (apps/studio-frame.tsx), as its bar is.
    seamless
    state={<SettingUpBadge />}
  />
);

/** In place of what is set up: "Setting up {name}…" while Grasp builds it or waits on the person. */
export const SettingUp = ({
  name,
  waiting = false,
}: {
  name: string;
  /** Whether Grasp paused setup for the person's approval or answer in the chat. */
  waiting?: boolean;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.place)}>
      <Empty>
        <EmptyHeader>
          <EmptyMedia icon={LoaderIcon} />
          <EmptyTitle>{t`Setting up ${name}…`}</EmptyTitle>
          <EmptyDescription>
            {waiting
              ? t`Waiting for your answer in the chat.`
              : t`Grasp is building it. This takes a minute or two.`}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    </div>
  );
};
