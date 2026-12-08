import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyContent,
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

import { useGlobalChat } from "../chat/global-chat.tsx";
import { ItemBar } from "./item-shell.tsx";
import type { Crumb } from "./site-header.tsx";

// Something new Build it made (an App, a workflow), while Grasp's agent
// builds its first version beside it in the chat: one calm state in place
// of the App's preview or the workflow's Flow, which never shows what is
// half made, broken or empty meanwhile, and a bar with its name alone.
// What is set up comes in once its first version works, as each page
// tells from real signals (the App's preview running, the workflow's
// draft passing) with Grasp's turn over. Only a turn that ended without
// one says so, with Try again, which asks the chat.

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

/** Where something new stands: ready, being set up, or not set up once Grasp's turn ended without a version that works. */
export type SetUp = "ready" | "setting-up" | "failed";

/**
 * Share, off while Grasp sets it up, with why beside it on every width, as
 * a disabled button's reason stands (a tooltip never opens on a
 * button that is off). Still reached by the keys, so its reason is read.
 */
const ShareOnceReady = () => {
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

/**
 * The bar before it is set up: the way back, its name, and Share off;
 * "Setting up" while Grasp sets it up, nothing once that failed
 * (`failed`), which the page says itself.
 */
export const SettingUpBar = ({
  back,
  name,
  failed,
}: {
  back: Crumb;
  name: string;
  failed: boolean;
}) => {
  const { t } = useLingui();
  return (
    <ItemBar
      actions={<ShareOnceReady />}
      back={back}
      name={name}
      {...(failed ? {} : { state: <Badge>{t`Setting up`}</Badge> })}
    />
  );
};

/**
 * In place of what is set up: "Setting up {name}…" while Grasp builds it,
 * or, once its turn ended without a version that works (`failed`), that
 * it isn't ready yet, with Try again, asked in the chat.
 */
export const SettingUp = ({
  name,
  failed,
}: {
  name: string;
  failed: boolean;
}) => {
  const { t } = useLingui();
  const chat = useGlobalChat();
  return (
    <div {...stylex.props(styles.place)}>
      {failed ? (
        <Empty variant="destructive">
          <EmptyHeader>
            <EmptyMedia />
            <EmptyTitle>{t`${name} isn't ready yet`}</EmptyTitle>
            <EmptyDescription>{t`Grasp couldn't finish setting it up this time.`}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button
              onClick={() => {
                void chat.ask(t`Try again to set up ${name}.`);
              }}
            >
              {t`Try again`}
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <Empty>
          <EmptyHeader>
            <EmptyMedia icon={LoaderIcon} />
            <EmptyTitle>{t`Setting up ${name}…`}</EmptyTitle>
            <EmptyDescription>{t`Grasp is building it. This takes a minute or two.`}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </div>
  );
};
