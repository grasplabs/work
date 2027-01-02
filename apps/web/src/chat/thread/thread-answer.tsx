import type { ChatPartial } from "@grasp-os/shared/chat";
import type { ChatBuilt } from "@grasp-os/shared/chat-plans";
import { Button } from "@grasp-os/ui/components/button";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import {
  Message,
  MessageAction,
  MessageActions,
  MessageAfter,
  MessageContent,
  MessageResponse,
  useMessageComing,
} from "@grasp-os/ui/components/message";
import type { MessageStatus } from "@grasp-os/ui/components/message";
import {
  CircleAlertIcon,
  Icon,
  InfoIcon,
  RefreshCwIcon,
} from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { media, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { use, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { formatDuration, formatList } from "../../format.ts";
import { useAdmin } from "../../hooks/use-admin.ts";
import { RoutineLine } from "../approvals/routine-request.tsx";
import { SecretRequestCard } from "../approvals/secret-request-card.tsx";
import { AppPlanCard } from "../cards/app-plan-card.tsx";
import type { ThreadAppPlan } from "../cards/app-plan-card.tsx";
import { ThreadPlan } from "../cards/build-progress.tsx";
import type { ThreadBuild } from "../cards/build-progress.tsx";
import { ConnectorProposalCard } from "../cards/connector-proposal-card.tsx";
import { DocumentCards } from "../cards/document-cards.tsx";
import { NameCard } from "../cards/name-card.tsx";
import { NoteCard } from "../cards/note-card.tsx";
import { ReplyCard } from "../cards/reply-card.tsx";
import { SavedMemoryLine } from "../cards/saved-memory.tsx";
import { SoulCard } from "../cards/soul-card.tsx";
import { answerStatusOf } from "../chat-states.ts";
import { ConnectAiProvider, ToAiProviders } from "../connect-ai-provider.tsx";
import { comingIn } from "../documents/coming.ts";
import { documentsIn } from "../documents/written.ts";
import { ChatNote } from "../note.tsx";
import {
  answerParts,
  groupActivity,
  helloApart,
  spokenParts,
} from "./answer-parts.ts";
import type { AnswerParts, AnswerStep, AnswerWork } from "./answer-parts.ts";
import { AnswerSteps, stepAtWork, workWaits } from "./answer-steps.tsx";
import { CutOff } from "./cut-off.tsx";
import { answerFailureMessage, endsCutOff, retryMends } from "./failure.ts";
import { useMarkdownCame } from "./markdown-came.ts";
import { OwnReaction, ReactionPicker, useReaction } from "./reactions.tsx";
import { SentAt } from "./sent-at.tsx";
import { SoulSays } from "./soul-asks.tsx";
import type { SoulAsking } from "./soul-asks.tsx";
import type { ThreadSoul } from "./soul-line.tsx";
import { workInAnswer } from "./soul-work.ts";
import type { ToldWork } from "./soul-work.ts";
import { TalkBubble, TalkContext } from "./talk-bubble.tsx";
import type { TalkActions } from "./talk-bubble.tsx";
import { talkRow } from "./talk-row-styles.ts";
import { TaskSteps } from "./task-steps.tsx";
import { latestThoughtTitle } from "./thoughts.ts";
import type { Answer, AnswerTurn } from "./thread-rows.ts";
import { useAnswerSteps, useAskedWords } from "./tool-lines.ts";
import type { StepContext } from "./tool-lines.ts";
import type { Stepped } from "./turns.ts";
import {
  citedAnswer,
  siteOf,
  webPagesOf,
  withAddresses,
} from "./web-citations.ts";
import type { CitedAnswer, FoundPages } from "./web-citations.ts";
import { Citations, WebSources } from "./web-sources.tsx";
import type { WorkState } from "./work-state.ts";
import type { WorkingNow } from "./working-words.tsx";

// An answer's row in the thread. A question's replies share one Message. The
// live narrative becomes the work log when the answer ends, with the final
// words and cards outside it.

const styles = stylex.create({
  // What stands with an answer: its steps, notes and words, the Markdown's own gap apart.
  stack: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["3"],
  },
  // An answer's foot, as #2503's: its actions, then when it was given, on one line.
  // Small throughout, as the line over the answer is.
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    // Where a finger presses, no button's target reaches into the next.
    columnGap: { default: space["1"], [media.pointerCoarse]: space["3"] },
    rowGap: space["2"],
    minHeight: size.controlSm,
  },
  // How large what can be pressed at an answer's end is.
  small: {
    "--damsko-control-sm": size.controlXs,
    "--damsko-icon-sm": "0.875rem",
  },
  // As wide as its words; no room where the answer found no pages.
  pages: { display: { default: "flex", ":empty": "none" } },
  // When an answer was given, beside its actions.
  beside: { alignSelf: "center", marginInlineStart: space["2"] },
});

