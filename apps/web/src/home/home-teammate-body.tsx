import type { TeammateProposalItem } from "@grasp-os/shared/waiting";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { HomeAnswers } from "./home-answers.tsx";
import type { Answer } from "./home-answers.tsx";
import type { CardAct } from "./home-card.tsx";
import type { HomeItem } from "./home-items.ts";
import { prose, surface } from "./home-mail-styles.ts";
import { give, ReasonWithDetails, useYesNo } from "./home-yes-no.tsx";

// The body of a Teammate card on Home: renders the outgoing draft or notice
// with actionable controls for every status (`pending`, `failed`,
// `sent_autonomously`, and `unknown_outcome`) through Home's `waiting.settle`.

const styles = stylex.create({
  part: { paddingBlock: space["3"], paddingInline: space["4"] },
  details: { display: "flex", flexDirection: "column", gap: space["2"] },
});

const PendingAnswers = ({
  act,
  item,
  proposal,
}: {
  act: CardAct;
  item: HomeItem;
  proposal: TeammateProposalItem["proposal"];
}) => {
  const { t } = useLingui();
  const { title } = item;
  const [decline, approve] = useYesNo(act, item, {
    yes: {
      kind: "teammateProposal",
      principal: proposal.principal,
      proposalId: proposal.id,
      generation: proposal.generation,
      revision: proposal.revision,
      proposalHash: proposal.proposalHash,
      verdict: "approve",
    },
    no: {
      kind: "teammateProposal",
      principal: proposal.principal,
      proposalId: proposal.id,
      generation: proposal.generation,
      verdict: "dismiss",
    },
    yesLabel: t`Send it`,
  });
  const redraft: Answer = {
    label: t`Redraft`,
    onPress: () => {
      void act.settle(
        give({
          kind: "teammateProposal",
          principal: proposal.principal,
          proposalId: proposal.id,
          generation: proposal.generation,
          verdict: "redraft",
        }),
        t`Redrafted: ${title}`,
        "answered"
      );
    },
  };
  const answers = [decline, redraft, approve].filter(
    (answer): answer is Answer => answer !== undefined
  );
  return <HomeAnswers act={act} answers={answers} />;
};

/** Body and controls for a Teammate proposal, failure, receipt, or unknown outcome. */
export const TeammateProposalBody = ({
  act,
  item,
  subject,
}: {
  act: CardAct;
  item: HomeItem;
  subject: TeammateProposalItem;
}) => {
  const { t } = useLingui();
  const { proposal } = subject;
  const { title } = item;
  const base = {
    kind: "teammateProposal" as const,
    principal: proposal.principal,
    proposalId: proposal.id,
    generation: proposal.generation,
  };

  let answers: Answer[] | undefined;
  if (proposal.status === "failed") {
    answers = [
      {
        label: t`Dismiss`,
        onPress: () => {
          void act.settle(
            give({ ...base, verdict: "dismiss" }),
            t`Dismissed: ${title}`,
            "declined"
          );
        },
      },
      {
        label: t`Redraft`,
        onPress: () => {
          void act.settle(
            give({ ...base, verdict: "redraft" }),
            t`Redrafted: ${title}`,
            "answered"
          );
        },
      },
      {
        label: t`Retry`,
        primary: true,
        filled: true,
        onPress: () => {
          void act.settle(
            give({ ...base, verdict: "retry" }),
            t`Retried: ${title}`,
            "answered"
          );
        },
      },
    ];
  } else if (proposal.status === "sent_autonomously") {
    answers = [
      {
        label: t`Acknowledge`,
        primary: true,
        onPress: () => {
          void act.settle(
            give({ ...base, verdict: "acknowledge" }),
            t`Acknowledged: ${title}`,
            "answered"
          );
        },
      },
    ];
  } else if (proposal.status === "unknown_outcome") {
    answers = [
      {
        label: t`Not sent`,
        onPress: () => {
          void act.settle(
            give({
              ...base,
              revision: proposal.revision,
              verdict: "reconcile",
              outcome: "not_happened",
            }),
            t`Marked not sent: ${title}`,
            "answered"
          );
        },
      },
      {
        label: t`Sent`,
        primary: true,
        filled: true,
        onPress: () => {
          void act.settle(
            give({
              ...base,
              revision: proposal.revision,
              verdict: "reconcile",
              outcome: "happened",
            }),
            t`Marked sent: ${title}`,
            "answered"
          );
        },
      },
    ];
  }

  const { recipient, principalName: name } = proposal;
  let reason = t`Draft reply to ${recipient}.`;
  if (proposal.status === "failed") {
    reason = t`Could not send this reply to ${recipient}.`;
  } else if (proposal.status === "sent_autonomously") {
    reason = t`${name} sent this reply to ${recipient}.`;
  } else if (proposal.status === "unknown_outcome") {
    reason = t`Check whether this reply to ${recipient} was sent.`;
  }

  return (
    <>
      <ReasonWithDetails why={reason}>
        <div {...stylex.props(styles.details)}>
          <div
            {...stylex.props(
              surface.block,
              surface.outgoing,
              surface.inset,
              styles.part
            )}
          >
            <p {...stylex.props(prose.text)}>{proposal.draftBody}</p>
          </div>
          {proposal.threadPreview === "" ? null : (
            <Text color="muted" size="sm">
              {proposal.threadPreview}
            </Text>
          )}
        </div>
      </ReasonWithDetails>
      {proposal.status === "pending" ? (
        <PendingAnswers act={act} item={item} proposal={proposal} />
      ) : (
        <HomeAnswers act={act} answers={answers ?? []} />
      )}
    </>
  );
};
