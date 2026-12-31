import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Markdown } from "@grasp-os/ui/components/markdown";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@grasp-os/ui/components/popover";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import type { ActionStatus } from "@grasp-os/ui/hooks/use-action";
import { ArrowLeftIcon, Icon, ListChecksIcon } from "@grasp-os/ui/lib/icons";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { PlanChanged } from "../chat/cards/app-plan-card.tsx";
import { latestPlanIn, planComment } from "../chat/cards/app-plan.ts";
import type { NewAppPlan } from "../chat/cards/app-plan.ts";
import { useUnmetNeeds } from "../chat/cards/build-progress.tsx";
import { PlanParts, planTitle } from "../chat/cards/plan-card.tsx";
import { openChat } from "../chat/chat-layout.ts";
import { FailureLine } from "../chat/failure-line.tsx";
import { useGlobalChat } from "../chat/global-chat.tsx";
import { AnswerLinks } from "../chat/thread/answer-words.tsx";
import { PartNotLoaded } from "../frame/part-not-loaded.tsx";

// An App's plan, full size over its page (chat/cards/app-plan.ts), while the
// person reviews it: a new App's over the New app page, a change's over the
// App's preview. Back to the page, and the plan's title. It is built or
// approved in the chat beside it, on its card (chat/cards/plan-card.tsx,
// chat/cards/app-plan-card.tsx). The plan is the newest the chat's agent wrote,
// so it follows each revision as it comes. Words picked in it open a comment on
// them, sent to the same chat with the words quoted, for the agent to
// revise the plan by.

const styles = stylex.create({
  view: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
    backgroundColor: colors.background,
  },
  bar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
    paddingBlock: space["2"],
    paddingInline: space["4"],
    borderBottomWidth: size.hairline,
    borderBottomStyle: "solid",
    borderBottomColor: colors.border,
  },
  back: { flexShrink: 0 },
  name: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  nameWords: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  scroll: {
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
  },
  column: {
    position: "relative",
    display: "grid",
    gap: space["6"],
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "44rem",
    marginInline: "auto",
    paddingBlock: space["10"],
    paddingInline: space["6"],
  },
  // Where the picked words end: what the comment stands against.
  anchor: {
    position: "absolute",
    width: 0,
    height: 0,
    pointerEvents: "none",
  },
  at: (top: number, left: number) => ({ top, left }),
  comment: { display: "grid", gap: space["3"] },
  send: { justifySelf: "end" },
});

/** What marks the words a comment is on (`::highlight()` in styles.css). */
const markName = "plan-comment";

/** The words picked in the plan, and where they end in its column. */
interface Picked {
  range: Range;
  quote: string;
  top: number;
  left: number;
}

/**
 * The words the person picked inside `column`, if any, and where they end
 * there: none for nothing picked, or a pick reaching outside it.
 */
const pickedIn = (column: HTMLElement): Picked | undefined => {
  const selection = window.getSelection();
  if (
    selection === null ||
    selection.isCollapsed ||
    selection.rangeCount === 0
  ) {
    return undefined;
  }
  const range = selection.getRangeAt(0);
  const quote = selection.toString().trim();
  if (quote === "" || !column.contains(range.commonAncestorContainer)) {
    return undefined;
  }
  const words = range.getBoundingClientRect();
  const within = column.getBoundingClientRect();
  return {
    // Its own copy: the selection's goes with the selection.
    range: range.cloneRange(),
    quote,
    top: words.bottom - within.top,
    left: words.left - within.left,
  };
};

const statusOf = (sending: boolean, failed: boolean): ActionStatus => {
  if (sending) {
    return "loading";
  }
  return failed ? "error" : "idle";
};

/**
 * A comment on the words picked in the plan: Add a comment… and Send,
 * which asks the agent to revise the plan there (`onSend`, answering
 * whether core took it). Its words stay until it did, beside `why` not.
 */
