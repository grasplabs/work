import { homePreferencesLimits } from "@grasp-os/shared/home-preferences";
import type { Role } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { WaitingFeed } from "@grasp-os/shared/waiting";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { toast } from "@grasp-os/ui/components/toast";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { HomeOpportunity } from "../brain/brain-suggestion.tsx";
import { keepRead } from "../frame/frame-read.ts";
import { markListedRead, readWaitingFeed } from "../inbox/read-waiting.ts";
import type { WaitingRead } from "../inbox/read-waiting.ts";
import { waitingFor } from "../inbox/sidebar-inbox.tsx";
import { notLoadedText } from "../load-from-core.tsx";
import { usePageInStep } from "../teammates/sync.ts";
import { useCore } from "../use-core.ts";
import { useMinute } from "../use-minute.ts";
import { useNarrow } from "../use-narrow.ts";
import { useTabShown } from "../use-tab-shown.ts";
import type { CardOutcome, MailAction } from "./home-card.tsx";
import { cardIn, HomeCards } from "./home-cards.tsx";
import { HomeConnectMore } from "./home-connect-more.tsx";
import { HomeCorner } from "./home-corner.tsx";
import { useDeparted } from "./home-departed.ts";
import { HomeDoneShutter } from "./home-done-shutter.tsx";
import type { ShutterMode } from "./home-done-shutter.tsx";
import { FilteredDialog } from "./home-filtered.tsx";
import { HomeGone, useGone } from "./home-gone.tsx";
import { HomeGreeting } from "./home-greeting.tsx";
import { countOpenHomeItems } from "./home-items.ts";
import type { HomeItem } from "./home-items.ts";
import { HomeListFoot } from "./home-list-foot.tsx";
import { HomeList, SHOWN_ROWS } from "./home-list.tsx";
import { useLookAgain } from "./home-look-again.ts";
import { useLookedAt } from "./home-looked-at.ts";
import { repliesUnderWay } from "./home-mail-kept.ts";
import { isMail, mailSlot, slotOf, useMailStack } from "./home-mail-stack.ts";
import type { Landing } from "./home-mail-stack.ts";
import { mailToggle } from "./home-mail-tray.tsx";
import { atRest } from "./home-moves.ts";
import { HomePreferencesDialog } from "./home-preferences-dialog.tsx";
import { useSendGrace } from "./home-send-grace.ts";
import type { SentReply } from "./home-send-grace.ts";
import { homeStyles } from "./home-styles.ts";
import { paneOf } from "./use-settled-scroll.ts";
import { useStaysBeside } from "./use-stays-beside.ts";

// Home: what waits on the person, for every person, in two columns. On
// the left the greeting, which says how many things wait, the list of
// them, and under it Show all and what waits for later; on the right a card
// for each row, one under the other in the list's order, to act on in
// place, with all mail in one (home-mail-tray.tsx). The page scrolls through
// them, and the row of the card looked at stands out (home-looked-at.ts). A
// card the person settles, puts off or marks done stays where it was for a
// while, saying what became of it, while Home reads again
// (home-departed.ts). Look again and Tune Home stand at the page's corner,
// beside the chat's button (home-corner.tsx).
// A card under the list offers apps the person can connect — work suites
// first when none is connected yet — until they dismiss it (home-connect-more.tsx).
// The count here and the sidebar's are the same read (`countOpenHomeItems`),
// with nothing taken off ahead of it: a reply still on its way waits, as it
// can be taken back or refused, and both go down together once it was sent.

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

// A keyboard action only hands off focus it still owns. In particular,
// a late response must leave a different editor or the chat box alone.
const ownsFocus = (from: HTMLElement) =>
  document.activeElement === document.body ||
  from.contains(document.activeElement);

/**
 * Where focus goes on to once what had it left with the card of `slot`: the
 * mail that opened in the mail's card, else that card's own title, which is
 * no control.
 */