/**
 * The codes that mean no model can be reached until an AI provider is
 * connected: models not set up at all, or none connected yet.
 */
const needsProvider: ReadonlySet<unknown> = new Set([
  "model.no_provider",
  "model.unconfigured",
]);

/** The failures an admin mends under AI providers: a new key, or a provider of the company's own. */
const mendedByAdmins: ReadonlySet<unknown> = new Set([
  "model.provider_key_failed",
  "model.grasp_limit_reached",
]);

/** Everything an answer is drawn from, beyond its own replies. */
interface AnswerContext extends StepContext {
  chatId: string;
  /** The Soul that answers; none where Grasp does. */
  soul: ThreadSoul | undefined;
  /** Whether the chat is with a Soul, known from its ID before the Soul is read. */
  withSoul: boolean;
  /** Hears what the Soul does in the last answer (soul-work.ts). */
  onTold: (told: ToldWork) => void;
  /** It answers the last question: what the Soul does in it is what it does now. */
  tells: boolean;
  /** Hears what the Soul does on a reply that it writes under its answer. */
  onDrafts: (words: string | undefined) => void;
  /** Nothing was asked since: its Soul's line is free for the reply it has written. */
  isNewest: boolean;
  /** Only pure thought rotates through placeholder words. */
  thinkingOnly: boolean;
  /** What the line over it says while Grasp works on it. */
  workingLabel: string;
  /** Grasp checks the drafts it wrote, past its answer. */
  checking: boolean;
  /** The last message before the turn that runs (`ChatView.ranAfter`). */
  ranAfter: number | undefined;
  /**
   * The model's request waits (its provider's rate limit, another model
   * answering instead): the line says so, not what Grasp does.
   */
  modelWaits: boolean;
  /** How long Grasp worked on each question, in milliseconds, by the ID of its first reply. */
  worked: ReadonlyMap<number, number>;
  /** Asks the last question again: offered under its answer only. */
  onRetry: (() => void) | undefined;
  /**
   * Picks the last turn up where it was cut off: offered under the answer
   * to the last question only, when it failed.
   */
  onContinue: (() => void) | undefined;
  /** The box shows how hard the model thinks, to choose a lower level. */
  thinkingControl: boolean;
  /** The chat has ended: a reaction to its answers only shows. */
  readOnly: boolean | undefined;
  /** Its thinking as a small picture, where it showed one. */
  card: ReactNode;
  build: ThreadBuild | undefined;
  /** The plan waiting for the person, by its call. */
  waiting: string | undefined;
  /** The Soul waiting for the person's yes, by the message that proposed it. */
  soulWaiting: number | undefined;
  /** The last name a Soul proposed for itself, by the result that holds it. */
  renaming: number | undefined;
  /** The draft that what the person just asked may change (`askedOver`). */
  replyAsked: string | undefined;
  /** What Build it made of each plan, by the call that proposed it. */
  built: ReadonlyMap<string, ChatBuilt>;
  /** What an App's plan cards do, in its chat; none elsewhere. */
  appPlan: ThreadAppPlan | undefined;
  /** What the chat read, under its words: the last answer's alone, once it is done. */
  sources: ReactNode;
  /** What the Soul's last answer asks the person, while it waits for them. */
  asking: SoulAsking | undefined;
}

/** What the thread gives an answer's row, which adds what is the row's own. */
export type RowContext = Omit<AnswerContext, "card" | "results" | "running">;

