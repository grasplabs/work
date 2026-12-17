import { homePreferencesLimits } from "@grasp-os/shared/home-preferences";
import type { Role } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { WaitingFeed } from "@grasp-os/shared/waiting";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { toast } from "@grasp-os/ui/components/toast";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import { keepRead } from "../frame/frame-read.ts";
import { markListedRead, readWaitingFeed } from "../inbox/read-waiting.ts";
import type { WaitingRead } from "../inbox/read-waiting.ts";
import { waitingFor } from "../inbox/sidebar-inbox.tsx";
import { notLoadedText } from "../load-from-core.tsx";
import { Approval } from "../teammates/approval.tsx";
import { useCore } from "../use-core.ts";
import { useMinute } from "../use-minute.ts";
import { useTabShown } from "../use-tab-shown.ts";
import { CollapsibleSection } from "./collapsible-section.tsx";
import type { CardOutcome, MailAction } from "./home-card.tsx";
import { HomeCard } from "./home-card.tsx";
import { HomeConnectMore } from "./home-connect-more.tsx";
import { useDeparted } from "./home-departed.ts";
import type { DepartStage } from "./home-departed.ts";
import { HomeDoneShutter } from "./home-done-shutter.tsx";
import type { ShutterMode } from "./home-done-shutter.tsx";
import { DraftBundle } from "./home-draft-bundle.tsx";
import { HomeGreeting } from "./home-greeting.tsx";
import { openWaitingItems } from "./home-items.ts";
import type { HomeItem } from "./home-items.ts";
import { HomeListFoot } from "./home-list-foot.tsx";
import { HomeList, SHOWN_ROWS } from "./home-list.tsx";
import { useLookAgain } from "./home-look-again.ts";
import { useLookedAt } from "./home-looked-at.ts";
import { MailBar } from "./home-mail-bar.tsx";
import { isMail, useMailStack } from "./home-mail-stack.ts";
import { HomePreferencesDialog } from "./home-preferences-dialog.tsx";
import { homeStyles } from "./home-styles.ts";
import { TuneButton } from "./home-tune.tsx";

// Home: what waits on the person, for every person, in two columns. On
// the left the greeting, which says how many things wait, the list of
// them, and under it Show all and what waits for later; on the right a
// card each, in the same order, to act on in place, but for the mail,
// which pages through questions and a bundle of ready drafts. A
// card the person settles, puts off or marks done stays where it was for a
// while, saying what became of it, while Home reads again
// (home-departed.ts), a mail under the next one, which takes its place at
// once; the row of the card looked at stands out
// (home-looked-at.ts). Tune Home stands at the card's end, beside the
// chat's button, and opens Home's preferences (home-preferences-dialog.tsx).
// A card under the list offers apps the person can connect — work suites
// first when none is connected yet — until they dismiss it (home-connect-more.tsx).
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

/** Where a card is in its leave: a mail settles at once, as the next one takes its place. */
const stageOf = (
  item: HomeItem,
  stage: DepartStage | undefined
): DepartStage | undefined =>
  stage === "striking" && isMail(item) ? "done" : stage;

// A keyboard action only hands off focus it still owns. In particular,
// a late response must leave a different editor or the chat box alone.
const ownsFocus = (from: HTMLElement) =>
  document.activeElement === document.body ||
  from.contains(document.activeElement);

const draftTrigger = (stream: HTMLElement | null) => {
  const triggers = [
    ...(stream?.querySelectorAll<HTMLButtonElement>(
      "[data-home-draft] button[aria-expanded]"
    ) ?? []),
  ].filter((node) => node.closest("[inert]") === null);
  return (
    triggers.find((node) => node.getAttribute("aria-expanded") === "true") ??
    triggers[0]
  );
};

