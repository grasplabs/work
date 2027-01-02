import { waitingOf } from "@grasp-os/shared/chat";
import type { ChatWaits } from "@grasp-os/shared/chat";
import type { ChatHeldStep } from "@grasp-os/shared/chat-held";
import type { Public as Soul } from "@grasp-os/shared/teammates";
import { Bubble, BubbleContent } from "@grasp-os/ui/components/bubble";
import { Button } from "@grasp-os/ui/components/button";
import { MessageSkeleton } from "@grasp-os/ui/components/message";
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@grasp-os/ui/components/message-scroller";
import { messageScrollerVars } from "@grasp-os/ui/components/message-scroller.stylex";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, RefreshCwIcon } from "@grasp-os/ui/lib/icons";
import { focusRing, visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useMatch, useNavigate } from "@tanstack/react-router";
import {
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ComponentProps, ReactNode, RefObject } from "react";

import { appIdeaOf, appIdeas } from "../apps/app-ideas.ts";
import type { AppIdea } from "../apps/app-ideas.ts";
import { notLoadedText } from "../core/load-from-core.tsx";
import { failureText } from "../errors/error-words.ts";
import { panelFoot } from "../frame/panels/open-margin.stylex.ts";
import { useMediaQuery } from "../hooks/use-media-query.ts";
import { setActiveChat, showPageChat } from "./active-chat.ts";
import type { ChatSlot } from "./active-chat.ts";
import { useWaitingForYou } from "./approvals/waiting-for-you.tsx";
import { BuildsFailure, workOf } from "./builds.tsx";
import type { ThreadAppPlan } from "./cards/app-plan-card.tsx";
import { openPlan, usePlanOpen } from "./cards/app-plan.ts";
import { pendingCard } from "./cards/make-card.tsx";
import type { ChatScope } from "./chat-scope.ts";
import { useChatScope } from "./chat-scope.ts";
import { soulSays } from "./chat-soul.ts";
import type { AnswerUnderWay, HeldStatus } from "./chat-states.ts";
import { newAppSlot, slotOf } from "./chat-subject.ts";
import { useFollowedChat, useOlder } from "./chat-watch.ts";
import { AskOrCompose } from "./composer/asked-questions.tsx";
import { boxOff, lacksModel } from "./composer/composer.tsx";
import { draftAt } from "./composer/drafts.ts";
import { showsThinking } from "./composer/model-picker.tsx";
import { unavailableText } from "./composer/models-unavailable.tsx";
import { isUnsent, taken, useQuestions } from "./composer/pending-question.ts";
import type {
  PendingQuestion,
  UnsentQuestion,
} from "./composer/pending-question.ts";
import { quoteOf, withQuote } from "./composer/quote.ts";
import { BoundBadge, useSubjectBar } from "./composer/subject-bar.tsx";
import { useBoxDraft } from "./composer/use-ask.ts";
import { askedAbout } from "./documents/about-file.tsx";
import type { AboutFile } from "./documents/about-file.tsx";
import { FailureLine } from "./failure-line.tsx";
import type { ChatView } from "./follow-chat.ts";
import { askOfferOf } from "./global-chat.tsx";
import type { GlobalChat } from "./global-chat.tsx";
import { ownGround } from "./over-log.tsx";
import { reading, readingStyles, threadTop } from "./reading.stylex.ts";
import { SoulReady } from "./soul-ready.tsx";
import {
  useAsksFirst,
  useFirstQuestion,
  useGreeting,
  useHello,
  useSoulStart,
} from "./soul-start.ts";
import { StarterTip, useStarterReason } from "./starter-tip.tsx";
import type { SoulAsking } from "./thread/soul-asks.tsx";
import type { ThreadSoul } from "./thread/soul-line.tsx";
import { ChatSources } from "./thread/sources.tsx";
import type { ChatThread as ChatThreadType } from "./thread/thread.tsx";
import { useMarkRead } from "./unread.ts";
import { useStephenIn } from "./with-stephen.ts";

// One chat's conversation and the box to ask in under it, as the chat
// beside a page (chat-panel.tsx) and a chat's own page (chat-page.tsx)
// both show it: the thread, its last answer folding what the chat read
// under its words, with what waits on the person under that answer (the
// writes held for them, the connections and packages asked for), or
// nothing before anything is asked; and the box, or the agent's questions
// in its place.

const PHONE = media.maxSm;