/** What follows a stored reply: the plan, App plan, Soul or connector cards it proposed. */
const AnswerAfter = ({
  reply,
  context,
}: {
  reply: Answer;
  context: AnswerContext;
}) => {
  const proposals = reply.tools.flatMap(({ callId }) => {
    const proposal = context.results.get(callId)?.connectorProposal;
    return proposal === undefined ? [] : [{ callId, proposal }];
  });
  const notes = reply.tools.flatMap(({ callId }) => {
    const note = context.results.get(callId)?.note;
    return note === undefined ? [] : [{ callId, note }];
  });
  const renames = reply.tools.flatMap(({ callId }) => {
    const result = context.results.get(callId);
    return result?.rename === undefined || result.id !== context.renaming
      ? []
      : [{ callId, rename: result.rename }];
  });
  const { appPlan } = reply;
  // Its place is there before its card is (`proposing`), which then stands at
  // once where its words were.
  if (
    reply.proposing === undefined &&
    reply.proposingSoul === undefined &&
    reply.secretRequest === undefined &&
    reply.planned === undefined &&
    reply.soul === undefined &&
    appPlan === undefined &&
    proposals.length === 0 &&
    notes.length === 0 &&
    renames.length === 0
  ) {
    return null;
  }
  return (
    <MessageAfter>
      {reply.secretRequest === undefined ? null : (
        <SecretRequestCard
          key={reply.secretRequest.callId}
          chatId={context.chatId}
          request={reply.secretRequest}
        />
      )}
      {appPlan === undefined ? null : (
        <AppPlanCard actions={context.appPlan} plan={appPlan} />
      )}
      {proposals.map(({ callId, proposal }) => (
        <ConnectorProposalCard
          chatId={context.chatId}
          key={callId}
          proposal={proposal}
        />
      ))}
      {notes.map(({ callId, note }) => (
        <NoteCard key={callId} note={note} />
      ))}
      {renames.map(({ callId, rename }) => (
        <NameCard key={callId} proposal={rename} />
      ))}
      {reply.planned === undefined ? null : (
        <ThreadPlan
          build={context.build}
          built={context.built.get(reply.planned.callId)}
          chatId={context.chatId}
          needs={context.results.get(reply.planned.callId)?.planNeeds}
          plan={reply.planned}
          waiting={context.waiting === reply.planned.callId}
        />
      )}
      {reply.soul === undefined ? null : (
        <SoulCard
          chatId={context.chatId}
          messageId={reply.id}
          soul={reply.soul}
          waiting={context.soulWaiting === reply.id}
        />
      )}
    </MessageAfter>
  );
};

/**
 * How long the model thought for an answer, all its replies' together and
 * the one being written so far; none for one that didn't think.
 */
const thoughtMsOf = (
  replies: readonly Answer[],
  partial: ChatPartial | null
): number | undefined => {
  const times = [
    ...replies.map(({ reasoning }) => reasoning?.ms),
    partial?.thinkingMs,
  ].filter((ms) => typeof ms === "number");
  return times.length === 0
    ? undefined
    : times.reduce((total, ms) => total + ms, 0);
};

/** How an answer ended, when it did not simply finish: cut off, or with no provider to call. */
interface Ending {
  cutOff: boolean;
  /** The reply cut off thought first: a lower level of thinking leaves it more room. */
  thought: boolean;
  /** No AI provider to call: the way to connect one, never an error. */
  providerMissing: boolean;
  /** One of the organization's admins can mend it under AI providers: the way there. */
  toProviders: boolean;
}

/** Under an answer that did not simply finish: why, and the way on. */
const AnswerEnding = ({
  ending,
  thinkingControl,
  retry,
}: {
  ending: Ending;
  /** The box shows how hard the model thinks (`AnswerContext.thinkingControl`). */
  thinkingControl: boolean;
  /** Asks the question again, once a provider is connected. */
  retry: (() => void) | undefined;
}) => (
  <>
    {ending.cutOff ? (
      <ChatNote icon={InfoIcon}>
        {ending.thought && thinkingControl ? (
          <Trans>
            The answer reached its length limit. A lower thinking level leaves
            more room.
          </Trans>
        ) : (
          <Trans>The answer reached its length limit.</Trans>
        )}
      </ChatNote>
    ) : null}
    {ending.providerMissing ? <ConnectAiProvider retry={retry} /> : null}
  </>
);

/** What a Soul said before what it says last, its hello a message of its own. */
const saidBefore = (
  spoken: readonly string[],
  hello: string | undefined
): string[] => [
  ...spoken.flatMap((words) => {
    const apart = helloApart(words, true);
    return apart.hello === undefined ? [words] : [apart.hello, apart.rest];
  }),
  ...(hello === undefined ? [] : [hello]),
];

