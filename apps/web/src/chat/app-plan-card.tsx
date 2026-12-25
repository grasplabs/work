import type { ChatAppPlanned, ChatPlanStanding } from "@grasp-os/shared/chat";
import { Button } from "@grasp-os/ui/components/button";
import { Card, CardFooter } from "@grasp-os/ui/components/card";
import { parseMarkdown } from "@grasp-os/ui/components/markdown";
import { Text } from "@grasp-os/ui/components/text";
import {
  CheckIcon,
  Icon,
  ListChecksIcon,
  MessageSquareIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ComponentProps } from "react";

import { formatList } from "../format.ts";

// The plan Grasp's agent wrote in Plan mode (`writeAppPlan`), as a card in
// an App's chat: Plan, its title, and the start of what it says, faded
// after a few lines. The card opens the plan over the App's preview to
// read it whole and comment on it (Review, or a press on the card), and
// Approve has the agent build it, out of Plan mode. Only the plan core
// keeps as the chat's acts: an older one is what the agent revised. Once
// the App changed under it, the card says where before it is approved again.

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
  /** Where the chat's plan stands, as core keeps it; null for none. */
  standing: ChatPlanStanding | null;
  /** Approves the chat's plan, which the agent then builds: whether it went through. */
  onApprove: () => Promise<boolean>;
  /** Whether a question can be asked now: not while Grasp works. */
  ready: boolean;
}

/** What a card that opens to more shows of it: what it is (`label`, after its mark), its title and the start of it. */
export const OpeningPreview = ({
  compact = false,
  icon,
  label,
  title,
  preview,
}: {
  icon: IconData;
  label: string;
  title: string;
  preview: string;
  compact?: boolean;
}) => (
  <>
    <span {...stylex.props(styles.label)}>
      <Icon icon={icon} />
      {label}
    </span>
    <span {...stylex.props(styles.title)}>{title}</span>
    {preview === "" ? null : (
      <span {...stylex.props(styles.preview, compact && styles.compact)}>
        {preview}
      </span>
    )}
  </>
);

/** The same preview for a proposed build and a revision in an app's chat. */
export const PlanPreview = (
  props: Omit<ComponentProps<typeof OpeningPreview>, "icon" | "label">
) => {
  const { t } = useLingui();
  return (
    <OpeningPreview
      {...props}
      icon={ListChecksIcon}
      label={t({
        message: "Plan",
        context: "what Grasp will build, before it builds it",
      })}
    />
  );
};

export const planButton = stylex.props(styles.open, focusRing);

/** The paths a changed plan names before it only counts the rest. */
const changedNamed = 3;

/**
 * Where the App changed since its plan was written (`standing`), on one
 * line: what its person looks at before they approve it again. Nothing
 * while it didn't.
 */
export const PlanChanged = ({
  standing: { changed },
}: {
  standing: ChatPlanStanding;
}) => {
  const { t } = useLingui();
  if (changed.length === 0) {
    return null;
  }
  const named = changed
    .slice(0, changedNamed)
    .map((path) => (path === "definition" ? t`its data model` : path));
  const more = changed.length - named.length;
  const files = formatList(
    more === 0
      ? named
      : [...named, t`${plural(more, { one: "# more", other: "# more" })}`]
  );
  return (
    <Text color="muted" size="sm">
      <Trans>The app changed since this plan: {files}.</Trans>
    </Text>
  );
};

/**
 * Approve, on the chat's plan (`standing`): Approved from then on, and
 * nothing once its person left Plan mode without approving it.
 */
const ApprovePlan = ({
  standing,
  ready,
  onApprove,
}: {
  standing: ChatPlanStanding;
  ready: boolean;
  /** Approves it: whether it went through. */
  onApprove: () => Promise<boolean>;
}) => {
  if (standing.state === "cancelled") {
    return null;
  }
  return standing.state === "approved" ? (
    <Button disabled size="sm" variant="outline">
      <Icon icon={CheckIcon} />
      <Trans>Approved</Trans>
    </Button>
  ) : (
    <Button
      disabled={!ready}
      onClick={async () => {
        if (!(await onApprove())) {
          // The button says it failed, never a tick. Why is said beside it.
          throw new Error("The plan wasn't approved.");
        }
      }}
      size="sm"
    >
      <Trans>Approve</Trans>
    </Button>
  );
};

/** The plan, as a card: Plan, its title, the start of it, Review and Approve. */
export const AppPlanCard = ({
  plan,
  actions,
}: {
  plan: ChatAppPlanned;
  /** What the card does; none outside an App's chat. */
  actions: ThreadAppPlan | undefined;
}) => {
  const { t } = useLingui();
  const { title } = plan;
  // The chat's plan, which Review and Approve act on: none for an older one.
  const standing =
    actions?.standing?.callId === plan.callId ? actions.standing : undefined;
  const acts = actions !== undefined && standing !== undefined;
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
        {standing === undefined ? null : <PlanChanged standing={standing} />}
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
            <ApprovePlan
              onApprove={async () => await actions.onApprove()}
              ready={actions.ready}
              standing={standing}
            />
          </CardFooter>
        ) : null}
      </section>
    </Card>
  );
};
