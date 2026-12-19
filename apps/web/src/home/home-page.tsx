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
import { flushSync } from "react-dom";

import { keepRead } from "../frame/frame-read.ts";
import { markListedRead, readWaitingFeed } from "../inbox/read-waiting.ts";
import type { WaitingRead } from "../inbox/read-waiting.ts";
import { waitingFor } from "../inbox/sidebar-inbox.tsx";
import { notLoadedText } from "../load-from-core.tsx";
import { usePageInStep } from "../teammates/sync.ts";
import { useCore } from "../use-core.ts";
import { useMinute } from "../use-minute.ts";
import { useTabShown } from "../use-tab-shown.ts";
import type { CardOutcome, MailAction } from "./home-card.tsx";
import { HomeConnectMore } from "./home-connect-more.tsx";
import { HomeCorner } from "./home-corner.tsx";
import { useDeparted } from "./home-departed.ts";
import { HomeDoneShutter } from "./home-done-shutter.tsx";
import type { ShutterMode } from "./home-done-shutter.tsx";
import { draftToggle } from "./home-draft-bundle.tsx";
import { FilteredDialog } from "./home-filtered.tsx";
import { useGone } from "./home-gone.tsx";
import { HomeGreeting } from "./home-greeting.tsx";
import { countOpenHomeItems } from "./home-items.ts";
import type { HomeItem } from "./home-items.ts";
import { HomeListFoot } from "./home-list-foot.tsx";
import { HomeList, SHOWN_ROWS } from "./home-list.tsx";
import { useLookAgain } from "./home-look-again.ts";
import { repliesUnderWay } from "./home-mail-kept.ts";
import { isMail, useMailStack } from "./home-mail-stack.ts";
import type { Landing } from "./home-mail-stack.ts";
import { HomePreferencesDialog } from "./home-preferences-dialog.tsx";
import { useSendGrace } from "./home-send-grace.ts";
import type { SentReply } from "./home-send-grace.ts";
import { HomeStage, useArrival } from "./home-stage.tsx";
import { homeStyles } from "./home-styles.ts";

// Home: what waits on the person, for every person, in two columns. On
// the left the greeting, which says how many things wait, the list of
// them, and under it Show all and what waits for later; on the right the
// one the list's lit row names, to act on in place: its card, or the
// drafts ready to send as one bundle. A card the person settles, puts off
// or marks done stays where it was for a while, saying what became of it,
// with the way on, while Home reads again (home-departed.ts); then the next
// that waits takes its place. Look again and Tune Home stand at the page's
// corner, beside the chat's button (home-corner.tsx).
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

/** Where a card's focus lands: its title, which is no control. */
const headOf = (stage: HTMLElement | null, id: string | undefined) =>
  id === undefined
    ? null
    : stage?.querySelector<HTMLElement>(
        `[data-home-item="${CSS.escape(id)}"] [tabindex="-1"]`
      );

/**
 * Where focus goes on to once what had it left: the draft that opened in
 * the bundle, else the head of what is shown, the bundle's own after its
 * last draft.
 */
