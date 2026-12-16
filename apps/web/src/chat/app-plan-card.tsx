import type { ChatAppPlanned } from "@grasp-os/shared/chat";
import { Button } from "@grasp-os/ui/components/button";
import { Card, CardFooter } from "@grasp-os/ui/components/card";
import { parseMarkdown } from "@grasp-os/ui/components/markdown";
import {
  CheckIcon,
  Icon,
  ListChecksIcon,
  MessageSquareIcon,
} from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

// The plan Grasp's agent wrote in Plan mode (`writeAppPlan`), as a card in
// an App's chat: Plan, its title, and the start of what it says, faded
// after a few lines. The card opens the plan over the App's preview to
// read it whole and comment on it (Review, or a press on the card), and
// Approve has the agent build it, out of Plan mode. Only the newest plan
// acts: an older one is what the agent revised. Once the person went on
// out of Plan mode after it, it is approved.

const styles = stylex.create({
  open: {
    display: "grid",
    gap: space["1"],
    width: "100%",
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.md,
    backgroundColor: "transparent",
    textAlign: "start",
    fontFamily: font.sans,
    color: colors.foreground,
    cursor: "pointer",
  },
  label: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    color: colors.mutedForeground,
  },
  title: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightSemibold,
    color: colors.foreground,
    overflowWrap: "anywhere",
  },
  compact: { WebkitLineClamp: 2, maskImage: "none" },
  // The start of what it says, fading out at its foot.
  preview: {
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 3,
    overflowWrap: "anywhere",
    overflow: "hidden",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    maskImage: {
      default: "linear-gradient(to bottom, black 55%, transparent)",
      [media.forcedColors]: "none",
    },
  },
});

/** The words a block of Markdown says, without its marks: for the card's preview. */
const wordsOf = (node: unknown): string[] => {
  if (typeof node !== "object" || node === null) {
    return [];
  }
  if ("value" in node && typeof node.value === "string") {
    return [node.value];
  }
  return "children" in node && Array.isArray(node.children)
    ? node.children.flatMap((child: unknown) => wordsOf(child))
    : [];
};

/** What the plan says, as plain words, block after block. */
export const planPreviewOf = (markdown: string): string =>
  parseMarkdown(markdown)
    .children.map((block) => wordsOf(block).join(""))
    .filter((words) => words.trim() !== "")
    .join(" ");

/** What the thread's plan cards do, in an App's chat (global-chat.tsx `ChatPlan`). */
export interface ThreadAppPlan {
  /** Whether the newest plan is open over the App's preview. */
  open: boolean;
  /** Opens the plan over the App's preview. */
  onReview: () => void;
  /** Approves the newest plan: the agent builds it. */
  onApprove: () => Promise<unknown>;
  /** Whether a question can be asked now: not while Grasp works. */
  ready: boolean;
}

/** The same preview for a proposed build and a revision in an app's chat. */
export const PlanPreview = ({
  compact = false,
  title,
  preview,
}: {
  title: string;
  preview: string;
  compact?: boolean;
}) => {
  const { t } = useLingui();
  return (
    <>
      <span {...stylex.props(styles.label)}>
        <Icon icon={ListChecksIcon} />
        {t({
          message: "Plan",
          context: "what Grasp will build, before it builds it",
        })}
      </span>
      <span {...stylex.props(styles.title)}>{title}</span>
      {preview === "" ? null : (
        <span {...stylex.props(styles.preview, compact && styles.compact)}>
          {preview}
        </span>
      )}
    </>
  );
};

export const planButton = stylex.props(styles.open, focusRing);

/** The plan, as a card: Plan, its title, the start of it, Review and Approve. */
export const AppPlanCard = ({
  plan,
  actions,
  latest,
  approved,
}: {
  plan: ChatAppPlanned;
  /** What the card does; none outside an App's chat. */
  actions: ThreadAppPlan | undefined;
  /** It is the newest plan, which Review and Approve act on. */
  latest: boolean;
  /** The person went on out of Plan mode after it: approved. */
  approved: boolean;
}) => {
  const { t } = useLingui();
  const { title } = plan;
  const acts = actions !== undefined && latest;
  const preview = planPreviewOf(plan.markdown);
  const body = <PlanPreview preview={preview} title={title} />;
  return (
    <Card asChild size="sm">
      <section aria-label={t`Plan: ${title}`}>
        {acts ? (
          <button
            aria-label={t`Review the plan: ${title}`}
            onClick={() => {
              actions.onReview();
            }}
            type="button"
            {...planButton}
          >
            {body}
          </button>
        ) : (
          <div {...stylex.props(styles.open)}>{body}</div>
        )}
        {acts ? (
          <CardFooter>
            <Button
              onClick={() => {
                actions.onReview();
              }}
              size="sm"
              variant={actions.open ? "secondary" : "outline"}
            >
              <Icon icon={MessageSquareIcon} />
              <Trans>Review</Trans>
            </Button>
            {approved ? (
              <Button disabled size="sm" variant="outline">
                <Icon icon={CheckIcon} />
                <Trans>Approved</Trans>
              </Button>
            ) : (
              <Button
                disabled={!actions.ready}
                onClick={async () => await actions.onApprove()}
                size="sm"
              >
                <Trans>Approve</Trans>
              </Button>
            )}
          </CardFooter>
        ) : null}
      </section>
    </Card>
  );
};
