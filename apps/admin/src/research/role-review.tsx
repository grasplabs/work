/**
 * One persona interview's role-play review: how the participant played the
 * role, how each found fact first came up, and how well their own words
 * support the interviewer's notes. All of it is an AI estimate for staff;
 * the participant never sees it, and nothing about them is decided by it.
 */
import type { LabDetail, RoleReview } from "@grasp-os/shared/interview-lab";
import { Badge } from "@grasp-os/ui/components/badge";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import type { KeyValueItem } from "@grasp-os/ui/components/key-value";

import { PagePart, PartNote } from "../admin/page-part.tsx";
import { formatList, formatPercent, plural } from "../admin/words.ts";
import {
  adherenceWords,
  consistencyWords,
  estimateNote,
  revealWords,
  reveals,
  rolePlayOf,
  uncheckedNotes,
  variantWords,
} from "./words.ts";

const notes = (count: number) => `${count} ${plural(count, "note", "notes")}`;

const itemsOf = (
  review: RoleReview,
  variant: keyof typeof variantWords
): KeyValueItem[] => {
  const found = reveals.reduce((total, reveal) => total + review[reveal], 0);
  const checked = review.supported + review.unsupported;
  return [
    {
      id: "adherence",
      label: `Manner, assigned ${variantWords[variant].label.toLowerCase()}`,
      value: adherenceWords[review.adherence],
      group: "role",
    },
    {
      id: "consistency",
      label: "Persona facts",
      value: consistencyWords[review.consistency],
      group: "role",
    },
    {
      id: "revealed",
      label: "How found facts first came up",
      value:
        found === 0
          ? "No facts found"
          : formatList(
              reveals
                .filter((reveal) => review[reveal] > 0)
                .map(
                  (reveal) =>
                    `${review[reveal]} ${revealWords[reveal].toLowerCase()}`
                )
            ),
      group: "facts",
    },
    {
      id: "supported",
      label: "Notes supported by the participant",
      value:
        checked === 0
          ? uncheckedNotes(review.uncertain)
          : `${review.supported} of ${notes(checked)} (${formatPercent(review.supported / checked)})${review.uncertain === 0 ? "" : `, ${review.uncertain} uncertain left out`}`,
      group: "notes",
    },
    {
      id: "unsupported",
      label: "Possibly unsupported notes",
      value:
        review.unsupported === 0
          ? "None"
          : `${notes(review.unsupported)}: check against the transcript`,
      group: "notes",
    },
  ];
};

export const RoleReviewPart = ({ interview }: { interview: LabDetail }) => {
  const { persona, roleReview } = interview;
  if (persona === undefined) {
    return null;
  }
  return (
    <PagePart
      title="Role play, AI estimate"
      description={estimateNote}
      action={
        rolePlayOf(interview) === "off" ? (
          <Badge variant="warning">Off script</Badge>
        ) : null
      }
    >
      {roleReview === undefined ? (
        <PartNote>
          {interview.reviewStatus === "pending" &&
          interview.personaVersion?.factGuides
            ? "The role review is pending. Refresh to check again."
            : "No role review for this interview. It counts as unknown in every figure."}
        </PartNote>
      ) : (
        <>
          <KeyValueList
            orientation="horizontal"
            divided
            items={itemsOf(roleReview, persona.variant)}
          />
          {rolePlayOf(interview) === "off" ? (
            <PartNote>
              Off script: a different manner, or the persona contradicted. The
              interview stays in every figure unless results show only
              interviews played as assigned.
            </PartNote>
          ) : null}
        </>
      )}
    </PagePart>
  );
};
