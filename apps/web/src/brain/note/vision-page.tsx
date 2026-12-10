import type { Answer } from "@grasp-os/shared/brain";
import { isAdmin } from "@grasp-os/shared/roles";
import { Text } from "@grasp-os/ui/components/text";
import { EyeIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { useRouteContext } from "@tanstack/react-router";

import { formatDay } from "../../format.ts";
import { given } from "../brain.ts";
import { latest } from "../history.ts";
import { Facts, NoteLinks, Sources } from "./facts.tsx";
import type { NoteFact } from "./facts.tsx";
import { History } from "./history.tsx";
import { NoteLayout, NoteSection } from "./note-layout.tsx";
import { kindWord, regionParent } from "./note-props.ts";
import type { NotePageProps } from "./note-props.ts";
import { openQuestionsAbout, OpenQuestions } from "./open-questions.tsx";
import { TrustLine } from "./trust-line.tsx";
import { VisionGoals } from "./vision-goals.tsx";

// The Vision page (GRA-2531): the board's ambition as its title, whether
// the board confirmed it, why now, the questions still open for the board,
// and the board's goals, where the company's admins add and reword them
// (decision 10 of the redesign). Core gives the vision no state of its
// own, so its trust line says the fact: confirmed by the board, or not
// yet.

export const VisionPage = ({ note, workspace, brain, byId }: NotePageProps) => {
  const { t, i18n } = useLingui();
  const { identity } = useRouteContext({ from: "/_shell" });
  const { vision } = workspace;
  const confirmedBy = vision.confirmedBy ?? "";
  const answerOf = (answers: Answer[]): string =>
    latest(answers)?.text ??
    t({
      message: "Not answered yet",
      context: "a question to the board without an answer",
    });
  const facts: NoteFact[] = [
    {
      name: t({
        message: "Confirmed",
        context: "fact: whether the board confirmed the vision",
      }),
      value: given(vision.confirmedAt)
        ? (() => {
            const day = formatDay(vision.confirmedAt);
            return given(confirmedBy) ? t`By the ${confirmedBy}, ${day}` : day;
          })()
        : t({ message: "Not yet", context: "the vision is not confirmed yet" }),
    },
    ...(vision.inviteTeamIds.length > 0
      ? [
          {
            name: t`Invited for interviews`,
            value: (
              <NoteLinks
                refs={vision.inviteTeamIds.map((id) => ({
                  label:
                    byId.get(id)?.title ??
                    workspace.teams.find((team) => team.id === id)?.name ??
                    id,
                  to: id,
                }))}
              />
            ),
          },
        ]
      : []),
    { name: t`Monthly budget for AI`, value: answerOf(vision.budget) },
    { name: t`Who approves a new tool`, value: answerOf(vision.toolApproval) },
  ];
  const ambition = vision.ambition.trim();
  return (
    <NoteLayout
      facts={
        <>
          <Facts facts={facts} />
          <Sources note={note} />
        </>
      }
      icon={EyeIcon}
      kind={i18n._(kindWord("vision"))}
      parent={regionParent(workspace, brain, note.id)}
      title={ambition === "" ? note.title : ambition}
      trust={
        <TrustLine open={openQuestionsAbout(workspace, [note.id]).length}>
          {given(vision.confirmedAt)
            ? (() => {
                const day = formatDay(vision.confirmedAt);
                return given(confirmedBy)
                  ? t`Confirmed by the ${confirmedBy} on ${day}.`
                  : t`Confirmed by the board on ${day}.`;
              })()
            : t`Not confirmed by the board yet.`}
        </TrustLine>
      }
    >
      {given(vision.whyNow) ? (
        <NoteSection title={t`Why now`}>
          <Text color="secondary">{vision.whyNow}</Text>
        </NoteSection>
      ) : null}
      <OpenQuestions
        byId={byId}
        note={note}
        title={t`Still open for the board`}
        workspace={workspace}
      />
      <NoteSection
        count={workspace.goals.length}
        title={t({
          message: "Goals",
          context: "the board's goals, on the Vision page",
        })}
      >
        <VisionGoals
          canChange={isAdmin(identity.role)}
          goals={workspace.goals}
        />
      </NoteSection>
      <History note={note} />
    </NoteLayout>
  );
};