const styles = stylex.create({
  grow: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  // Over the box, as far in as the thread's rows put their words
  // (MessageScrollerItem), and clear of its line (chat/thread/soul-line.tsx).
  greeting: {
    boxSizing: "border-box",
    flexShrink: 0,
    minHeight: "100%",
    paddingInline: space["4"],
    // All of a long talk can be read clear of a bar over it.
    paddingBlock: `${threadTop.room} calc(${messageScrollerVars.foot} + ${space["12"]})`,
  },
  // One message under the other, as in a talk.
  hello: { display: "flex", flexDirection: "column", gap: space["2"] },
  // From the top down, and at its end as soon as there is more than fits.
  standing: {
    display: "flex",
    flexDirection: "column-reverse",
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
  },
  centre: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    alignItems: "center",
    gap: space["3"],
    paddingBlock: space["8"],
    // On a phone what it stands in has no sides of its own.
    paddingInline: { default: null, [PHONE]: space["4"] },
  },
  // Over an open document the card it stands in gives it its place.
  footerOver: {
    paddingInline: space["2"],
    paddingBlockEnd: space["2"],
  },
  ideas: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-end",
    minWidth: 0,
    gap: space["2"],
    margin: 0,
    padding: 0,
    borderWidth: 0,
    marginBlockEnd: space["2"],
  },
  idea: {
    pointerEvents: "auto",
    maxWidth: "100%",
    minHeight: size.controlSm,
    paddingInline: space["3"],
    paddingBlock: `calc((${size.controlSm} - ${font.textSmLine}) / 2)`,
    // Only a line round it: a grey one read as something the Soul said.
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.input,
    borderRadius: radius.full,
    backgroundColor: colors.background,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    overflowWrap: "anywhere",
    color: {
      default: colors.bodyForeground,
      ":hover:not([aria-disabled=true]):not(:disabled)": {
        default: null,
        [media.hover]: colors.foreground,
      },
      ":focus-visible:not([aria-disabled=true]):not(:disabled)":
        colors.foreground,
    },
    cursor: {
      default: "pointer",
      ":is([aria-disabled=true], :disabled)": "default",
    },
    opacity: {
      default: null,
      ":is([aria-disabled=true], :disabled)": size.opacityDisabled,
    },
    transitionProperty: "color",
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  stack: { display: "grid", gap: space["2"] },
  // The box at the chat's foot, and what stands with it: as far in from
  // the panel's sides and foot as the page's words are (#2503's), or,
  // docked beside the page, as far from the gutter's seam as from the
  // window's end and foot (the panels' `panelFoot`). On a phone, 12px from
  // the window's sides and 8px from its foot.
  footer: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    gap: space["1"],
    paddingInline: { default: panelFoot.room, [PHONE]: space["3"] },
    paddingBlockEnd: { default: space["4"], [PHONE]: space["2"] },
  },
  // In the chat's column (`chatColumn`) the box stands in as far as the
  // thread's rows put their words (MessageScrollerItem's own space4): its
  // edges are the edges of the answers' words and of the person's
  // questions. On a phone it stands 12px from the window's sides, a little
  // wider than those words.
  footerInColumn: {
    paddingInline: { default: space["4"], [PHONE]: space["3"] },
  },
  // In the box's place: the label of what an ended setup was about keeps
  // its own width.
  ended: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["1"],
    padding: space["3"],
  },
  // The box as wide as the foot it stands in, as #2503's: full screen and
  // on a chat's page, its column's width, never the box's own most.
  box: { maxWidth: "none" },
});

// The log fills the canvas. Only its content and the foot below it
// share a reading width.
export const chatColumn = stylex.create({
  canvas: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  // The thread's rows run up to the box; a suggestion over it stands clear.
  foot: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    gap: space["2"],
  },
  column: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    width: "100%",
    maxWidth: reading.width,
    marginInline: "auto",
    paddingBlockStart: space["2"],
    // On a phone what stands in it brings its own inset, as on a chat's page.
    paddingInline: { default: space["4"], [PHONE]: 0 },
  },
});

// The conversation, with its Markdown and code highlighting, loads once a
// chat is shown: most pages show the chat idle.
type ThreadComponent = typeof ChatThreadType;

const loadThread = async (): Promise<{ default: ThreadComponent }> => {
  const { ChatThread: thread } = await import("./thread/thread.tsx");
  return { default: thread };
};

const LazyThread = lazy(loadThread);

/** The conversation's code, once loaded ahead: drawn with no wait at all. */
let loadedThread: ThreadComponent | undefined;

/**
 * Loads the conversation's code ahead, where a question is about to open
 * a chat (Chat's start): the question then shows the moment its chat's
 * page does, not after the code arrives, nor after the moment React holds
 * a loading state it showed.
 */
export const preloadThread = async (): Promise<void> => {
  const { default: thread } = await loadThread();
  loadedThread = thread;
};

/** The conversation in the code it began with: that loaded ahead meanwhile never draws it anew. */
const Thread = (props: ComponentProps<ThreadComponent>) => {
  // oxlint-disable-next-line react/hook-use-state -- fixed as it is first drawn, never set
  const [ChatThread] = useState(() => loadedThread ?? LazyThread);
  return <ChatThread {...props} />;
};

/** The chat loading, in the thread's place: the shape of a question and its answer. */
const Loading = ({ compact }: { compact: boolean }) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.grow)}>
      <MessageScrollerProvider loading>
        <MessageScroller>
          <MessageScrollerViewport aria-label={t`Messages`}>
            <MessageScrollerContent
              style={(!compact && readingStyles.column) satisfies LayoutStyle}
            >
              <div {...stylex.props(readingStyles.topRoom)} />
              <MessageScrollerItem>
                <div {...stylex.props(styles.stack)}>
                  <MessageSkeleton align="end" />
                  <MessageSkeleton />
                </div>
              </MessageScrollerItem>
            </MessageScrollerContent>
          </MessageScrollerViewport>
        </MessageScroller>
      </MessageScrollerProvider>
    </div>
  );
};

/**
 * Whether the chat offers Continue now: its last turn cut off, none under
 * way, and no question on its way, which goes first.
 */