/** What an answer holds under its one line: its words, how it ended, and what its steps saved. */
const AnswerBody = ({
  turn,
  context,
  ending,
  status,
  cited,
  spoken,
  found,
  documents,
  coming,
  actions,
}: {
  /** What a Soul said on the way to this answer, each in a bubble of its own. */
  spoken: readonly string[];
  /** What can be done with it beside its bubble, in a chat with a Soul; none elsewhere. */
  actions: TalkActions | undefined;
  cited: CitedAnswer;
  /** The pages its web searches found, which a document it wrote may cite too. */
  found: FoundPages;
  /** The documents the answer wrote, already matched to their own calls. */
  documents: ReturnType<typeof documentsIn>;
  /** Those it is writing now. */
  coming: ReturnType<typeof comingIn>;
  turn: AnswerTurn;
  context: AnswerContext;
  ending: Ending;
  status: MessageStatus;
}) => {
  const { replies, partial } = turn;
  const stepped: Stepped[] = partial === null ? replies : [...replies, partial];
  // Until Markdown can draw the numbers, the words without them: their source never shows.
  const text = useMarkdownCame(cited.citations.size > 0)
    ? cited.text
    : cited.words;
  const { hello, rest } = helloApart(text, actions !== undefined);
  const before = saidBefore(spoken, hello);
  const words = (
    // Its words are all there once it writes a document, which would wait for more of them.
    <MessageResponse
      streaming={partial !== null && partial.documents === undefined}
    >
      {rest}
    </MessageResponse>
  );
  const { asking } = context;
  // oxlint-disable-next-line react/hook-use-state -- as it was when it came: whether the person saw it begin
  const [sawIt] = useState(turn.live);
  const asked = turn.live ? undefined : replies.at(-1)?.asked;
  const says =
    actions !== undefined && (text !== "" || asked !== undefined) ? (
      <SoulSays
        asked={asked}
        asking={asking}
        text={cited.words}
        words={text === "" ? null : words}
      />
    ) : null;
  return (
    <div {...stylex.props(styles.stack)}>
      {context.card}
      {/* One response carries the stopped announcement, even before any words. */}
      {text === "" && status === "stopped" ? words : null}
      {actions === undefined || (says === null && before.length === 0)
        ? null
        : [...before, undefined].map((earlier, at) => {
            // The one it says now, or said last: any before it stay as they were.
            const last = earlier === undefined;
            return last && says === null ? null : (
              <TalkBubble
                actions={last ? actions : { copyText: "", live: actions.live }}
                key={at}
                speaker={
                  at === 0 && context.soul !== undefined ? (
                    <span {...stylex.props(visuallyHidden)}>
                      {context.soul.name}
                    </span>
                  ) : null
                }
              >
                {last ? (
                  says
                ) : (
                  <SoulSays
                    asked={undefined}
                    asking={undefined}
                    text={earlier}
                    words={
                      <MessageResponse earlier streaming={false}>
                        {earlier}
                      </MessageResponse>
                    }
                  />
                )}
              </TalkBubble>
            );
          })}
      {actions === undefined && text !== "" ? words : null}
      {/* What comes with it, each once the last word is out. */}
      {ending.cutOff || ending.providerMissing ? (
        <MessageAfter>
          <AnswerEnding
            ending={ending}
            retry={context.onRetry}
            thinkingControl={context.thinkingControl}
          />
        </MessageAfter>
      ) : null}
      {/* What it saved to memory on the way, under its words: they come first. */}
      {stepped.flatMap((reply) =>
        reply.tools.flatMap(({ callId }) => {
          const saved = context.results.get(callId)?.saved;
          return saved === undefined
            ? []
            : [
                <MessageAfter key={callId}>
                  <SavedMemoryLine saved={saved} />
                </MessageAfter>,
              ];
        })
      )}
      {/* What the person said to a routine it proposed. */}
      {stepped.flatMap((reply) =>
        reply.tools.flatMap(({ callId }) => {
          const answer = context.results.get(callId)?.routine;
          return answer === undefined
            ? []
            : [
                <MessageAfter key={callId}>
                  <RoutineLine answer={answer} />
                </MessageAfter>,
              ];
        })
      )}
      {/* The reply it wrote to a mail pasted here, under its words: not before the last, or they push it down.
          One written again left its place further up, so it is here at once: gone meanwhile, the page
          jumped, and the draft and Send in sight were another mail's. */}
      {stepped.flatMap((step) =>
        step.tools.flatMap(({ callId }) => {
          const reply = context.results.get(callId)?.reply;
          return reply === undefined || (turn.live && turn.rewrites !== true)
            ? []
            : [
                <MessageAfter key={callId}>
                  <ReplyCard
                    asked={reply.draftId === context.replyAsked}
                    onWorks={
                      sawIt && context.isNewest && turn.rewrites !== true
                        ? context.onDrafts
                        : undefined
                    }
                    reply={reply}
                    soul={context.soul}
                  />
                </MessageAfter>,
              ];
        })
      )}
      {replies.map((reply) => (
        <AnswerAfter context={context} key={reply.id} reply={reply} />
      ))}
      {documents.length + coming.length === 0 ? null : (
        <MessageAfter>
          <DocumentCards coming={coming} documents={documents} found={found} />
        </MessageAfter>
      )}
    </div>
  );
};

