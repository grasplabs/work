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
import { useId, useState } from "react";

import type { ChatView } from "../chat/follow-chat.ts";
import { useGlobalChat } from "../chat/global-chat.tsx";
import type { BuildAnswer } from "../chat/global-chat.tsx";
import { ItemBar } from "./item-shell.tsx";
import type { Crumb } from "./site-header.tsx";

// Something new Build it made (an App, a workflow), while Grasp's agent
// builds its first version beside it in the chat: one calm state in place
// of the App's preview or the workflow's canvas, which never shows what is
// half made, broken or empty meanwhile, and a bar with its name alone.
// Where it stands is derived on the page, never kept (`useSetUp`): from
// the docked chat's own pushed state, and whether the page has something
// to show, as each page tells from its own real signal (the App's preview
// running, the workflow's draft passing). Only a turn that ended without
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

/** What the docked chat about it says (global-chat.tsx, `useChatAbout`). */
export interface SetUpChat {
  /** Whether its agent works on it, or checks it, as the chat last said. */
  busy: boolean;
  /**
   * Whether its agent's answer waits on the person's decision on a
   * change: under way still, as the chat last said.
   */
  waiting: boolean;
  /** What the chat says of the Build it that made it (`BuildAnswer`). */
  built: BuildAnswer;
  /** Whether the chat's last question stopped short of an answer, or its last turn was cut off. */
  stopped: boolean;
  /** Whether the chat's watch is out of reach for good: it says no more. */
  unreachable: boolean;
}

/**
 * Whether something new has anything to show, as its page tells:
 * - `something`: it shows (the App's preview ran, the workflow's draft passes);
 * - `nothing`: nothing to show (no page yet, its preview failed, no draft that passes);
 * - `unread`: what it has isn't read yet, and will be;
 * - `unknown`: not known, and only showing it tells (the App's preview
 *   starts), or its read failed, which the page says itself.
 */
export type Shows = "something" | "nothing" | "unread" | "unknown";

/**
 * Where something new stands (`SetUp`), for one who builds it, from what
 * the page sees now, so a reload, or another device, lands where it was.
 * Ready where it isn't new (`fresh`: a version, or not theirs to build),
 * once it `shows` something, and for good after on this page, as a later
 * change that breaks it shows as any change does. Otherwise being set up
 * while Grasp works on it, or waits on its person's decision on a change
 * (its answer not ended), or while the chat hasn't said yet what came of
 * its Build it (a failure said before that would be a false alarm), unless
 * the chat is out of reach, which says no more: then what it said last
 * decides. Anything not made by a Build it is ready, whatever its chat
 * did: a builder's own first steps are theirs to go on with. Made by one
 * that Grasp answered, or that stopped short of an answer: being set up
 * while what it has is read, not set up where there is nothing to show,
 * and ready where only showing it tells, or the page says why it can't.
 */
export const useSetUp = ({
  id,
  fresh,
  chat,
  shows,
}: {
  /** The App's or the workflow's ID: what was seen here is its own. */
  id: string;
  /** Whether it is new: theirs to build, with no version yet. */
  fresh: boolean;
  chat: SetUpChat;
  /** Whether it has something to show now (`Shows`). */
  shows: Shows;
}): SetUp => {
  // The new one seen with something to show on this page.
  const [shown, setShown] = useState<string>();
  if (fresh && shows === "something" && shown !== id) {
    setShown(id);
  }
  if (!fresh || shows === "something" || shown === id) {
    return "ready";
  }
  if (
    !chat.unreachable &&
    (chat.busy || chat.waiting || chat.built === "unknown")
  ) {
    return "setting-up";
  }
  const built =
    chat.built === "answered" || (chat.built === "unanswered" && chat.stopped);
  if (!built) {
    return "ready";
  }
  if (shows === "unread") {
    return "setting-up";
  }
  return shows === "nothing" ? "failed" : "ready";
};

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

/** The bar while Grasp sets it up: the way back, its name, "Setting up", and Share off. */
export const SettingUpBar = ({ back, name }: { back: Crumb; name: string }) => {
  const { t } = useLingui();
  return (
    <ItemBar
      actions={<ShareOnceReady />}
      back={back}
      name={name}
      state={<Badge>{t`Setting up`}</Badge>}
    />
  );
};

/** Try again's press: the chat as it was then, and whether core took the question. */
interface Pressed {
  on: ChatView;
  taken: boolean;
}

/**
 * Try again, which asks the chat to set `name` up again: off from the
 * press while the question is on its way, and once core took it, until
 * the chat's watch sends anything after the press, which is Grasp at
 * work on it (the page is set up again then), or what stopped it. A
 * question that wasn't sent lets it go at once. A second press never
 * queues a second turn, and it is never off for good: a watch that
 * drops sends the whole chat again, and one out of reach hides it.
 */
const TryAgain = ({ name }: { name: string }) => {
  const { t } = useLingui();
  const chat = useGlobalChat();
  const [pressed, setPressed] = useState<Pressed>();
  const off =
    pressed !== undefined && (!pressed.taken || chat.view === pressed.on);
  return (
    <Button
      disabled={off}
      onClick={() => {
        const on = chat.view;
        setPressed({ on, taken: false });
        void (async () => {
          const taken = await chat.ask(t`Try again to set up ${name}.`);
          setPressed(taken ? { on, taken } : undefined);
        })();
      }}
    >
      {t`Try again`}
    </Button>
  );
};

/**
 * In place of what is set up: "Setting up {name}…" while Grasp builds it,
 * or, once its turn ended without a version that works (`failed`), that
 * it isn't ready yet, with Try again, asked in the chat; none while the
 * chat is out of reach (`retries` false), where nothing would show what
 * came of it, and the chat says why beside it.
 */
export const SettingUp = ({
  name,
  failed,
  retries,
}: {
  name: string;
  failed: boolean;
  retries: boolean;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.place)}>
      {failed ? (
        <Empty variant="destructive">
          <EmptyHeader>
            <EmptyMedia />
            <EmptyTitle>{t`${name} isn't ready yet`}</EmptyTitle>
            <EmptyDescription>{t`Grasp couldn't finish setting it up this time.`}</EmptyDescription>
          </EmptyHeader>
          {retries ? (
            <EmptyContent>
              <TryAgain name={name} />
            </EmptyContent>
          ) : null}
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