const continuesNow = (
  { cutOff, running }: Pick<ChatView, "cutOff" | "running">,
  pending: unknown
): boolean => cutOff && !running && pending === undefined;

/** Why the chat's last question stopped short, in the page's words for its code, with its reference. */
const stopSaid = ({ stopped }: Pick<ChatView, "stopped">): string | null =>
  stopped === null ? null : failureText(stopped, "own");

/** How a held step's change stands (`heldStepsOf`). */
const heldStatusOf = ({ calls }: ChatHeldStep): HeldStatus => {
  if (calls.some(({ state }) => state === "waiting")) {
    return "waiting";
  }
  return calls.some(({ state }) => state === "sending") ? "running" : "done";
};

/** The tool whose call sleeps until its person answers, by the kind it waits as. */
const askingTools = { webSearch: "webSearch", routine: "proposeRoutine" };

/**
 * The step that holds a change for the person (`ChatHeldStep`), or asks them
 * something (`askingTools`: its last call, with no result yet), by its
 * call's ID, as the change stands in connect's record: waiting for them
 * while a call of it does, being sent while one is, else decided. The
 * card says how each call was decided.
 */
const heldStepsOf = (
  waits: ChatWaits | undefined,
  messages: ChatView["messages"]
): ReadonlyMap<string, HeldStatus> =>
  new Map(
    (waits?.waiting ?? []).flatMap((each): [string, HeldStatus][] => {
      if (each.kind === "step") {
        return [[each.item.step, heldStatusOf(each.item)]];
      }
      if (each.kind !== "webSearch" && each.kind !== "routine") {
        return [];
      }
      const tool = askingTools[each.kind];
      const call = messages
        .flatMap((message) =>
          message.role === "assistant" ? message.tools : []
        )
        .findLast((made) => made.tool === tool);
      return call === undefined ? [] : [[call.callId, "waiting"]];
    })
  );

/**
 * Whether a change waits for the person's decision (`ChatHeldStep`): a
 * call of the step that holds it waits, not one already being sent.
 */
const changeWaitsIn = (waits: ChatWaits | undefined): boolean => {
  if (
    waits?.waiting.some(
      ({ kind }) => kind === "webSearch" || kind === "routine"
    ) === true
  ) {
    return true;
  }
  const steps = waits === undefined ? undefined : waitingOf(waits, "step");
  return (
    steps !== undefined &&
    "found" in steps &&
    steps.found.some(({ calls }) =>
      calls.some(({ state }) => state === "waiting")
    )
  );
};

/**
 * Whether no change waits for the person, as far as the page knows: the
 * step that holds one read (`waits`, none until core first sends it, and
 * not refused), and nothing in it waiting (`changeWaitsIn`). Core refuses
 * a new question until a change that waits is decided.
 */
const nothingWaits = ({ waits }: Pick<ChatView, "waits">): boolean =>
  waits !== undefined &&
  "found" in waitingOf(waits, "step") &&
  "found" in waitingOf(waits, "webSearch") &&
  "found" in waitingOf(waits, "routine") &&
  !changeWaitsIn(waits);

/**
 * The chat's answer while it hasn't ended, which its box offers Stop for:
 * Grasp works on it (`running`), or its run waits on the person's decision
 * on a change (`changeWaitsIn`), waiting, not working. A stop ends it
 * either way, and the answer's end declines the change; a message sent
 * meanwhile queues.
 */
const answerUnderWay = (
  view: Pick<ChatView, "running" | "waits">
): AnswerUnderWay | undefined => {
  if (view.running) {
    return "working";
  }
  return changeWaitsIn(view.waits) ? "waiting" : undefined;
};

/**
 * Whether the question a stop cut short can be asked again now: once no
 * turn is under way, and nothing waits (`nothingWaits`), whatever stopped
 * the turn.
 */
const asksAgain = (view: Pick<ChatView, "running" | "waits">): boolean =>
  !view.running && nothingWaits(view);

/** `retry`, the answer's Ask again, while nothing waits (`nothingWaits`). */
const whileAsked = (
  view: Pick<ChatView, "waits">,
  retry: () => void
): (() => void) | undefined => (nothingWaits(view) ? retry : undefined);

/**
 * Whether the chat needs the model or thinking picker in an empty box: a
 * failed model call, or a cut-off answer whose thinking can be lowered.
 */
const needsModelPicker = (chat: GlobalChat): boolean => {
  if (
    chat.modelsUnavailable !== undefined ||
    chat.view.stopped?.code.startsWith("model.") === true
  ) {
    return true;
  }
  const last = chat.view.messages.findLast(
    (message) => message.role === "assistant"
  );
  if (last?.end === "failed" && last.failure !== undefined) {
    return true;
  }
  return (
    last?.end === "cut_off" &&
    last.reasoning !== undefined &&
    showsThinking(chat.composer)
  );
};

/**
 * Whether the box offers a model picker: every regular chat once something is
 * typed, and any chat (including a Soul's) while recovering from a failed
 * model call or a cut-off answer whose thinking level can be lowered.
 */
const modelsIn = (
  chat: GlobalChat
): { showModel: boolean; onModel?: undefined } => {
  const recover = needsModelPicker(chat);
  return chat.soulId === undefined || recover
    ? { showModel: recover }
    : { showModel: false, onModel: undefined };
};