const nextFocus = (box: HTMLElement | null, slot: string, landing?: Landing) =>
  (slot === mailSlot && landing?.id !== undefined
    ? mailToggle(box, landing.id)
    : null) ??
  box?.querySelector<HTMLElement>(
    `[data-home-slot="${CSS.escape(slot)}"] [tabindex="-1"]`
  );

const nextFrame = async () => {
  const { promise, resolve } = Promise.withResolvers<number>();
  requestAnimationFrame(resolve);
  return await promise;
};

/** Whether the person has why core refused what was asked of `item` in view, on its card in `box`. */
const isFailureSeen = async (
  box: HTMLElement | null,
  { id }: HomeItem
): Promise<boolean> => {
  // It is said once the card is drawn again, and stands still once it opened.
  await nextFrame();
  await nextFrame();
  await atRest(box);
  const said = cardIn(box, id)?.querySelector<HTMLElement>('[role="alert"]');
  if (!said || said.closest("[inert]") !== null) {
    return false;
  }
  const seen = paneOf(said)?.getBoundingClientRect();
  const { top, bottom } = said.getBoundingClientRect();
  return seen === undefined || (top >= seen.top && bottom <= seen.bottom);
};

/**
 * Whether the card of more apps comes after the cards: once they stand
 * under the list, so it doesn't push them out of sight. A phone's page
 * keeps it between the two.
 */
const useOfferLast = (under: boolean) => {
  const phone = useNarrow();
  return under && !phone;
};

/** Whether the list shows all its rows: once the lit row is among those folded, it does. */
const useShowsAll = (lit: string | undefined, folded: boolean) => {
  const [all, setAll] = useState(false);
  const [was, setWas] = useState<string>();
  if (was !== lit) {
    setWas(lit);
    if (folded) {
      setAll(true);
    }
  }
  return [all, setAll] as const;
};

/**
 * Holds the lines the mail's card keeps: each while some of it waits, and
 * once all of it left for as long as someone rests on it, which is told.
 */
const useMailHold = (
  card: ReturnType<typeof useMailStack>["card"],
  onHold: (id: string, held: boolean) => void
) => {
  const [rests, setRests] = useState(false);
  const keeps = card?.finished === false || rests;
  const mails = card?.grouped === true ? card.mails : [];
  useEffect(() => {
    for (const { id } of mails) {
      onHold(id, keeps);
    }
  });
  return setRests;
};

