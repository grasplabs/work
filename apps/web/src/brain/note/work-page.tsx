import type { Statement, Workspace } from "@grasp-os/shared/brain";
import type { WorkKnowledge, RestsOn } from "@grasp-os/shared/work-knowledge";
import { Button } from "@grasp-os/ui/components/button";
import { WorkflowIcon } from "@grasp-os/ui/lib/icons";
import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";

import { ErrorText } from "../../error-text.tsx";
import { formatList } from "../../format.ts";
import { useReadAgainWhenBack } from "../../frame/page-states.tsx";
import { PartNotLoaded } from "../../frame/part-not-loaded.tsx";
import { loadFromCore } from "../../load-from-core.tsx";
import type { Loaded } from "../../load-from-core.tsx";
import { useCoreAction } from "../../use-core-action.ts";
import { useCore } from "../../use-core.ts";
import { teamOfWork } from "../brain-atlas.ts";
import { given, statusLabel } from "../brain.ts";
import { FactRow, Facts, NoteLinks, Sources } from "./facts.tsx";
import type { NoteFact } from "./facts.tsx";
import { History } from "./history.tsx";
import { MentionedBy } from "./mentioned-by.tsx";
import { NoteLayout } from "./note-layout.tsx";
import { kindWord, noteParent, noteRefs, weekParts } from "./note-props.ts";
import type { NotePageProps } from "./note-props.ts";
import { openQuestionsAbout, OpenQuestions } from "./open-questions.tsx";
import { markerWho, Statements, statementsOf } from "./statements.tsx";
import { TrustLine } from "./trust-line.tsx";

// A piece of work's page (GRA-2531): its Note and what Grasp knows of it as
// one page. Its state is core's (`known.work`), said with the rule behind
// it, never how many conversations told it; its statements are the body,
// each with the marker core allows. `brain.work` is still read for the one
// thing `brain.read` doesn't give: whether more people are asked about it
// in the next interviews, and the admins' way to ask.

/** What a statement rests on, as the facts list them. */
const restsOnFact: Readonly<Record<RestsOn, MessageDescriptor>> = {
  said: msg({
    message: "Said",
    context: "a piece of work rests on: people said it",
  }),
  written: msg({
    message: "Written",
    context: "a piece of work rests on: a document says it",
  }),
  seen: msg({
    message: "Seen",
    context: "a piece of work rests on: Grasp saw it in use",
  }),
  done: msg({
    message: "Done",
    context: "a piece of work rests on: it happened in a run",
  }),
};

/** Whether more people are asked about the piece of work, and for an admin the way to ask: read from core when the page opens. */
export const MoreVoices = ({ work }: { work: string }) => {
  const { t } = useLingui();
  const core = useCore();
  const { busy, failure, run } = useCoreAction();
  const [loaded, setLoaded] = useState<Loaded<WorkKnowledge>>();
  const readWork = async (): Promise<Loaded<WorkKnowledge>> =>
    await loadFromCore(core, async (session) => await session.brain.work(work));
  // What was read stays until the new read lands.
  const reread = async () => {
    setLoaded(await readWork());
  };
  useEffect(() => {
    let left = false;
    void (async () => {
      const read = await loadFromCore(
        core,
        async (session) => await session.brain.work(work)
      );
      if (!left) {
        setLoaded(read);
      }
    })();
    return () => {
      left = true;
    };
  }, [core, work]);
  useReadAgainWhenBack(loaded, undefined, reread);
  const name = t({
    message: "More people",
    context: "fact: whether more people are asked about a piece of work",
  });
  if (loaded === undefined) {
    return null;
  }
  if (loaded.state !== "ready") {
    return (
      <FactRow
        name={name}
        value={<PartNotLoaded onRetry={reread} page={loaded} />}
      />
    );
  }
  const known = loaded.data;
  if (known.moreAsked) {
    return (
      <FactRow
        name={name}
        value={
          <Trans>More people are asked about it in the next interviews.</Trans>
        }
      />
    );
  }
  if (!known.canAskMore) {
    return null;
  }
  return (
    <FactRow
      name={name}
      value={
        <>
          <Trans>
            You can ask for more people to be heard about it in the next
            interviews.
          </Trans>
          <Button
            disabled={busy}
            onClick={() => {
              void (async () => {
                const changed = await run(
                  async (session) => await session.brain.askMorePeople(known.id)
                );
                if (changed !== undefined) {
                  setLoaded({ state: "ready", data: changed });
                }
              })();
            }}
            size="sm"
            variant="outline"
          >
            {t`Ask more people`}
          </Button>
          <ErrorText>{failure}</ErrorText>
        </>
      }
    />
  );
};

