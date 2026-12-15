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
import {
  ArrowLeftIcon,
  CheckIcon,
  Icon,
  ListChecksIcon,
} from "@grasp-os/ui/lib/icons";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import { AnswerLinks } from "../chat/answer-words.tsx";
import { latestPlanIn, planStatesOf } from "../chat/app-plan.ts";
import { useGlobalChat } from "../chat/global-chat.tsx";
import type { ChatPlan } from "../chat/global-chat.tsx";

// An App's plan, full size over its preview (chat/app-plan.ts), while the
// person reviews it: Back to the preview, the plan's title, and Approve,
// which has the agent build it. The plan is the newest the chat's agent
// wrote, so it follows each revision as it comes. Words picked in it open
// a comment on them, sent to the App's chat in Plan mode with the words
// quoted, for the agent to revise the plan by.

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
    display: "grid",
    gridTemplateColumns: "1fr auto 1fr",
    alignItems: "center",
    gap: space["3"],
    paddingBlock: space["2"],
    paddingInline: space["4"],
    borderBottomWidth: size.hairline,
    borderBottomStyle: "solid",
    borderBottomColor: colors.border,
  },
  start: { justifySelf: "start" },
  end: { justifySelf: "end" },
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
  comment: { display: "grid", gap: space["3"], width: "20rem" },
  send: { justifySelf: "end" },
});

/** The words picked in the plan, and where they end in its column. */
interface Picked {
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
    quote,
    top: words.bottom - within.top,
    left: words.left - within.left,
  };
};

/**
 * A comment on the words picked in the plan: Add a comment… and Send,
 * which asks the agent to revise the plan there.
 */
const PlanComment = ({
  picked,
  onClose,
  onSend,
}: {
  picked: Picked | undefined;
  onClose: () => void;
  onSend: (quote: string, comment: string) => void;
}) => {
  const { t } = useLingui();
  const [comment, setComment] = useState("");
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
            if (picked === undefined || comment.trim() === "") {
              return;
            }
            onSend(picked.quote, comment);
            setComment("");
          }}
          {...stylex.props(styles.comment)}
        >
          <Textarea
            aria-label={t`Your comment`}
            onValueChange={setComment}
            placeholder={t`Add a comment…`}
            rows={2}
            submitShortcut="enter"
            value={comment}
          />
          <Button
            disabled={comment.trim() === ""}
            size="sm"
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

/** Approve, at the bar's end: Approved, once the person approved it. */
const Approve = ({
  plan,
  approved,
  ready,
}: {
  plan: ChatPlan;
  approved: boolean;
  ready: boolean;
}) =>
  approved ? (
    <Button disabled size="sm" style={styles.end} variant="outline">
      <Icon icon={CheckIcon} />
      <Trans>Approved</Trans>
    </Button>
  ) : (
    <Button
      disabled={!ready}
      onClick={async () => await plan.approve()}
      size="sm"
      style={styles.end}
    >
      <Trans>Approve</Trans>
    </Button>
  );

/**
 * App `appId`'s plan, full size over its preview: the newest its chat's
 * agent wrote, with Back (`onBack`) and Approve.
 */
export const AppPlanView = ({
  appId,
  onBack,
}: {
  appId: string;
  onBack: () => void;
}) => {
  const { t } = useLingui();
  const chat = useGlobalChat();
  const { messages, running } = chat.view;
  const plan = chat.plan?.appId === appId ? chat.plan : undefined;
  const latest = plan === undefined ? undefined : latestPlanIn(messages);
  const approved =
    latest !== undefined && planStatesOf(messages).approved.has(latest.callId);
  const ready = !running && !chat.composer.busy;
  const column = useRef<HTMLElement>(null);
  const [picked, setPicked] = useState<Picked>();
  // A pick of words, with the pointer or the keys, opens a comment on them.
  useEffect(() => {
    const element = column.current;
    const pick = (): void => {
      const now = element === null ? undefined : pickedIn(element);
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
  return (
    <section
      aria-label={t({
        message: "Plan",
        context: "what Grasp will build, before it builds it",
      })}
      {...stylex.props(styles.view)}
    >
      <header {...stylex.props(styles.bar)}>
        <Button onClick={onBack} size="sm" style={styles.start} variant="ghost">
          <Icon icon={ArrowLeftIcon} />
          <Trans>Back</Trans>
        </Button>
        <span {...stylex.props(styles.name)}>
          <Icon icon={ListChecksIcon} />
          <span {...stylex.props(styles.nameWords)}>
            {latest === undefined
              ? t({
                  message: "Plan",
                  context: "what Grasp will build, before it builds it",
                })
              : latest.title}
          </span>
        </span>
        {plan === undefined || latest === undefined ? (
          <span />
        ) : (
          <Approve approved={approved} plan={plan} ready={ready} />
        )}
      </header>
      <div {...stylex.props(styles.scroll)}>
        <article ref={column} {...stylex.props(styles.column)}>
          {latest === undefined ? (
            <Text color="muted">
              <Trans>
                There&apos;s no plan yet. Turn on Plan in the chat and say what
                the app should do.
              </Trans>
            </Text>
          ) : (
            <>
              <Heading level={1}>{latest.title}</Heading>
              {running && plan?.on === true ? (
                <Text color="muted" size="sm">
                  <Trans>Grasp is revising the plan…</Trans>
                </Text>
              ) : null}
              <AnswerLinks>
                <Markdown headingLevel={2} live="off">
                  {latest.markdown}
                </Markdown>
              </AnswerLinks>
            </>
          )}
          {plan === undefined ? null : (
            <PlanComment
              onClose={() => {
                setPicked(undefined);
              }}
              onSend={(quote, comment) => {
                setPicked(undefined);
                window.getSelection()?.removeAllRanges();
                void plan.comment(quote, comment);
              }}
              picked={picked}
            />
          )}
        </article>
      </div>
    </section>
  );
};