/**
 * The reply is the turn's last word: it said something and called for nothing
 * that would bring another (an empty `done` reply without calls was sent back
 * to go on). It is saved a moment before the turn is
 * said to be over, and a working line kept until then stood over the answer it
 * had waited for. Never one from before the turn (`ranAfter`): once its person
 * allowed what it asked for, Grasp goes on under its own last answer.
 */
const isLastWord = (reply: Answer | undefined, ranAfter = 0): boolean =>
  reply !== undefined &&
  reply.id > ranAfter &&
  (reply.end !== "done" || (reply.calls !== true && reply.text.trim() !== ""));

/** The reply being written still thinks: its thoughts come, nothing else yet. */
const stillThinks = (partial: ChatPartial | null): boolean =>
  partial !== null &&
  partial.reasoning.trim() !== "" &&
  partial.text.trim() === "" &&
  partial.code.length === 0 &&
  partial.tools.length === 0;

/** A thought shorter than this leaves no line of its own over the words. */
const briefThoughtMs = 5000;

/**
 * Steps and notes always have their line. Thoughts alone have one only where
 * they took long, so an answer that begins with no line over it gets none as
 * it ends, nor after a reload.
 */
const hasWorkSummary = (
  work: readonly AnswerWork[],
  thoughtMs: number | undefined
): boolean =>
  work.some((each) => each.kind !== "thought") ||
  (thoughtMs ?? 0) >= briefThoughtMs;

/** Round the display only. Keep the seconds on multi-minute turns. */
const workTime = (durationMs: number) => {
  const seconds = Math.max(1, Math.round(durationMs / 1000));
  return [
    Math.floor(seconds / 86_400) * 86_400,
    (Math.floor(seconds / 3600) % 24) * 3600,
    (Math.floor(seconds / 60) % 60) * 60,
    seconds % 60,
  ]
    .filter((amount) => amount > 0)
    .map((amount) => formatDuration(amount * 1000))
    .join(" ");
};

const useWorkSummary = () => {
  const { t } = useLingui();
  return (
    work: readonly AnswerWork[],
    workedMs: number | undefined,
    thoughtMs: number | undefined
  ) => {
    const worked = work.some((each) => each.kind !== "thought");
    // A thought's time is its own, so its line stays as it is once the words
    // under it are written.
    const durationMs = worked ? (workedMs ?? thoughtMs) : thoughtMs;
    if (durationMs === undefined) {
      return worked
        ? t`Worked`
        : t({ message: "Thought", context: "the model thought first" });
    }
    const time = worked
      ? workTime(durationMs)
      : formatDuration(Math.max(1, Math.round(durationMs / 1000)) * 1000);
    return worked ? t`Worked for ${time}` : t`Thought for ${time}`;
  };
};

/** An answer's work, and what Grasp does on it now, while it does anything its words don't say. */
interface WorkingOn {
  work: readonly AnswerWork[];
  line: string;
  working: WorkingNow | undefined;
  showSummary: boolean;
}

/** Whether Grasp only thinks, or hasn't begun; not while it shows its thinking in its card. */
export const onlyThinks = (
  doing: WorkState | undefined,
  inBrain: boolean
): boolean => (doing === undefined || doing === "thinking") && !inBrain;

/** The sites of the pages its last reply's web searches found, each once. */
const sitesFound = ({ replies, results }: AnswerTurn): string[] => [
  ...new Set(
    [...webPagesOf(replies.slice(-1), results).pages.values()].map(siteOf)
  ),
];

/** That Grasp reads the pages it just found, by the first of their sites. */
const useReadingLine = (): ((sites: readonly string[]) => string) => {
  const { t } = useLingui();
  return (sites) => {
    const [first = "", second = "", ...others] = sites;
    const count = others.length;
    if (count === 0) {
      const sources = formatList(sites);
      return t({
        message: `Reading ${sources}`,
        comment:
          "Grasp reads the web pages it just found, before it answers; {sources} is one website, or two as a list: nato.int and nos.nl.",
      });
    }
    return t({
      message: plural(count, {
        one: `Reading ${first}, ${second} and # more`,
        other: `Reading ${first}, ${second} and # more`,
      }),
      comment:
        "Grasp reads the web pages it just found, before it answers; {first} and {second} are websites, such as nato.int, and # is how many more websites there are.",
    });
  };
};

/**
 * What the line says while Grasp works: the step, check or wait it is at;
 * else the web pages it just found (`reading`); else the model's title for
 * its thought; else that it thinks.
 */
