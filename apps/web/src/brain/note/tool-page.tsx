import { WrenchIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";

import { accessText, aiText, given } from "../brain.ts";
import { Facts, NoteLinks, Sources } from "./facts.tsx";
import type { NoteFact } from "./facts.tsx";
import { History } from "./history.tsx";
import { MentionedBy } from "./mentioned-by.tsx";
import { NoteLayout } from "./note-layout.tsx";
import { kindWord } from "./note-props.ts";
import type { NotePageProps } from "./note-props.ts";
import { openQuestionsAbout, OpenQuestions } from "./open-questions.tsx";
import { Statements, statementsOf } from "./statements.tsx";
import { TrustLine } from "./trust-line.tsx";

// A tool's page (GRA-2531): its full name, never a letter on a banner; the
// plain fact that nothing in Grasp watches how tools are used yet, so no
// tool is known; what the brain holds that names it, each with its
// marker; and at the side who names it, the pieces of work it runs, and
// whether Grasp can reach it.

export const ToolPage = ({
  note,
  workspace,
  brain,
  byId,
  opened,
}: NotePageProps) => {
  const { t, i18n } = useLingui();
  const tool = workspace.tools.find(({ id }) => id === note.id);
  const statements = statementsOf(note, workspace);
  const teams = [
    ...new Set([
      ...(tool?.teamIds ?? []),
      ...statements.flatMap(({ teamIds }) => teamIds),
    ]),
  ];
  const work = [
    ...new Set(statements.map(({ candidateId }) => candidateId).filter(given)),
  ];
  const refsTo = (ids: readonly string[]) =>
    ids.map((id) => ({
      label:
        byId.get(id)?.title ??
        workspace.teams.find((team) => team.id === id)?.name ??
        id,
      to: id,
    }));
  const names = [note.title];
  const facts: NoteFact[] = [
    ...(teams.length > 0
      ? [
          {
            name: t`Named by`,
            value: <NoteLinks refs={refsTo(teams)} />,
          },
        ]
      : []),
    {
      name: t({
        message: "Pieces of work",
        context: "fact: the pieces of work a tool is part of",
      }),
      value:
        work.length === 0 ? (
          t({
            message: "None yet",
            context: "no piece of work names this tool yet",
          })
        ) : (
          <NoteLinks refs={refsTo(work)} />
        ),
    },
    { name: t`Can Grasp reach it?`, value: accessText(workspace, names) },
    {
      name: t({ message: "AI", context: "fact: whether a tool has AI" }),
      value: aiText(tool?.ai),
    },
  ];
  return (
    <NoteLayout
      facts={
        <>
          <Facts facts={facts} />
          <Sources note={note} />
        </>
      }
      icon={WrenchIcon}
      kind={i18n._(kindWord("tool"))}
      title={note.title}
      trust={
        <TrustLine open={openQuestionsAbout(workspace, [note.id]).length}>
          {t`Nothing in Grasp watches how tools are used yet, so no tool is known yet.`}
        </TrustLine>
      }
    >
      <OpenQuestions byId={byId} note={note} workspace={workspace} />
      <Statements
        brain={brain}
        opened={opened}
        statements={statements}
        workspace={workspace}
      />
      <MentionedBy byId={byId} note={note} workspace={workspace} />
      <History note={note} />
    </NoteLayout>
  );
};