const PlanComment = ({
  picked,
  why,
  onClose,
  onSend,
}: {
  picked: Picked | undefined;
  why: string | undefined;
  onClose: () => void;
  onSend: (picked: Picked, comment: string) => Promise<boolean>;
}) => {
  const { t } = useLingui();
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  // The pick whose comment core refused, until it is changed or sent again.
  const [refused, setRefused] = useState<Picked>();
  const failed = refused !== undefined && refused === picked;
  const send = async (on: Picked): Promise<void> => {
    setSending(true);
    setRefused(undefined);
    if (await onSend(on, comment)) {
      setComment("");
    } else {
      setRefused(on);
    }
    setSending(false);
  };
  return (
    <Popover
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      open={picked !== undefined}
    >
      <PopoverAnchor asChild>
        <span
          {...stylex.props(
            styles.anchor,
            picked !== undefined && styles.at(picked.top, picked.left)
          )}
        />
      </PopoverAnchor>
      <PopoverContent align="start" side="bottom">
        <form
          aria-label={t`Comment on the plan`}
          onSubmit={(event) => {
            event.preventDefault();
            if (picked !== undefined && comment.trim() !== "" && !sending) {
              void send(picked);
            }
          }}
          {...stylex.props(styles.comment)}
        >
          <Textarea
            aria-label={t`Your comment`}
            onValueChange={(words) => {
              setComment(words);
              setRefused(undefined);
            }}
            placeholder={t`Add a comment…`}
            readOnly={sending}
            rows={2}
            submitShortcut="enter"
            value={comment}
          />
          {failed && why !== undefined ? (
            <FailureLine>{why}</FailureLine>
          ) : null}
          <Button
            disabled={comment.trim() === ""}
            size="sm"
            status={statusOf(sending, failed)}
            style={styles.send}
            type="submit"
          >
            <Trans>Send</Trans>
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
};

/**
 * A plan full size: its title, what stands under it (`lead`) and its
 * Markdown, a comment on the words picked in it (`onComment`, answering
 * whether core took it), and Back (`onBack`).
 */
const PlanCanvas = ({
  plan,
  lead,
  revising,
  onComment,
  onBack,
}: {
  /** None while there is none yet, which it says. */
  plan: { title: string; markdown: string } | undefined;
  lead: ReactNode;
  /** Whether the agent writes it again now. */
  revising: boolean;
  onComment: ((quote: string, comment: string) => Promise<boolean>) | undefined;
  onBack: () => void;
}) => {
  const { t } = useLingui();
  const { composer } = useGlobalChat();
  const column = useRef<HTMLElement>(null);
  const [picked, setPicked] = useState<Picked>();
  // Whether core takes the comment on its way: until it answers, no other
  // words are picked and Back waits, as one refused opens again on its own.
  const taking = useRef<Promise<boolean>>(undefined);
  // A pick of words, with the pointer or the keys, opens a comment on them.
  useEffect(() => {
    const element = column.current;
    const pick = (): void => {
      const now =
        element === null || taking.current !== undefined
          ? undefined
          : pickedIn(element);
      if (now !== undefined) {
        setPicked(now);
      }
    };
    const pickByKeys = (event: KeyboardEvent): void => {
      if (event.shiftKey) {
        pick();
      }
    };
    element?.addEventListener("pointerup", pick);
    element?.addEventListener("keyup", pickByKeys);
    return () => {
      element?.removeEventListener("pointerup", pick);
      element?.removeEventListener("keyup", pickByKeys);
    };
  }, []);
  // The comment's box takes the cursor, and the page's selection with it:
  // the words it is on stay marked while it is open.
  useEffect(() => {
    if (picked !== undefined && "highlights" in CSS) {
      CSS.highlights.set(markName, new Highlight(picked.range));
    }
    return () => {
      if ("highlights" in CSS) {
        CSS.highlights.delete(markName);
      }
    };
  }, [picked]);
  const goBack = async (): Promise<void> => {
    if ((await taking.current) !== false) {
      onBack();
    }
  };
  return (
    <section
      aria-label={t({
        message: "Plan",
        context: "what Grasp will build, before it builds it",
      })}
      {...stylex.props(styles.view)}
    >
      <header {...stylex.props(styles.bar)}>
        <Button
          onClick={() => {
            void goBack();
          }}
          size="sm"
          style={styles.back}
          variant="ghost"
        >
          <Icon icon={ArrowLeftIcon} />
          <Trans>Back</Trans>
        </Button>
        <span {...stylex.props(styles.name)}>
          <Icon icon={ListChecksIcon} />
          <span {...stylex.props(styles.nameWords)}>
            {plan === undefined
              ? t({
                  message: "Plan",
                  context: "what Grasp will build, before it builds it",
                })
              : plan.title}
          </span>
        </span>
      </header>
      <div {...stylex.props(styles.scroll)}>
        <article ref={column} {...stylex.props(styles.column)}>
          {plan === undefined ? (
            <Text color="muted">
              <Trans>
                There&apos;s no plan yet. Turn on Plan in the chat and say what
                the app should do.
              </Trans>
            </Text>
          ) : (
            <>
              <Heading level={1}>{plan.title}</Heading>
              {lead}
              {revising ? (
                <Text color="muted" size="sm">
                  <Trans>Grasp is revising the plan…</Trans>
                </Text>
              ) : null}
              <AnswerLinks>
                <Markdown headingLevel={2} live="off">
                  {plan.markdown}
                </Markdown>
              </AnswerLinks>
            </>
          )}
          {onComment === undefined ? null : (
            <PlanComment
              onClose={() => {
                setPicked(undefined);
              }}
              onSend={async (on, comment) => {
                taking.current = onComment(on.quote, comment);
                const took = await taking.current;
                taking.current = undefined;
                if (took) {
                  window.getSelection()?.removeAllRanges();
                }
                setPicked(took ? undefined : on);
                return took;
              }}
              picked={picked}
              why={composer.failure}
            />
          )}
        </article>
      </div>
    </section>
  );
};

/**
 * App `appId`'s plan of a change to it, over its preview: the newest its
 * chat's agent wrote, with Back (`onBack`), to its chat where there is no
 * room beside the plan.
 */
export const AppPlanView = ({
  appId,
  onBack,
}: {
  appId: string;
  onBack: () => void;
}) => {
  const chat = useGlobalChat();
  const { messages, running } = chat.view;
  const plan = chat.plan?.appId === appId ? chat.plan : undefined;
  const latest = plan === undefined ? undefined : latestPlanIn(messages);
  // Core's word on it, once that is of this plan.
  const kept = plan?.standing ?? undefined;
  const standing =
    kept !== undefined && kept.callId === latest?.callId ? kept : undefined;
  return (
    <PlanCanvas
      lead={standing === undefined ? null : <PlanChanged standing={standing} />}
      onBack={() => {
        onBack();
        // As on a phone, where its chat made way for it.
        if (!chat.roomBeside) {
          chat.openAbout({ kind: "app", id: appId });
        }
      }}
      onComment={plan?.comment}
      plan={latest}
      revising={running && plan?.on === true}
    />
  );
};

/**
 * The plan of a new App, over the New app page: what Build it makes, part
 * by part, with the way to connect what a part still needs, then the plan
 * in the agent's words. Back (`onBack`) as `AppPlanView`'s.
 */
export const NewAppPlanView = ({
  plan,
  onBack,
}: {
  plan: NewAppPlan;
  onBack: () => void;
}) => {
  const { ask, view, roomBeside } = useGlobalChat();
  const { unmet = [], failed, again } = useUnmetNeeds(plan.needs, true);
  return (
    <PlanCanvas
      lead={
        <>
          <PlanParts plan={plan} unmet={unmet} />
          {failed && <PartNotLoaded page={failed} onRetry={again} />}
        </>
      }
      onBack={() => {
        onBack();
        if (!roomBeside) {
          openChat();
        }
      }}
      onComment={async (quote, comment) =>
        await ask(planComment(quote, comment))
      }
      plan={{ title: planTitle(plan), markdown: plan.markdown }}
      revising={view.running}
    />
  );
};