const workingNow = (
  work: readonly AnswerWork[],
  context: AnswerContext,
  reading: string | undefined
): WorkingNow => {
  const step = stepAtWork(work);
  if (step !== undefined) {
    const { active, now } = step;
    return { words: now ?? active, says: true, oneLine: now !== undefined };
  }
  if (context.checking || context.modelWaits) {
    return { words: context.workingLabel, says: true };
  }
  if (reading !== undefined) {
    return { words: reading, says: true, oneLine: true };
  }
  return {
    words: context.workingLabel,
    says: !context.thinkingOnly,
    title: context.thinkingOnly ? latestThoughtTitle(work) : undefined,
  };
};

/**
 * What an answer's one line says: how long Grasp worked on the question, or
 * "Thought for 6s" where it only thought, with what it thought, did and
 * asked inside. While Grasp works, what it does now: the
 * step at work, or that it thinks, checks or waits on its model. While its
 * words arrive, they say it themselves.
 */
const useWorkOf = (): ((
  turn: AnswerTurn,
  context: AnswerContext,
  /** Each reply's steps, the one being written last (`useAnswerSteps`). */
  steps: readonly AnswerStep[][],
  thinking: boolean,
  notes: AnswerParts["notes"]
) => WorkingOn) => {
  const askedWords = useAskedWords();
  const summary = useWorkSummary();
  const readingLine = useReadingLine();
  return (turn, context, steps, thinking, notes) => {
    const { replies, partial, live } = turn;
    // Each reply's work as it happened: what it thought, its steps, what it asked.
    const rounds = [
      ...replies.map((reply) => ({
        text: reply.text,
        thought: reply.reasoning?.text ?? "",
        // A Soul's stand in its bubble.
        asked: context.withSoul ? undefined : reply.asked,
      })),
      ...(partial === null
        ? []
        : [
            {
              text: partial.text,
              thought: partial.reasoning,
              asked: undefined,
            },
          ]),
    ];
    const work: AnswerWork[] = rounds.flatMap(
      ({ text, thought, asked }, at) => [
        ...(thought.trim() === ""
          ? []
          : [
              {
                kind: "thought" as const,
                text: thought,
                streaming: partial !== null && at === rounds.length - 1,
              },
            ]),
        ...(text.trim() === ""
          ? []
          : [{ kind: "note" as const, text, inBody: !notes.has(at) }]),
        ...(steps[at] ?? []).map((step) => ({ kind: "step" as const, step })),
        ...(asked === undefined
          ? []
          : [{ kind: "asked" as const, words: askedWords(asked) }]),
      ]
    );
    const firstId = replies[0]?.id;
    const thoughtMs = thoughtMsOf(replies, partial);
    const workedMs =
      firstId === undefined ? undefined : context.worked.get(firstId);
    const saidLast =
      partial === null && isLastWord(replies.at(-1), context.ranAfter);
    // Grasp works with nothing else to show for it: it thinks, checks,
    // waits on its model, or is between two replies. A document it writes has its words below.
    const busy =
      stepAtWork(work) !== undefined ||
      (live &&
        (stillThinks(partial) ||
          partial?.documents !== undefined ||
          context.checking ||
          context.modelWaits ||
          (!saidLast && (thinking || partial === null))));
    const activity = groupActivity(work);
    const sites = sitesFound(turn);
    return {
      work: activity,
      showSummary: hasWorkSummary(activity, thoughtMs),
      line: summary(activity, workedMs, thoughtMs),
      working:
        busy && !workWaits(work)
          ? workingNow(
              work,
              context,
              // Once it writes a document, it has read them.
              sites.length === 0 || partial?.documents !== undefined
                ? undefined
                : readingLine(sites)
            )
          : undefined,
    };
  };
};

/** Where an answer stands: its words so far, its last reply, and how it ended. */
const answerStateOf = (
  { replies, live }: AnswerTurn,
  shows: boolean,
  admin: boolean
) => {
  const last = replies.at(-1);
  const end = live ? undefined : last?.end;
  const failed = end === "failed";
  const providerMissing = failed && needsProvider.has(last?.failure);
  const ending: Ending = {
    cutOff: end === "cut_off",
    thought: last?.reasoning !== undefined,
    providerMissing,
    // The organization's admins get the way to check or replace the key; anyone else, who to ask.
    toProviders: failed && admin && mendedByAdmins.has(last?.failure),
  };
  return {
    last,
    ending,
    status: answerStatusOf({
      live,
      // Before anything shows, the working line says what Grasp does.
      shows:
        shows ||
        replies.some(
          ({ soul, planned, appPlan }) =>
            soul !== undefined || planned !== undefined || appPlan !== undefined
        ),
      end,
      providerMissing,
    }),
  };
};