/**
 * "Who said it", as the markers name it, so the fact never says more than
 * the rows show. "Yet" and "so far" only where a statement is held below
 * the floor (core ties it to no source); why is said once, above the
 * statements. A statement no team told, such as the company's opinion,
 * names nobody and waits on nothing.
 */
const whoSaidText = (
  statements: readonly Statement[],
  workspace: Workspace,
  i18n: I18n
): string => {
  const named = statements.filter(
    (statement) => markerWho(workspace, statement, i18n) !== undefined
  ).length;
  const below = statements.some(({ sourceId }) => !given(sourceId));
  if (named === statements.length) {
    return i18n._(
      msg`Beside each statement: its teams, and the speaker's role where five or more people in their team hold it.`
    );
  }
  if (below) {
    return named > 0
      ? i18n._(
          msg`Beside some statements so far: their teams, and the speaker's role where five or more people in their team hold it.`
        )
      : i18n._(msg`Not beside any statement yet.`);
  }
  return named > 0
    ? i18n._(
        msg`Beside each statement a team told: its teams, and the speaker's role where five or more people in their team hold it.`
      )
    : i18n._(msg`No team told these, so none is named beside them.`);
};

export const WorkPage = ({ note, workspace, byId, opened }: NotePageProps) => {
  const { t, i18n } = useLingui();
  const statements = statementsOf(note, workspace);
  const state = workspace.known.work[note.id] ?? "waiting";
  const candidate = workspace.candidates.find(({ id }) => id === note.id);
  const workflow = given(candidate?.workflowId)
    ? workspace.workflows.find(({ id }) => id === candidate.workflowId)
    : undefined;
  const team = teamOfWork(workspace, note);
  const teams = noteRefs(
    [...new Set(statements.flatMap(({ teamIds }) => teamIds))],
    byId,
    workspace
  );
  const tools = noteRefs(
    [...new Set(statements.flatMap(({ toolIds }) => toolIds))],
    byId,
    workspace
  );
  const restsOn = (["said", "written", "seen", "done"] as const).filter(
    (kind) => statements.some(({ restsOn: rests }) => rests === kind)
  );
  const whoSaid = whoSaidText(statements, workspace, i18n);
  const newest = statements
    .map(({ week }) => week)
    .toSorted()
    .at(-1);
  const facts: NoteFact[] = [
    ...(teams.length > 0
      ? [
          {
            name: t({
              message: "Team",
              context: "fact: the teams a piece of work is told by",
            }),
            value: <NoteLinks refs={teams} />,
          },
        ]
      : []),
    ...(tools.length > 0
      ? [
          {
            name: t({
              message: "Tools",
              context: "fact: the tools a piece of work runs on",
            }),
            value: <NoteLinks refs={tools} />,
          },
        ]
      : []),
    ...(restsOn.length > 0
      ? [
          {
            name: t({
              message: "Rests on",
              context:
                "fact: what a piece of work's statements rest on: said, written, seen or done",
            }),
            value: formatList(restsOn.map((kind) => i18n._(restsOnFact[kind]))),
          },
        ]
      : []),
    {
      name: t`Drawn as a workflow`,
      value:
        workflow === undefined
          ? t({
              message: "Not yet",
              context: "a piece of work is not drawn as a workflow yet",
            })
          : `${workflow.name} · ${i18n._(statusLabel[workflow.status])}`,
    },
    ...(statements.length > 0
      ? [
          {
            name: t`Who said it`,
            value: whoSaid,
          },
        ]
      : []),
    ...(newest === undefined
      ? []
      : (() => {
          const { week, year } = weekParts(newest);
          return [{ name: t`Last heard`, value: t`Week ${week}, ${year}` }];
        })()),
  ];
  return (
    <NoteLayout
      facts={
        <>
          <Facts facts={facts}>
            <MoreVoices work={note.id} />
          </Facts>
          <Sources note={note} />
        </>
      }
      icon={WorkflowIcon}
      kind={i18n._(kindWord("candidate"))}
      parent={noteParent(team === undefined ? undefined : byId.get(team))}
      title={note.title}
      trust={
        <TrustLine
          open={openQuestionsAbout(workspace, [note.id]).length}
          state={state}
        >
          {state === "heard"
            ? t`Drawn as a workflow, or told in five or more conversations.`
            : t`Known once five conversations have told it, or once it is drawn as a workflow.`}
        </TrustLine>
      }
    >
      <OpenQuestions byId={byId} note={note} workspace={workspace} />
      <Statements
        byId={byId}
        opened={opened}
        statements={statements}
        workspace={workspace}
      />
      <MentionedBy byId={byId} note={note} workspace={workspace} />
      <History note={note} />
    </NoteLayout>
  );
};
