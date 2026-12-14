import type { Role } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { WaitingFeed } from "@grasp-os/shared/waiting";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import type { Integration } from "../connections/integrations.ts";
import { keepRead } from "../frame/frame-read.ts";
import { markListedRead, readWaitingFeed } from "../inbox/read-waiting.ts";
import type { WaitingRead } from "../inbox/read-waiting.ts";
import { waitingFor } from "../inbox/sidebar-inbox.tsx";
import { notLoadedText } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import { useMinute } from "../use-minute.ts";
import { useTabShown } from "../use-tab-shown.ts";
import { FirstAccount } from "./first-account.tsx";
import { HomeCard } from "./home-card.tsx";
import { useDeparted } from "./home-departed.ts";
import { HomeEmpty, HomeGreeting } from "./home-greeting.tsx";
import { countOpenHomeItems } from "./home-items.ts";
import { HomeListFoot } from "./home-list-foot.tsx";
import { HomeList, SHOWN_ROWS } from "./home-list.tsx";
import { useLookedAt } from "./home-looked-at.ts";
import { HomePreferencesDialog } from "./home-preferences-dialog.tsx";
import { homeStyles } from "./home-styles.ts";
import { TuneButton } from "./home-tune.tsx";

// Home: what waits on the person, for every person, in two columns. On
// the left the greeting, which says how many things wait, the list of
// them, and under it Show all and what waits for later; on the right a
// card each, in the same order, to act on in place. A card the person
// settles, puts off or marks done stays where it was for the rest of the
// visit, saying what became of it, while Home reads again
// (home-departed.ts); the row of the card looked at stands out
// (home-looked-at.ts). Tune Home stands at the card's end, beside the
// chat's button, and opens Home's preferences (home-preferences-dialog.tsx).
// The count here and the sidebar's are the same read (`countOpenHomeItems`).

// The shared clock ticks each minute and when the tab becomes visible.
// Only bring back due cards still open for this person. A full reload
// would also move unrelated work and mark unseen messages read.
const useReminders = (base: WaitingFeed, role: Role): WaitingFeed => {
  const core = useCore();
  const now = useMinute();
  const shown = useTabShown();
  const [returned, setReturned] = useState<{
    base: WaitingFeed;
    feed: WaitingFeed;
  }>();
  const feed = returned?.base === base ? returned.feed : base;
  useEffect(() => {
    const due = new Set(
      feed.items.flatMap(({ id }) => {
        const state = feed.itemStates[id];
        return state?.status === "snoozed" &&
          Date.parse(state.snoozeUntil) <= now.getTime()
          ? [id]
          : [];
      })
    );
    let left = false;
    const refresh = async () => {
      const latest = await readWaitingFeed(core, { role });
      if (left || latest.state !== "ready") {
        return;
      }
      // Stop following a reminder for work settled elsewhere. A failed
      // source cannot tell us whether the work is still there.
      const current = new Map(latest.data.items.map((item) => [item.id, item]));
      const changed = new Set(
        [...due].filter((id) =>
          current.has(id)
            ? latest.data.itemStates[id] === undefined
            : latest.data.unread.length === 0
        )
      );
      if (changed.size === 0) {
        return;
      }
      const next = {
        ...feed,
        items: feed.items.flatMap((item) =>
          changed.has(item.id) ? (current.get(item.id) ?? []) : item
        ),
        itemStates: Object.fromEntries(
          Object.entries(feed.itemStates).filter(([id]) => !changed.has(id))
        ),
      };
      setReturned({ base, feed: next });
      keepRead(core, waitingFor(role), next);
      await markListedRead(core, {
        ...next,
        items: next.items.filter(({ id }) => changed.has(id)),
      });
    };
    if (shown && due.size > 0) {
      void refresh();
    }
    return () => {
      left = true;
    };
  }, [base, core, feed, now, role, shown]);
  return feed;
};