/** Whether the chat's box shows how hard its model thinks (`showsThinking`). */
const thinkingShownIn = (chat: GlobalChat): boolean =>
  showsThinking({ ...chat.composer, ...modelsIn(chat) });

/** What waits for the chat's person (`useWaitingForYou`), as the chat's thread draws it. */
const useForYou = ({
  chatId,
  view,
  ask,
  sourceNames,
}: GlobalChat): ReactNode => {
  const { t } = useLingui();
  return useWaitingForYou({
    // Before the chat is made nothing waits, so nothing is ever sent for it.
    chatId: chatId ?? "",
    // Approved, the work the agent stopped for goes on, in a turn the
    // person's own message starts: the thread says why it did.
    onApproved: () => {
      if (!view.running) {
        void ask(t`The packages are approved. Carry on.`);
      }
    },
    // A held App write confirmed: the agent reads how it ended and goes
    // on, in a turn the person's own message starts, as for approved
    // packages: the decision itself reaches it as a note (GRA-2224). A
    // held connection write needs none: the chat goes on by itself in a
    // turn that hears what became of it.
    onConfirmed: () => {
      if (!view.running) {
        void ask(t`Confirmed. Carry on.`);
      }
    },
    running: view.running,
    sourceNames,
    waits: view.waits,
  });
};

/**
 * Puts words picked in an answer over the question in the box, in the
 * place of any there before, the person's own words kept, and takes them
 * there; none while there is no AI to ask.
 */
const quotesInto = (
  { composer, asked }: GlobalChat,
  focusBox: () => void
): ((quote: string) => void) | undefined =>
  boxOff(composer.models, composer.model)
    ? undefined
    : (quote) => {
        const { text } = draftAt(composer.draftKey);
        composer.onText(withQuote(quoteOf(text).words, quote));
        // The box shows, over questions that wait too, then takes the cursor.
        asked();
        requestAnimationFrame(focusBox);
      };

/**
 * Opens this chat's plan full size on the page it is reviewed on, whose own
 * chat is in slot `at`, this chat beside it: `go` leads there from
 * another page, as the chat's own.
 */
const reviewOn = (
  { chatId, slot, roomBeside }: GlobalChat,
  at: ChatSlot,
  go: () => void
): void => {
  openPlan(at, roomBeside);
  if (slot !== at) {
    setActiveChat(chatId, at);
    // On that page already, the dock turns to it here.
    showPageChat(at);
    go();
  }
};

/**
 * What the thread's plan cards do in an App's chat (`ChatPlan`), with
 * whether its plan is open over the App's preview; nothing elsewhere.
 */
const useThreadPlan = (chat: GlobalChat): { appPlan?: ThreadAppPlan } => {
  const { plan, view, composer } = chat;
  const navigate = useNavigate();
  const at =
    plan === undefined ? undefined : slotOf({ kind: "app", id: plan.appId });
  const open = usePlanOpen(at);
  return plan === undefined || at === undefined
    ? {}
    : {
        appPlan: {
          open,
          onReview: () => {
            reviewOn(chat, at, () => {
              void navigate({
                to: "/apps/$app",
                params: { app: plan.appId },
                // Where its builders change it, beside this chat.
                search: { env: "draft" },
              });
            });
          },
          onApprove: async () => await plan.approve(),
          standing: plan.standing,
          ready: !view.running && !composer.busy,
        },
      };
};

/**
 * Why the turn failed or stopped, for the end of the thread; null when
 * neither, as the thread gives any element a row, even one that draws nothing.
 */
const turnFailureOf = (
  { failure, view }: GlobalChat,
  stopped: string | null,
  retry: (() => void) | undefined
): ReactNode =>
  failure === undefined && stopped === null ? null : (
    <div {...stylex.props(styles.stack)}>
      <FailureLine>{failure}</FailureLine>
      <FailureLine>{stopped ?? undefined}</FailureLine>
      {/* A question stopped before the first answer can be asked again
          here when it cannot be continued. */}
      {stopped !== null && asksAgain(view) && retry !== undefined ? (
        <div>
          <Button
            // It goes as the question runs again: the box takes the focus.
            onClick={retry}
            size="sm"
            variant="outline"
          >
            <Icon icon={RefreshCwIcon} />
            <Trans>Try again</Trans>
          </Button>
        </div>
      ) : null}
    </div>
  );

/**
 * What the person asked here that core has no copy of yet, drawn at once:
 * the question on its way, and those core didn't take, with what each can
 * do; and one of them, if there is any (`asked`). One whose answer was lost
 * may have reached core all the same, whose copy then stands in its place.
 */