const ReviewRow = ({
  teammate,
  replies,
}: {
  teammate: WaitingFeed["teammate"];
  replies: React.RefObject<HTMLDivElement | null>;
}) => {
  const { t } = useLingui();
  if (!teammate) {
    return null;
  }
  const { display } = teammate;
  return (
    <Button
      variant="ghost"
      onClick={() => {
        replies.current?.scrollIntoView({ block: "start" });
        replies.current?.focus({ preventScroll: true });
      }}
    >
      <AgentOrb palette={teammate.palette} size="sm" state="listen" />
      {t`${display} · SDR — Review replies`}
    </Button>
  );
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
  const stream = useRef<HTMLDivElement>(null);
  const [all, setAll] = useState(false);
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
  } = useDeparted(read);
  const mail = useMailStack({
    cards,
    outcomes,
    chosen,
    canPrepare: read.feed.brief?.canMake === true,
  });
  const rows = mail.rowsOf(allRows);
  const { bundle } = mail;
  const regroupFocus = useRef<string | undefined>(undefined);
  const advanceFocus = useRef<{ from: HTMLElement; id: string } | null>(null);
  const mailLabel = useRef<HTMLSpanElement>(null);
  const { selected, flash, pick } = useLookedAt(stream, mail.litFor(chosen));
  useLayoutEffect(() => {
    const pending = advanceFocus.current;
    const single = regroupFocus.current;
    advanceFocus.current = null;
    regroupFocus.current = undefined;
    if (pending === null) {
      if (
        single !== undefined &&
        single === bundle?.expanded &&
        document.activeElement === document.body
      ) {
        draftTrigger(stream.current)?.focus();
      }
      return;
    }
    if (!ownsFocus(pending.from)) {
      return;
    }
    const cardsNow = [
      ...(stream.current?.querySelectorAll<HTMLElement>("[data-home-item]") ??
        []),
    ];
    const start = cardsNow.findIndex(
      (card) => card.dataset.homeItem === pending.id
    );
    const open = (card: HTMLElement) => card.dataset.homeCardStage === "open";
    const following =
      cardsNow.slice(start + 1).find(open) ?? cardsNow.find(open);
    (
      draftTrigger(stream.current) ??
      mailLabel.current ??
      following?.querySelector<HTMLElement>('[tabindex="-1"]') ??
      leftCol.current
    )?.focus();
  });
  const pickRow = (id: string) => {
    // A mail's card has to be on the page before it comes into view.
    flushSync(() => {
      mail.pick(id);
    });
    pick(id);
  };
  const left = async (
    item: HomeItem,
    outcome: CardOutcome | undefined,
    words: string,
    action?: MailAction
  ) => {
    const back = outcome === undefined && outcomes.has(item.id);
    const from = action?.focusFrom;
    if (outcome !== undefined && from && ownsFocus(from)) {
      advanceFocus.current = { from, id: item.id };
    }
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
            if (isMail(item)) {
              mail.toggle(item.id, true);
            }
          },
        },
      });
    } else if (back) {
      toast.dismiss(toastId);
    }
    await onOutcome(item, outcome, words, action?.bundled);
    if (back && isMail(item)) {
      if (from) {
        if (!ownsFocus(from)) {
          return;
        }
        advanceFocus.current = { from, id: item.id };
      }
      mail.toggle(item.id, true);
    }
  };
  const look = useLookAgain(read.feed.brief?.making === true);
  const still = useReducedMotion();
  const muteFull =
    (read.feed.brief?.muteRuleCount ?? 0) >=
    homePreferencesLimits.maxRulesPerList;
  const notLoaded = read.notRead
    .map((part) => notLoadedText(part, i18n))
    .filter((text) => text !== undefined);
  const { teammate } = read.feed;
  const approvals = teammate?.proposals.length ?? 0;
  const replies = useRef<HTMLDivElement>(null);
  const empty = cards.length === 0 && approvals === 0 && notLoaded.length === 0;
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
    const box = stream.current;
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
                approvals={approvals}
                brief={read.feed.brief}
                complete={notLoaded.length === 0}
                looking={look.looking}
                name={name}
                onLookAgain={() => {
                  look.lookAgain();
                }}
                open={openWaitingItems(read.feed).filter(
                  ({ id }) => !outcomes.has(id)
                )}
              />
              <ReviewRow teammate={teammate} replies={replies} />
              {rows.length === 0 ? null : (
                <HomeList
                  all={all}
                  listRef={listRef}
                  onPick={pickRow}
                  rows={rows}
                  selected={mail.litFor(selected)}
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
            <div ref={stream} {...stylex.props(homeStyles.cards)}>
              {notLoaded.length === 0 ? null : (
                <Alert variant="warning">
                  <AlertDescription>{notLoaded.join(" ")}</AlertDescription>
                </Alert>
              )}
              {teammate && (
                <div
                  ref={replies}
                  tabIndex={-1}
                  {...stylex.props(homeStyles.stream)}
                >
                  {teammate.proposals.map((proposal) => (
                    <Approval
                      key={proposal.digest}
                      proposal={proposal}
                      display={teammate.display}
                    />
                  ))}
                </div>
              )}
              {cards.length > 0 && (
                <ul aria-label={t`Cards`} {...stylex.props(homeStyles.stream)}>
                  {mail.onPage.flatMap((item) => [
                    item === mail.shown && mail.total > 1 ? (
                      <MailBar
                        key="mail"
                        label={mailLabel}
                        onStep={(by) => {
                          mail.step(by);
                        }}
                        place={mail.place}
                        total={mail.total}
                      />
                    ) : null,
                    item === mail.shown && bundle !== undefined ? (
                      <DraftBundle
                        key="drafts"
                        first={item}
                        flash={item.id === flash}
                        title={bundle.title}
                      >
                        {bundle.drafts.map((draft) => (
                          <CollapsibleSection
                            key={draft.id}
                            open={!outcomes.has(draft.id)}
                          >
                            <HomeCard
                              directory={read.directory}
                              disclosure={{
                                open: bundle.expanded === draft.id,
                                onChange: (open) => {
                                  mail.toggle(draft.id, open);
                                },
                              }}
                              flash={false}
                              item={draft}
                              muteFull={muteFull}
                              onOutcome={left}
                              outcome={undefined}
                              reply={mail.replyOf(draft)}
                            />
                          </CollapsibleSection>
                        ))}
                      </DraftBundle>
                    ) : (
                      <HomeCard
                        directory={read.directory}
                        flash={item.id === flash}
                        regroupFocus={
                          item === mail.shown ? regroupFocus : undefined
                        }
                        item={item}
                        key={item.id}
                        muteFull={muteFull}
                        onHold={onHold}
                        onOutcome={left}
                        outcome={outcomes.get(item.id)}
                        pile={item === mail.shown ? mail.total - 1 : 0}
                        reply={isMail(item) ? mail.replyOf(item) : undefined}
                        stage={stageOf(item, stages.get(item.id))}
                      />
                    ),
                  ])}
                </ul>
              )}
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
      <TuneButton onOpen={tune} />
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