export const HomePage = ({
  read: loaded,
  suites,
  identity,
  chosen,
}: {
  read: WaitingRead;
  suites: readonly Integration[];
  identity: Identity;
  /** The card a row picked (`?item=`). */
  chosen: string | undefined;
}) => {
  const { t, i18n } = useLingui();
  const { role, name } = identity;
  const read = { ...loaded, feed: useReminders(loaded.feed, role) };
  const stream = useRef<HTMLDivElement>(null);
  const [all, setAll] = useState(false);
  const [dialog, setDialog] = useState({ open: false, round: 0 });
  const tune = () => {
    setDialog(({ round }) => ({ open: true, round: round + 1 }));
  };
  const { cards, rows, outcomes, later, onOutcome, onBack, said, say } =
    useDeparted(read);
  const { selected, flash, pick } = useLookedAt(stream, chosen);
  const notLoaded = read.notRead
    .map((part) => notLoadedText(part, i18n))
    .filter((text) => text !== undefined);
  // Tune Home and what it opens, the same on the first run as on the
  // list: after the page, so the keyboard reaches it just before the
  // chat's button. What was done with a card or Home's preferences is said
  // for a screen reader too: the card says it as well. Each saying is a new
  // node, so the same words said again are heard again.
  const tuning = (
    <>
      <TuneButton onOpen={tune} />
      <output aria-live="polite" {...stylex.props(visuallyHidden)}>
        <span key={said.count}>{said.words}</span>
      </output>
      <HomePreferencesDialog
        onOpenChange={(open) => {
          setDialog((was) => ({ ...was, open }));
        }}
        onSaved={() => {
          setDialog((was) => ({ ...was, open: false }));
          say(t`Your Home preferences are saved.`);
        }}
        open={dialog.open}
        round={dialog.round}
      />
    </>
  );
  if (cards.length === 0 && suites.length > 0 && read.feed.items.length === 0) {
    return (
      <div {...stylex.props(homeStyles.screen)}>
        <div {...stylex.props(homeStyles.pane)}>
          <div {...stylex.props(homeStyles.frame)}>
            {/* One person's setup: another's starts afresh, with nothing read for the first. */}
            <FirstAccount
              key={identity.userId}
              identity={identity}
              suites={suites}
            />
          </div>
        </div>
        {tuning}
      </div>
    );
  }
  return (
    <div {...stylex.props(homeStyles.screen)}>
      <div {...stylex.props(homeStyles.pane)}>
        <div {...stylex.props(homeStyles.frame)}>
          <div {...stylex.props(homeStyles.page)}>
            <div {...stylex.props(homeStyles.left)}>
              <HomeGreeting
                name={name}
                open={countOpenHomeItems(read.feed)}
                complete={notLoaded.length === 0}
              />
              {rows.length === 0 ? null : (
                <HomeList
                  all={all}
                  onPick={pick}
                  rows={rows}
                  selected={selected}
                />
              )}
              <HomeListFoot
                all={all}
                later={later}
                more={Math.max(0, rows.length - SHOWN_ROWS)}
                onAll={() => {
                  setAll(!all);
                }}
                onBack={onBack}
              />
            </div>
            <div ref={stream} {...stylex.props(homeStyles.cards)}>
              {notLoaded.length === 0 ? null : (
                <Alert variant="warning">
                  <AlertDescription>{notLoaded.join(" ")}</AlertDescription>
                </Alert>
              )}
              {cards.length === 0 && notLoaded.length === 0 ? (
                <HomeEmpty />
              ) : null}
              {cards.length > 0 && (
                <ul aria-label={t`Cards`} {...stylex.props(homeStyles.stream)}>
                  {cards.map((item) => (
                    <HomeCard
                      directory={read.directory}
                      flash={item.id === flash}
                      item={item}
                      key={item.id}
                      onOutcome={onOutcome}
                      outcome={outcomes.get(item.id)}
                    />
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      </div>
      {tuning}
    </div>
  );
};