const useOwnAsked = (
  { chatId, view, composer, asked, notSent: can }: GlobalChat,
  focusBox: () => void
) => {
  const { t } = useLingui();
  const { gone } = useFollowedChat(chatId);
  const own = useQuestions(chatId).filter(
    (question) => !taken(question, view.messages, view.queued)
  );
  const pending = own.findLast((question) => !isUnsent(question));
  // The line goes as it is pressed: the person is taken to the box, over
  // questions that wait for them too.
  const toBox = (): void => {
    asked();
    requestAnimationFrame(focusBox);
  };
  return {
    pending,
    notSent: {
      questions: own.filter(isUnsent),
      // One sent again keeps its place among them; a new one goes before
      // them, where core's copy of it will stand.
      before:
        pending?.again === true
          ? own.slice(0, own.indexOf(pending)).filter(isUnsent).length
          : 0,
      busy: composer.busy ? t`Sending a message…` : undefined,
      // Nothing goes to a chat core has no more.
      onRetry:
        gone === true
          ? undefined
          : (question: UnsentQuestion) => {
              if (can.onRetry(question)) {
                toBox();
              }
            },
      onEdit: (question: UnsentQuestion) => {
        can.onEdit(question);
        toBox();
      },
    },
    asked: own[0],
  };
};

/** What the Soul `name` says before anybody else does, one bubble under the other; `children`, what comes under them. */
const Opens = ({
  name,
  says,
  children,
}: {
  name: string;
  says: readonly string[];
  children?: ReactNode;
}) => (
  <div {...stylex.props(styles.hello, soulSays)}>
    <span {...stylex.props(visuallyHidden)}>{name}</span>
    {says.map((words, nth) => (
      <Bubble key={nth} variant="tinted">
        <BubbleContent>{words}</BubbleContent>
      </Bubble>
    ))}
    {children}
  </div>
);

/** What the Soul the chat is with says before the person's first question; its `job`, once that is known. */
export const Hello = ({
  soul: { name },
  job,
}: {
  soul: ThreadSoul;
  job?: string | null | undefined;
}) => <Opens name={name} says={useGreeting()(name, job)} />;

/** The same over a thread, which doesn't wait for its job. */
const SoulHello = ({ soul }: { soul: Soul }) => (
  <Hello job={useSoulStart(soul)?.job} soul={soul} />
);

/** What a Soul with no set work yet said and asked, over the answer it got. */
const SoulAsked = ({ soul: { name } }: { soul: Soul }) => (
  <Opens name={name} says={[useHello()(name), useFirstQuestion()]} />
);

/** What stands over the thread with `soul`: a chat it opened by asking keeps that, whatever work it has since. */
const SoulOver = ({
  soul,
  binding,
}: {
  soul: Soul;
  binding: ChatView["binding"];
}) => {
  const asksNow = useAsksFirst(soul);
  const asked = binding === undefined ? asksNow : binding.askedFirst === true;
  return asked ? <SoulAsked soul={soul} /> : <SoulHello soul={soul} />;
};

/**
 * Who says the same over what was asked, once it is known that the thread
 * starts there: core has sent the chat, or it starts with what was just asked
 * here. Only a chat's first question says what it is about.
 */
const greetingOver = (
  { view, empty, soul }: GlobalChat,
  pending: PendingQuestion | undefined,
  stephen: ThreadSoul | undefined
): ReactNode => {
  const there =
    view.loaded || empty || pending?.told.about !== undefined
      ? soul
      : undefined;
  if (there !== undefined) {
    return <SoulOver binding={view.binding} soul={there} />;
  }
  return stephen === undefined ? undefined : <Hello soul={stephen} />;
};

/** What stands over the box before the chat has a thread. */
export const Standing = ({
  compact = false,
  children,
}: {
  compact?: boolean;
  children: ReactNode;
}) => (
  <div {...stylex.props(styles.standing)}>
    <div {...stylex.props(styles.greeting, !compact && readingStyles.column)}>
      {children}
    </div>
  </div>
);

/** The chat's foot, in its column, for a box of its own. */
export const Foot = ({ children }: { children: ReactNode }) => (
  <div {...stylex.props(chatColumn.foot, readingStyles.column)}>
    <div
      data-in-column=""
      data-slot="chat-footer"
      {...stylex.props(styles.footer, styles.footerInColumn)}
    >
      {children}
    </div>
  </div>
);

/**
 * What the Soul the chat is with waits for: asked in its bubble, not in the
 * box's place, which stays for other words, and has the cursor once core took
 * them (only while focus stayed in that bubble or nowhere, the chat is still
 * shown, and not on a touch screen, where it would bring up the keyboard).
 */
const useSoulAsking = (
  { chatId, asking, ask, composer, soul, soulId }: GlobalChat,
  pending: PendingQuestion | undefined,
  focusBox: () => void,
  seen: boolean
): SoulAsking | undefined => {
  const touch = useMediaQuery("(pointer: coarse)");
  const [sending, setSending] = useState<string>();
  const shown = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    shown.current = seen ? chatId : undefined;
    return () => {
      shown.current = undefined;
    };
  }, [chatId, seen]);
  const answering = sending !== undefined && sending === asking?.callId;
  return asking === undefined ||
    soulId === undefined ||
    pending?.state === "sent"
    ? undefined
    : {
        asked: asking,
        name: soul?.name,
        // Its own send holds choices read-only in Questionnaire rather than
        // disabling them, so focus stays on the choice if sending fails.
        canSend:
          !lacksModel(composer.model) &&
          (answering || (!composer.busy && pending === undefined)),
        onSend: async (text, bubble) => {
          const { callId } = asking;
          const sentIn = chatId;
          setSending(callId);
          const sent = await ask(text).finally(() => {
            setSending((current) => (current === callId ? undefined : current));
          });
          const focused = document.activeElement;
          const inBubble = bubble?.contains(focused) === true;
          const nowhere = focused === null || focused === document.body;
          if (
            sent &&
            !touch &&
            sentIn !== undefined &&
            shown.current === sentIn &&
            bubble?.isConnected === true &&
            (inBubble || nowhere)
          ) {
            focusBox();
          }
          return sent;
        },
      };
};

