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
      label: `Speaking style (assigned ${variantWords[variant].label.toLowerCase()})`,
      value: adherenceWords[review.adherence],
      group: "role",
    },
    {
      id: "consistency",
      label: "Persona consistency",
      value: consistencyWords[review.consistency],
      group: "role",
    },
    {
      id: "revealed",
      label: "How facts surfaced",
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
      label: "Notes supported by transcript",
      value:
        checked === 0
          ? uncheckedNotes(review.uncertain)
          : `${review.supported} of ${notes(checked)} (${formatPercent(review.supported / checked)})${review.uncertain === 0 ? "" : `, ${review.uncertain} uncertain excluded`}`,
      group: "notes",
    },
    {
      id: "unsupported",
      label: "Possibly unsupported notes",
      value:
        review.unsupported === 0
          ? "None"
          : `${notes(review.unsupported)} — check against transcript`,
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
      id="role-play"
      title="Role play (AI estimate)"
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
            ? "Role review is in progress. Refresh in a moment."
            : "No role review for this interview. Excluded from role-play aggregates and from “Played as assigned” results."}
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
              Flagged off script due to a different speaking style or a
              contradiction. Still included in overall results unless Role play
              is set to “Played as assigned”.
            </PartNote>
          ) : null}
        </>
      )}
    </PagePart>
  );
};