export const HomePage = ({
  read: loaded,
  identity,
  chosen,
}: {
  read: WaitingRead;
  identity: Identity;
  /** The card a row picked (`?item=`). */
  chosen: string | undefined;
}) => {
  const { t, i18n } = useLingui();
  const router = useRouter();
  const core = useCore();
  const { role, name } = identity;
  const read = { ...loaded, feed: useReminders(loaded.feed, role) };
  const leftCol = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const after = useRef<HTMLDivElement>(null);
  const cardsBox = useRef<HTMLDivElement>(null);
  const [filtered, setFiltered] = useState(false);
  const [dialog, setDialog] = useState({ open: false, round: 0 });
  const tune = () => {
    setDialog(({ round }) => ({ open: true, round: round + 1 }));
  };
  const {
    cards,
    rows: allRows,
    outcomes,
    stages,
    later,
    onOutcome,
    onBack,
    onHold,
    said,
    say,
  } = useDeparted(read, () => repliesUnderWay(core));
  const mail = useMailStack({
    cards,
    later,
    outcomes,
    chosen,
    canPrepare: read.feed.brief?.canMake === true,
  });
  const rows = mail.rowsOf(allRows);
  const { selected, lead } = useLookedAt(cardsBox, cards, chosen);
  const lit = rows.findIndex(({ item }) => slotOf(item) === selected);
  const { gone, lights, moveOn, leaveOff } = useGone({
    chosen,
    cards,
    show: lead,
    at: rows[lit]?.item.id,
  });
  const { beside, under, top } = useStaysBeside(leftCol);
  const offerLast = useOfferLast(under);
  // Under the list, as on a phone, unfolding it would push the cards away.
  const [all, setAll] = useShowsAll(selected, beside && lit >= SHOWN_ROWS);
  const [went, setWent] = useState<{ id: string }>();
  const advanceFocus = useRef<{ from: HTMLElement; slot: string } | null>(null);
  const { card } = mail;
  const setRests = useMailHold(card, onHold);
  useLayoutEffect(() => {
    const pending = advanceFocus.current;
    advanceFocus.current = null;
    if (pending !== null && ownsFocus(pending.from)) {
      (
        nextFocus(cardsBox.current, pending.slot, card?.landing) ??
        leftCol.current
      )?.focus({ preventScroll: true });
    }
  });
  /** Says why core refused what was asked of a card, where the person isn't looking at it any more. */
  const tellRefused = async (item: HomeItem, reason: string) => {
    if (
      slotOf(item) === selected &&
      (await isFailureSeen(cardsBox.current, item))
    ) {
      return;
    }
    toast.error(reason, {
      description: item.title,
      action: {
        label: t`Open it`,
        onAction: () => {
          if (router.state.location.pathname !== "/inbox") {
            void router.navigate({ to: "/inbox", search: { item: item.id } });
            return;
          }
          moveOn();
          mail.goTo(item.id);
          lead(item.id);
        },
      },
    });
  };
  /** A row picked brings its card into view; from the keyboard, focus goes there too. */
  const pick = (item: HomeItem, byKeys: boolean) => {
    moveOn();
    lead(item.id);
    if (byKeys) {
      nextFocus(cardsBox.current, slotOf(item))?.focus({
        preventScroll: true,
      });
    }
  };
  /** Says a notice was set aside, with the way back where its card was. */
  const tellDone = (
    item: HomeItem,
    back: boolean,
    outcome: CardOutcome | undefined
  ) => {
    const toastId = `home-done-${item.id}`;
    if (outcome?.kind === "setAside" && outcome.state.status === "dismissed") {
      toast.success(t`Marked as done`, {
        id: toastId,
        description: item.title,
        action: {
          label: t({
            message: "Undo",
            context: "puts a card set aside back on Home",
          }),
          onAction: async () => {
            await core.withSession(async (session) => {
              await session.waiting.reopen({ itemId: item.id });
            });
            await onBack(item);
          },
        },
      });
    } else if (back) {
      toast.dismiss(toastId);
    }
  };
  /** Where the person is: the card looked at, and of the mail the very one. */
  const place = selected === mailSlot ? mail.current : selected;
  const placeNow = useRef(place);
  useLayoutEffect(() => {
    placeNow.current = place;
  });
  /**
   * `was`: where the person was as they acted. Only while they are still
   * there, or on the item itself, does Home lead on from it.
   */
  const left = async (
    was: string | undefined,
    item: HomeItem,
    outcome: CardOutcome | undefined,
    words: string,
    action?: MailAction,
    quiet = false
  ) => {
    leaveOff(item.id);
    const wasLeft = outcomes.has(item.id);
    const back = outcome === undefined && wasLeft;
    const from = action?.focusFrom;
    const stays = () =>
      placeNow.current === was || placeNow.current === item.id;
    const follow = stays();
    const leaves = outcome !== undefined && !wasLeft;
    if (leaves && follow) {
      setWent({ id: item.id });
    }
    if (outcome !== undefined && follow && from && ownsFocus(from)) {
      advanceFocus.current = { from, slot: slotOf(item) };
    }
    if (isMail(item)) {
      // A mail's own receipt brings it back, where it was.
      // Once they went on to another mail, that one is what they are at.
      if (leaves && (follow || selected !== mailSlot)) {
        mail.leave(item.id, follow);
      }
    } else {
      tellDone(item, back, outcome);
    }
    await onOutcome(item, outcome, words, { quiet });
    // Read again: the person may have gone on while Home was read.
    if (back && stays()) {
      if (from) {
        if (!ownsFocus(from)) {
          return;
        }
        advanceFocus.current = { from, slot: slotOf(item) };
      }
      mail.back(item.id);
      setWent({ id: item.id });
    }
  };
  // An act's answer can come long after its press: it acts on Home as it is then.
  const now = useRef({ left, tellRefused });
  useLayoutEffect(() => {
    now.current = { left, tellRefused };
  });
  const onLeft = async (...given: Parameters<typeof left>) => {
    await now.current.left(...given);
  };
  const onRefused = (...given: Parameters<typeof tellRefused>) => {
    void now.current.tellRefused(...given);
  };
  const sends = useSendGrace({
    onSent: ({ item, to }) => {
      const { title } = item;
      const words = t`Sent your reply: ${title}`;
      const at = new Date().toISOString();
      void left(
        place,
        item,
        { kind: "settled", result: "sent", said: words, at, to },
        words
      );
    },
    onRefused: ({ item, input: { revision } }, { reason, code }) => {
      if (code === "home.thread_moved") {
        mail.replyOf(item).onStale(revision);
      }
      const { title } = item;
      const words =
        code === "home.send_unknown"
          ? t`Your reply may have been sent: ${title}. Check your sent mail before you answer again.`
          : t`Not sent: ${title}`;
      void onOutcome(item, undefined, words, { quiet: true });
      mail.reveal(item.id);
      void tellRefused(item, reason);
    },
  });
  const send = (reply: SentReply, action: MailAction) => {
    const { item, to } = reply;
    const { title } = item;
    mail.replyOf(item).onSend();
    sends.hold(reply);
    void left(
      place,
      item,
      { kind: "sending", to },
      t`Sending your reply: ${title}`,
      action,
      true
    );
  };
  const takeBack = (item: HomeItem, action: MailAction) => {
    if (sends.takeBack(item.id)) {
      const { title } = item;
      void left(
        place,
        item,
        undefined,
        t`Back on Home: ${title}`,
        action,
        true
      );
    }
  };
  const muteFull =
    (read.feed.brief?.muteRuleCount ?? 0) >=
    homePreferencesLimits.maxRulesPerList;
  /** What every card is given. */
  const cardOf = (item: HomeItem) => ({
    directory: read.directory,
    item,
    you: identity.userId,
    muteFull,
    // A card answers through what it was given as it was pressed, so this
    // is where the person was then.
    onOutcome: async (
      of: HomeItem,
      outcome: CardOutcome | undefined,
      words: string,
      action?: MailAction
    ) => {
      await onLeft(place, of, outcome, words, action);
    },
    onRefused,
    outcome: outcomes.get(item.id),
    ...(isMail(item)
      ? {
          reply: mail.replyOf(item),
          onSend: send,
          onTakeBack: sends.held.includes(item.id)
            ? (action: MailAction) => {
                takeBack(item, action);
              }
            : undefined,
        }
      : {}),
  });
  const look = useLookAgain(read.feed.brief?.making === true);
  usePageInStep(
    read.feed.items.some(
      (item) => item.kind === "teammateDraft" && item.draft.state === "writing"
    ),
    read.feed.items.some(
      ({ kind }) => kind === "teammateDraft" || kind === "teammateHandover"
    )
  );
  const still = useReducedMotion();
  const notLoaded = read.notRead
    .map((part) => notLoadedText(part, i18n))
    .filter((text) => text !== undefined);
  const empty = cards.length === 0 && notLoaded.length === 0;
  const [wasEmpty, setWasEmpty] = useState(empty);
  const [shutter, setShutter] = useState<ShutterMode | null>(() =>
    empty ? "closing" : null
  );
  const [mobileShift, setMobileShift] = useState(0);
  if (wasEmpty !== empty) {
    setWasEmpty(empty);
    if (empty) {
      setShutter("closing");
      setMobileShift(0);
    } else if (shutter !== null) {
      setShutter(still ? null : "opening");
    }
  }
  useLayoutEffect(() => {
    if (shutter !== "opening") {
      return;
    }
    const leftEl = leftCol.current;
    const listEl = listRef.current;
    const box = column.current;
    if (leftEl === null || listEl === null || box === null) {
      return;
    }
    const leftRect = leftEl.getBoundingClientRect();
    const boxRect = box.getBoundingClientRect();
    // Only single-column (stacked) layouts push the card column down when the list appears.
    if (boxRect.top < leftRect.bottom - 1) {
      return;
    }
    const introRect = leftEl.firstElementChild?.getBoundingClientRect();
    const listRect = listEl.getBoundingClientRect();
    const shift =
      introRect === undefined
        ? listRect.height
        : Math.max(0, listRect.bottom - introRect.bottom);
    if (shift > 0.5) {
      setMobileShift(shift);
    }
  }, [shutter]);
  return (
    <div {...stylex.props(homeStyles.screen)}>
      <div {...stylex.props(homeStyles.pane)}>
        <div {...stylex.props(homeStyles.frame)}>
          <div {...stylex.props(homeStyles.page)}>
            <div
              ref={leftCol}
              tabIndex={-1}
              {...stylex.props(homeStyles.left, homeStyles.stays(top))}
            >
              <HomeGreeting
                brief={read.feed.brief}
                complete={notLoaded.length === 0}
                looking={look.looking}
                name={name}
                open={countOpenHomeItems(read.feed)}
              />
              {rows.length === 0 ? null : (
                <HomeList
                  all={all}
                  listRef={listRef}
                  onPick={pick}
                  rows={rows}
                  selected={lights}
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
              <HomeOpportunity
                identity={identity}
                onHide={() => {
                  leftCol.current?.focus({ preventScroll: true });
                }}
              />
              {offerLast ? null : (
                <HomeConnectMore
                  key={identity.userId}
                  identity={identity}
                  column={leftCol}
                />
              )}
            </div>
            <div ref={column} {...stylex.props(homeStyles.cards)}>
              {notLoaded.length === 0 ? null : (
                <Alert variant="warning">
                  <AlertDescription>{notLoaded.join(" ")}</AlertDescription>
                </Alert>
              )}
              <HomeGone
                gone={gone}
                onList={() => {
                  moveOn();
                  leftCol.current?.focus();
                  void router.navigate({
                    to: "/inbox",
                    search: {},
                    replace: true,
                  });
                }}
                unread={notLoaded.length > 0}
              />
              <HomeCards
                boxRef={cardsBox}
                cardOf={cardOf}
                cards={cards}
                mail={mail}
                onHold={onHold}
                onRest={setRests}
                outcomes={outcomes}
                stages={stages}
                went={went}
              />
              {shutter === null ? null : (
                <HomeDoneShutter
                  mobileShift={mobileShift}
                  mode={shutter}
                  onOpened={() => {
                    setShutter(null);
                    setMobileShift(0);
                  }}
                  overlay={shutter === "opening"}
                />
              )}
            </div>
            {offerLast ? (
              <div
                ref={after}
                tabIndex={-1}
                {...stylex.props(homeStyles.after)}
              >
                <HomeConnectMore
                  key={identity.userId}
                  identity={identity}
                  column={after}
                />
              </div>
            ) : null}
          </div>
        </div>
      </div>
      {/* After the page, so the keyboard reaches it just before the chat's button. */}
      <HomeCorner
        canLook={read.feed.brief?.canMake}
        looking={look.looking}
        canReview={read.feed.brief?.canReviewFiltered === true}
        onFiltered={() => {
          setFiltered(true);
        }}
        onLookAgain={() => {
          look.lookAgain();
        }}
        onTune={tune}
      />
      <FilteredDialog
        key={identity.userId}
        open={filtered}
        onClose={() => {
          setFiltered(false);
        }}
        onChange={() => {
          void router.invalidate();
        }}
      />
      {/* What was done with a card or Home's preferences, for a screen
          reader: the card says it too. Each saying is a new node, so the
          same words said again are heard again. */}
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
          void router.invalidate();
        }}
        open={dialog.open}
        round={dialog.round}
      />
    </div>
  );
};