/** How `soul` starts, all at once: nothing until what it is for is known. */
const SoulOpening = ({ soul }: { soul: Soul }) => {
  const start = useSoulStart(soul);
  return start === undefined ? null : <Hello job={start.job} soul={soul} />;
};

// Load the form controls only when a Soul asks with them.
const FirstQuestionCard = lazy(async () => {
  const { FirstQuestionCard: card } = await import("./first-question-card.tsx");
  return { default: card };
});

/** How a Soul with no set work yet starts: hello, and what it asks its person. */
const SoulAsks = ({
  soul: { name },
  chat: { ask, composer },
  focusBox,
}: {
  soul: Soul;
  chat: GlobalChat;
  focusBox: () => void;
}) => {
  const touch = useMediaQuery("(pointer: coarse)");
  return (
    <Opens name={name} says={[useHello()(name)]}>
      <Suspense>
        <FirstQuestionCard
          canSend={!composer.busy && !lacksModel(composer.model)}
          name={name}
          onAnswer={async (words) => {
            // As from the box: it stands in the thread at once, and stays
            // there to be sent again where it didn't go. The question goes
            // with what was pressed, so the box has the cursor next, but not
            // on a touch screen, where it would bring up the keyboard.
            const sent = await ask(words, [], [], "box");
            const focused = document.activeElement;
            if (!touch && (focused === null || focused === document.body)) {
              focusBox();
            }
            return sent;
          }}
        />
      </Suspense>
    </Opens>
  );
};

/** A chat nothing is asked in yet. */
const NothingAsked = ({
  chat,
  compact,
  focusBox,
}: {
  chat: GlobalChat;
  compact: boolean;
  focusBox: () => void;
}) => {
  const { soul } = chat;
  const asks = useAsksFirst(soul);
  if (soul === undefined) {
    return <Standing compact={compact}>{null}</Standing>;
  }
  return (
    <Standing compact={compact}>
      {asks ? (
        <SoulAsks chat={chat} focusBox={focusBox} soul={soul} />
      ) : (
        <SoulOpening soul={soul} />
      )}
    </Standing>
  );
};

/**
 * The conversation, or what to ask before there is one; `focusBox` takes
 * the person to the box. One chat a mount: its caller keys it by chat, so
 * each chat opens afresh.
 */
export const ChatConversation = ({
  chat,
  compact,
  focusBox,
  seen,
  renderOver,
}: {
  chat: GlobalChat;
  /** Narrow, beside the page: the thread's own reading column is left out. */
  compact: boolean;
  focusBox: () => void;
  /**
   * Whether it is in front of the person: on a chat's page, and in the
   * dock while it is open, never while it is closed. Only then is it read
   * (unread.ts).
   */
  seen: boolean;
  /** The chat going on over a document of its own that is open (chat-over-document.tsx). */
  renderOver?: ComponentProps<ThreadComponent>["renderOver"];
}) => {
  const { i18n } = useLingui();
  const {
    chatId,
    finding,
    view,
    failure,
    empty,
    askAgain,
    sendNow,
    continueTurn,
    composer,
    sourceNames,
    soul,
    soulId,
  } = chat;
  const opening = useMarkRead(chatId, view, seen);
  // Its earlier messages, read as the person scrolls back to them.
  const older = useOlder(chatId);
  const { pending, notSent, asked } = useOwnAsked(chat, focusBox);
  const asking = useSoulAsking(chat, pending, focusBox, seen);
  const stephen = useStephenIn(chatId);
  // What waits for the person: its state here, whichever row of the thread
  // draws it (its last answer, or after it), so a move keeps every press.
  const forYou = useForYou(chat);
  // What its App plan cards do, in an App's chat.
  const threadPlan = useThreadPlan(chat);
  const navigate = useNavigate();
  // A subject's chat, while core finds it, or why it gave none.
  if (finding.searching || finding.failure !== undefined) {
    return finding.failure === undefined ? (
      <Loading compact={compact} />
    ) : (
      <div {...stylex.props(styles.centre)}>
        <FailureLine>{notLoadedText(finding.failure, i18n)}</FailureLine>
        <Button
          onClick={() => {
            finding.retry();
          }}
          size="sm"
          variant="outline"
        >
          <Icon icon={RefreshCwIcon} />
          <Trans>Try again</Trans>
        </Button>
      </div>
    );
  }
  if (chatId === undefined || (empty && asked === undefined)) {
    // Before anything is asked the chat is empty: the box at its foot is
    // enough, under the greeting of the Soul it is with, if it is.
    return <NothingAsked chat={chat} compact={compact} focusBox={focusBox} />;
  }
  const ended = chat.summary?.make?.kind === "agent";
  const lastQuestion = ended
    ? undefined
    : view.messages.findLast((message) => message.role === "user");
  const said = stopSaid(view);
  const stopped = view.cutOff ? null : said;
  const retry =
    lastQuestion === undefined
      ? undefined
      : () => {
          focusBox();
          void askAgain(chatId, lastQuestion);
        };
  const actions = ended
    ? { onRetry: undefined, readOnly: true }
    : {
        onRetry: retry === undefined ? undefined : whileAsked(view, retry),
        onContinue: continuesNow(view, pending)
          ? () => {
              focusBox();
              void continueTurn(chatId);
            }
          : undefined,
        onSendNow: () => {
          void sendNow(chatId);
        },
        build: {
          model: composer.model,
          ...(composer.credential === undefined
            ? {}
            : { credential: composer.credential }),
          effort: composer.effort,
          onChangePlan: focusBox,
          onReview: () => {
            reviewOn(chat, newAppSlot, () => {
              void navigate({ to: "/apps/new", search: { chat: chatId } });
            });
          },
        },
        ...threadPlan,
        forYou,
        onQuote: quotesInto(chat, focusBox),
      };
  return (
    <Suspense fallback={<Loading compact={compact} />}>
      <Thread
        chatId={chatId}
        soul={soul ?? stephen}
        soulId={soulId}
        compact={compact}
        loaded={view.loaded || failure !== undefined || asked !== undefined}
        messages={view.messages}
        openedUnread={opening.unread}
        unreadOpen={opening.unreadOpen}
        older={older}
        asking={asking}
        pending={pending}
        notSent={notSent}
        {...actions}
        cutOffWhy={said ?? undefined}
        thinkingControl={thinkingShownIn(chat)}
        partial={view.partial}
        queued={view.queued}
        checking={view.checking}
        modelWait={view.waiting}
        running={view.running}
        ranAfter={view.ranAfter}
        sources={
          <ChatSources names={sourceNames} sources={view.provenance.sources} />
        }
        sourceNames={sourceNames}
        held={heldStepsOf(view.waits, view.messages)}
        changeWaits={changeWaitsIn(view.waits)}
        greeting={greetingOver(chat, pending, stephen)}
        renderOver={renderOver}
        tools={view.tools}
        reading={view.reading}
      >
        {turnFailureOf(chat, stopped, retry)}
      </Thread>
    </Suspense>
  );
};