const nextFocus = (
  stage: HTMLElement | null,
  shown: string | undefined,
  landing: Landing | undefined
) =>
  (landing?.id === undefined ? null : draftToggle(stage, landing.id)) ??
  headOf(stage, shown);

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
  const stageBox = useRef<HTMLDivElement>(null);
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
    bundledIds,
    later,
    onOutcome,
    onBack,
    onHold,
    said,
    say,
  } = useDeparted(read, () => repliesUnderWay(core));
  const mail = useMailStack({
    cards,
    outcomes,
    bundledIds,
    chosen,
    canPrepare: read.feed.brief?.canMake === true,
  });
  const rows = mail.rowsOf(allRows);
  const { bundle, stage } = mail;
  const staged = rows.findIndex(({ item }) => item.id === stage?.id);
  const [all, setAll] = useShowsAll(stage?.id, staged >= SHOWN_ROWS);
  const { gone, lit, moveOn } = useGone({
    chosen,
    cards,
    grouped: mail.grouped,
    show: mail.pick,
    shown: stage?.id,
  });
  const [arrived, arrive] = useArrival(chosen);
  const regroupFocus = useRef<string | undefined>(undefined);
  const advanceFocus = useRef<HTMLElement | null>(null);
  // A bundle that all of left stays while someone rests on it; one that
  // still waits keeps every line of it.
  const [rests, setRests] = useState(false);
  const keepsBundle = bundle?.finished === false || rests;
  useEffect(() => {
    for (const id of bundledIds) {
      onHold(id, keepsBundle);
    }
  });
  useLayoutEffect(() => {
    const pending = advanceFocus.current;
    const single = regroupFocus.current;
    advanceFocus.current = null;
    regroupFocus.current = undefined;
    if (pending !== null) {
      if (ownsFocus(pending)) {
        (
          nextFocus(
            stageBox.current,
            stage?.id,
            mail.grouped ? bundle?.landing : undefined
          ) ?? leftCol.current
        )?.focus();
      }
    } else if (
      single !== undefined &&
      bundle !== undefined &&
      document.activeElement === document.body
    ) {
      nextFocus(stageBox.current, stage?.id, { id: single })?.focus();
    }
  });
  const pickRow = (id: string) => {
    moveOn();
    mail.pick(id);
    arrive(id);
  };
  /** The next row that waits after the one shown, round to the first. */
  const nextRow = [...rows.slice(staged + 1), ...rows.slice(0, staged)].find(
    ({ item, bundle: drafts }) =>
      drafts === undefined ? !outcomes.has(item.id) : drafts.left > 0
  );
  const onNext =
    nextRow === undefined
      ? undefined
      : () => {
          const { id } = nextRow.item;
          flushSync(() => {
            pickRow(id);
          });
          // The button pressed goes with what it was on.
          headOf(stageBox.current, id)?.focus({ preventScroll: true });
          void router.navigate({
            to: "/inbox",
            search: { item: id },
            replace: true,
          });
        };
  /** Says why core refused what was asked of a card, where the person isn't looking at it any more. */
  const tellRefused = (item: HomeItem, reason: string) => {
    if (mail.inSight(item.id)) {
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
          mail.back(item.id);
          // A draft of the bundle comes into view by itself.
          if (bundle?.drafts.every(({ id }) => id !== item.id) ?? true) {
            arrive(item.id);
          }
        },
      },
    });
  };
  /** Says a notice was set aside, with the way back where its card was. */
  const tellDone = (item: HomeItem, back: boolean, done: boolean) => {
    const toastId = `home-done-${item.id}`;
    if (done) {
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
  // What is shown now, for an act whose answer comes after the person went on.
  const shownNow = useRef(mail.current);
  useLayoutEffect(() => {
    shownNow.current = mail.current;
  });
  /**
   * `shown`: what was shown as the person acted. Only while that, or the
   * item itself, still is does Home lead on from there.
   */
  const left = async (
    shown: string | undefined,
    item: HomeItem,
    outcome: CardOutcome | undefined,
    words: string,
    action?: MailAction,
    quiet = false
  ) => {
    if (item.id === chosen) {
      moveOn();
    }
    const wasLeft = outcomes.has(item.id);
    const back = outcome === undefined && wasLeft;
    const from = action?.focusFrom;
    const stays = () =>
      shownNow.current === shown || shownNow.current === item.id;
    const follow = stays();
    if (outcome !== undefined && follow && from && ownsFocus(from)) {
      advanceFocus.current = from;
    }
    if (isMail(item)) {
      // A mail's own receipt brings it back, where it was.
      if (outcome !== undefined && !wasLeft) {
        mail.leave(item.id, follow);
      }
    } else {
      tellDone(
        item,
        back,
        outcome?.kind === "setAside" && outcome.state.status === "dismissed"
      );
    }
    await onOutcome(item, outcome, words, {
      bundled: action?.bundled ?? false,
      quiet,
    });
    // Read again: the person may have gone on while Home was read.
    if (back && stays()) {
      if (from) {
        if (!ownsFocus(from)) {
          return;
        }
        advanceFocus.current = from;
      }
      mail.back(item.id);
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
    now.current.tellRefused(...given);
  };
  const sends = useSendGrace({
    onSent: ({ item, to }) => {
      const { title } = item;
      const words = t`Sent your reply: ${title}`;
      const at = new Date().toISOString();
      void left(
        mail.current,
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
      if (bundledIds.has(item.id)) {
        mail.reveal(item.id);
      }
      tellRefused(item, reason);
    },
  });
  const send = (reply: SentReply, action: MailAction) => {
    const { item, to } = reply;
    const { title } = item;
    mail.replyOf(item).onSend();
    sends.hold(reply);
    void left(
      mail.current,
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
        mail.current,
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
    // is what was shown then.
    onOutcome: async (
      of: HomeItem,
      outcome: CardOutcome | undefined,
      words: string,
      action?: MailAction
    ) => {
      await onLeft(mail.current, of, outcome, words, action);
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
            <div ref={leftCol} tabIndex={-1} {...stylex.props(homeStyles.left)}>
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
                  onPick={pickRow}
                  rows={rows}
                  selected={lit}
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
              <HomeConnectMore
                key={identity.userId}
                identity={identity}
                column={leftCol}
              />
            </div>
            <div ref={column} {...stylex.props(homeStyles.cards)}>
              {notLoaded.length === 0 ? null : (
                <Alert variant="warning">
                  <AlertDescription>{notLoaded.join(" ")}</AlertDescription>
                </Alert>
              )}
              <HomeStage
                arrived={arrived}
                boxRef={stageBox}
                cardOf={cardOf}
                cards={cards}
                gone={gone}
                unread={notLoaded.length > 0}
                onList={() => {
                  moveOn();
                  leftCol.current?.focus();
                  void router.navigate({
                    to: "/inbox",
                    search: {},
                    replace: true,
                  });
                }}
                mail={mail}
                onHold={onHold}
                onNext={onNext}
                onRest={setRests}
                regroupFocus={regroupFocus}
                stages={stages}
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