/**
 * An answer's foot: its actions, then when it was given, on one line; with no words to act on (its turn asked the
 * person instead, or it failed), nothing. The actions always show, quiet, as ChatGPT's do; the
 * time beside them comes while the message is hovered or holds the focus
 * (MessageFooter). They are there from the start, while it is written too:
 * the Message keeps them unseen and out of reach until the answer is done,
 * so the end moves nothing.
 */
const AnswerFoot = ({
  at,
  copyText,
  retry,
  live,
  readOnly,
  reaction: { answer, value, react },
  children,
}: Required<Omit<TalkActions, "retry">> & {
  retry: TalkActions["retry"];
  at: string | undefined;
  /** What stands beside its actions: the web pages it stands on. */
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const picker = useRef<HTMLButtonElement>(null);
  return copyText === "" ? null : (
    <div {...stylex.props(styles.small, styles.foot)}>
      <MessageActions aria-label={t`Answer actions`}>
        <CopyButton aria-label={t`Copy the answer`} value={copyText} />
        {readOnly ? null : (
          <ReactionPicker
            onPick={(reaction) => {
              void react(reaction);
            }}
            ref={picker}
            value={value}
          />
        )}
        {retry === undefined ? null : (
          <MessageAction aria-label={t`Ask again`} onClick={retry}>
            <Icon icon={RefreshCwIcon} />
          </MessageAction>
        )}
      </MessageActions>
      {children}
      {/* After what can be pressed, which it never moves as it comes. */}
      {live ? null : (
        <OwnReaction
          key={answer}
          onRemove={
            readOnly
              ? undefined
              : () => {
                  picker.current?.focus();
                  void react(null);
                }
          }
          value={value}
        />
      )}
      {/* Level with the actions, in the middle of their line. */}
      {at === undefined ? null : <SentAt at={at} style={styles.beside} />}
    </div>
  );
};

/**
 * Why an answer failed, under it: cut off, with Continue, where its words
 * would only say to try again; else why, with a Try again that picks the
 * turn up once the person did what the words say, where trying again may
 * mend it (never under a decline, or a chat past the model's window).
 * Neither where the turn can't be picked up (`onContinue`).
 */
const AnswerFailure = ({
  failure,
  toProviders,
  onContinue,
}: {
  failure: unknown;
  toProviders: boolean;
  onContinue: (() => void) | undefined;
}) => {
  const { t, i18n } = useLingui();
  if (onContinue !== undefined && endsCutOff(failure)) {
    return <CutOff onContinue={onContinue} />;
  }
  const again =
    onContinue === undefined || !retryMends(failure) ? null : (
      <Button onClick={onContinue} size="sm" variant="outline">
        <Trans>Try again</Trans>
      </Button>
    );
  return (
    <ChatNote
      action={
        toProviders ? (
          <>
            {again}
            <ToAiProviders />
          </>
        ) : (
          again
        )
      }
      icon={CircleAlertIcon}
      problem
    >
      {toProviders && failure === "model.provider_key_failed"
        ? t`Your company's AI key was refused.`
        : answerFailureMessage(failure, i18n)}
    </ChatNote>
  );
};

/**
 * Tells the thread what the Soul does in this answer, from inside its Message,
 * which knows when its last word is out. Before the page is painted: its line
 * and the words that take its place are never seen together.
 */
const TellsWork = ({
  row,
  working,
  context: { withSoul, tells: isAnswering, onTold },
}: {
  row: string;
  working: WorkingNow | undefined;
  context: Pick<AnswerContext, "withSoul" | "tells" | "onTold">;
}) => {
  const tells = withSoul && isAnswering;
  const { t } = useLingui();
  const work = workInAnswer({
    coming: useMessageComing(),
    // The model's title for its thought is for the eye alone (working-words.tsx).
    working: working?.title ?? working?.words,
    writing: t`Writing`,
  });
  const tell = useEffectEvent(onTold);
  useLayoutEffect(() => {
    if (tells) {
      tell({ row, work });
    }
  }, [row, work, tells]);
  return null;
};

const hasAnswerContent = (
  written: boolean,
  documents: number,
  checking: boolean,
  stepsByReply: readonly (readonly AnswerStep[])[]
): boolean =>
  written ||
  documents > 0 ||
  checking ||
  stepsByReply.some((steps) => steps.length > 0);

/** Whether `AnswerSteps` shows its summary: always in Grasp's own chat, and in a Soul's when something waits or failed. */
const showsWorkSummary = (
  showSummary: boolean,
  talks: boolean,
  work: readonly AnswerWork[]
): boolean =>
  showSummary &&
  (!talks ||
    workWaits(work) ||
    work.some(
      (each) =>
        each.kind === "step" &&
        (each.step.status === "failed" ||
          each.step.calls.some((call) => call.status === "failed"))
    ));

/** What it does now, where a line of its own says that. */
const elsewhereOf = (
  { withSoul }: AnswerContext,
  working: WorkingNow | undefined
): string | undefined => (withSoul ? working?.words : undefined);

const partsOf = (
  { live }: AnswerTurn,
  replies: Parameters<typeof answerParts>[0],
  { tools, results }: AnswerContext,
  talks: boolean
) =>
  talks
    ? spokenParts(replies)
    : { ...answerParts(replies, live, tools, results), spoken: [] };

/** One answer of Grasp's: what it thought, its steps, its words, and what came of them, as one Message. */
export const AnswerRow = ({
  turn,
  context,
}: {
  turn: AnswerTurn;
  context: AnswerContext;
}) => {
  const admin = useAdmin();
  const answerSteps = useAnswerSteps();
  const workOf = useWorkOf();
  const { replies, results, partial } = turn;
  const stepped = partial === null ? replies : [...replies, partial];
  const writing = stepped.map(
    (_, at) => partial !== null && at === stepped.length - 1
  );
  const stepsByReply = answerSteps(stepped, writing, context);
  const talks = use(TalkContext) !== undefined;
  const { notes, body, copyText, spoken } = partsOf(
    turn,
    stepped,
    context,
    talks
  );
  const documents = documentsIn(replies, results);
  const coming = comingIn({ ...turn, ranAfter: context.ranAfter });
  const found = webPagesOf(replies, results);
  const cited = citedAnswer(body, found, turn.live);
  const written = copyText !== "";
  const { last, ending, status } = answerStateOf(
    turn,
    hasAnswerContent(
      written,
      documents.length + coming.length,
      context.checking,
      stepsByReply
    ),
    admin
  );
  const reaction = useReaction(context.chatId, last);
  const { onContinue } = context;
  const thinking = status === "thinking";
  const { work, line, working, showSummary } = workOf(
    turn,
    context,
    stepsByReply,
    thinking,
    notes
  );
  const actions = {
    copyText: status === "error" ? "" : withAddresses(copyText, found.ids),
    live: turn.live,
    readOnly: context.readOnly === true,
    reaction,
    retry: context.onRetry,
  };
  const pages = turn.live ? null : (
    <WebSources citations={cited.citations} pages={found.pages} />
  );
  return (
    <Message
      aria-label={context.soul?.name ?? "Grasp"}
      // Also where it is first seen at a step, before it says anything.
      awaited={turn.live && !written}
      status={status}
      style={talks && talkRow.room}
    >
      <TellsWork context={context} row={turn.id} working={working} />
      <MessageContent>
        <TaskSteps live={turn.live} results={turn.results} />
        <AnswerSteps
          // Its own line says it, for the eye (soul-line.tsx).
          elsewhere={elsewhereOf(context, working)}
          // A Soul says what it did in its own words, as anyone in a chat;
          // what waits for the person or failed still shows.
          showSummary={showsWorkSummary(showSummary, talks, work)}
          live={turn.live}
          ownLine={context.withSoul}
          line={line}
          working={working}
          sourceNames={context.sourceNames}
          work={work}
        />
        {thinking ? null : (
          <Citations value={cited.citations}>
            <AnswerBody
              actions={talks ? actions : undefined}
              cited={cited}
              context={context}
              found={found}
              spoken={spoken}
              documents={documents}
              coming={coming}
              ending={ending}
              status={status}
              turn={turn}
            />
          </Citations>
        )}
        {status === "error" ? (
          <AnswerFailure
            failure={last?.failure}
            toProviders={ending.toProviders}
            onContinue={onContinue}
          />
        ) : null}
        {written && status !== "error" ? context.sources : null}
        {turn.forYou === undefined ? null : (
          <MessageAfter>{turn.forYou}</MessageAfter>
        )}
        {talks && actions.copyText !== "" ? (
          <div {...stylex.props(styles.small, styles.pages)}>{pages}</div>
        ) : null}
        {talks ? null : (
          <AnswerFoot at={last?.at} {...actions}>
            {pages}
          </AnswerFoot>
        )}
      </MessageContent>
    </Message>
  );
};