const AppIdeas = ({
  reason,
  loading,
  onPick,
}: {
  reason: string | undefined;
  loading: boolean;
  onPick: (text: string) => void;
}) => {
  const { t, i18n } = useLingui();
  const navigate = useNavigate();
  const key = useMatch({ from: "/_shell/apps/new", shouldThrow: false })?.search
    .idea;
  // Wait for the model list so a link can't fill a box that turns out
  // to be off. Consume it once. Clearing a suggestion or reopening the panel
  // must not fill it again, and an existing edited draft wins.
  const start = useEffectEvent((idea: AppIdea) => {
    if (reason === undefined) {
      onPick(i18n._(idea.idea));
    }
    void navigate({ to: "/apps/new", search: {}, replace: true });
  });
  useEffect(() => {
    const idea = appIdeaOf(key);
    if (!loading && idea !== undefined) {
      start(idea);
    }
  }, [key, loading]);
  return (
    <fieldset {...stylex.props(styles.ideas)}>
      <legend {...stylex.props(visuallyHidden)}>{t`Start from an idea`}</legend>
      {appIdeas.map((idea) => (
        <StarterTip reason={reason} key={idea.key}>
          <button
            type="button"
            onClick={
              reason === undefined
                ? () => {
                    onPick(i18n._(idea.idea));
                  }
                : undefined
            }
            {...stylex.props(styles.idea, focusRing)}
          >
            {i18n._(idea.title)}
          </button>
        </StarterTip>
      ))}
    </fieldset>
  );
};

/** Where the cursor goes in the chat: its box's text. */
export const boxOf = (
  body: HTMLElement | null
): HTMLElement | null | undefined =>
  body?.querySelector<HTMLElement>('[role="textbox"]');

interface FooterProps {
  chat: GlobalChat;
  listening: boolean;
  inColumn?: boolean;
  /** Over an open document: a card, its questions about that while `about` stands. */
  over?: { about: AboutFile | undefined } | undefined;
}

/** What the box is called, and what it says while it is empty. */
const usePlaceholder = ({
  words,
  view,
  soul,
  chatId,
}: GlobalChat): {
  /** What the box is called. */
  label: string;
  placeholder: string;
} => {
  const { t } = useLingui();
  const stephen = useStephenIn(chatId);
  // Under a plan that waits for the person, the box is where to change it.
  if (pendingCard(view.messages, view.running) !== undefined) {
    const change = t`Change something about the plan`;
    return { label: words.title, placeholder: change };
  }
  const who = soul ?? stephen;
  if (who === undefined) {
    return { label: words.title, placeholder: words.placeholder };
  }
  const { name } = who;
  const placeholder = t`Message ${name}…`;
  return { label: placeholder, placeholder };
};

/** Whether nothing is asked yet where a new App starts. */
const startsAppIn = ({ slot, chatId }: GlobalChat): boolean =>
  slot === newAppSlot && chatId === undefined;

/** What the box is called, how it stands, and what its questions are about: a document open under it, or nothing in particular. */
const useAsksAbout = (
  chat: GlobalChat,
  onSend: (question: string) => void,
  over: FooterProps["over"]
) => {
  const { t } = useLingui();
  const own = usePlaceholder(chat);
  const about = over?.about;
  if (about === undefined) {
    return { ...own, card: over !== undefined, onSend };
  }
  const { name, reference, older } = about;
  // A change is made to the newest, whichever version is read.
  const words = older
    ? t`Message about the newest version of “${name}”`
    : t`Message about “${name}”`;
  return {
    label: words,
    placeholder: words,
    card: true,
    about,
    onSend: (question: string) => {
      onSend(askedAbout(question, reference));
    },
  };
};

/** The place of the box, and of what stands with it. */
const BoxFoot = ({
  inColumn,
  over,
  ref,
  children,
}: Pick<FooterProps, "inColumn" | "over"> & {
  ref?: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) => (
  <div
    // The box the chat's own move in and out of full screen glides on its
    // own (chat-layout.ts `expandChat`, styles.css), and in the column the
    // box Chat's start asked in glides to (`chat-ask`). The one over an open
    // document glides nowhere.
    data-slot={over === undefined ? "chat-footer" : undefined}
    data-in-column={inColumn === true ? "" : undefined}
    ref={ref}
    {...stylex.props(
      styles.footer,
      inColumn === true && styles.footerInColumn,
      over && styles.footerOver
    )}
  >
    {children}
  </div>
);

const ActiveFooter = ({
  chat,
  listening,
  inColumn,
  over,
  scope: { bound, viewing },
}: FooterProps & { scope: ChatScope }) => {
  const { t } = useLingui();
  const { builds, chatId, view, asking, ask, modelsUnavailable, retry, box } =
    chat;
  const composer = useBoxDraft(chat.composer);
  const asks = useAsksAbout(chat, composer.onSend, over);
  // Only an untouched idea in this box can be replaced by another.
  const [picked, setPicked] = useState<{ box: number; text: string }>();
  const canPick =
    composer.text.trim() === "" ||
    (picked?.box === box && picked.text === composer.text);
  const startsApp = startsAppIn(chat);
  const work = workOf(builds);
  const offer = askOfferOf(chat);
  const unavailable = unavailableText(modelsUnavailable);
  const reason = useStarterReason(
    modelsUnavailable,
    composer.models === undefined,
    composer.busy
  );
  const answer = answerUnderWay(view);
  // When the running turn began: its question's time.
  const turnSince = view.running
    ? view.messages.findLast(({ role }) => role === "user")?.at
    : undefined;

  const foot = useRef<HTMLDivElement>(null);
  const bar = useSubjectBar({
    bound,
    // The label goes with its button: the cursor is back in the box.
    viewing:
      viewing === undefined
        ? undefined
        : {
            ...viewing,
            onStop: () => {
              viewing.onStop();
              boxOf(foot.current)?.focus();
            },
          },
    work,
    chatId,
    since: turnSince,
  });
  return (
    <BoxFoot inColumn={inColumn} over={over} ref={foot}>
      <BuildsFailure read={builds} />
      {over === undefined ? (
        <SoulReady
          running={view.running}
          soul={chat.soul}
          soulId={chat.soulId}
        />
      ) : null}
      {startsApp ? (
        <AppIdeas
          loading={composer.models === undefined}
          reason={
            reason ??
            (canPick ? undefined : t`Clear your draft to use an example.`)
          }
          onPick={(text) => {
            setPicked({ box, text });
            composer.onText(text);
          }}
        />
      ) : null}
      <AskOrCompose
        {...composer}
        {...asks}
        onText={(text) => {
          setPicked(undefined);
          composer.onText(text);
        }}
        {...(offer === undefined ? {} : { offer })}
        reveal={chat.asks}
        personalUnavailable={modelsUnavailable?.why === "personal"}
        {...(unavailable === undefined ? {} : { unavailable })}
        onRetry={retry}
        {...(bar === undefined || over !== undefined ? {} : { subject: bar })}
        // A Soul asks in its bubble (`useSoulAsking`).
        asking={chat.soulId === undefined ? asking : undefined}
        dictates={listening}
        style={styles.box}
        onAnswer={async (text) => await ask(text)}
        // The box's editor takes its words as it starts, so another chat's
        // draft (whose mentions may differ in the same words) starts it
        // afresh; the chat a question made from this draft keeps it, and
        // its cursor.
        key={box}
        {...(answer === undefined ? {} : { answer })}
        unlit={chat.soul !== undefined}
        {...modelsIn(chat)}
      />
    </BoxFoot>
  );
};

/**
 * The box to ask in, or the agent's questions in its place; dictating only
 * while the chat is seen (`listening`); `inColumn` in the chat's column
 * (`chatColumn`), as wide as its thread's words. A setup that has ended
 * says so instead.
 */
export const ChatFooter = (props: FooterProps) => {
  const { chat, inColumn, over } = props;
  const scope = useChatScope(chat);
  if (scope.bound?.kind === "agent") {
    return (
      <BoxFoot inColumn={inColumn} over={over}>
        <div {...stylex.props(styles.ended, ownGround)}>
          <BoundBadge bound={scope.bound} chatId={chat.chatId} />
          <Text size="sm">
            <Trans>This setup has ended. Open a new chat.</Trans>
          </Text>
        </div>
      </BoxFoot>
    );
  }
  return <ActiveFooter {...props} scope={scope} />;
};
