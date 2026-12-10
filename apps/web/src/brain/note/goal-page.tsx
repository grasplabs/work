import type { Goal, Workflow } from "@grasp-os/shared/brain";
import { isAdmin } from "@grasp-os/shared/roles";
import { workflowLabel } from "@grasp-os/shared/workflow-resources";
import type { WorkflowSummary } from "@grasp-os/shared/workflows";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { RocketIcon } from "@grasp-os/ui/lib/icons";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { I18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouteContext } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { formatDay } from "../../format.ts";
import {
  LoadingLines,
  useReadAgainWhenBack,
} from "../../frame/page-states.tsx";
import { PartNotLoaded } from "../../frame/part-not-loaded.tsx";
import { loadFromCore } from "../../load-from-core.tsx";
import type { Loaded } from "../../load-from-core.tsx";
import { useCore } from "../../use-core.ts";
import { listWorkflows } from "../../workflows/reads.ts";
import { statusLabel } from "../brain.ts";
import { changes } from "../history.ts";
import { Facts, NoteLinks, Sources } from "./facts.tsx";
import type { NoteFact } from "./facts.tsx";
import { History } from "./history.tsx";
import { NoteLayout, NoteSection } from "./note-layout.tsx";
import { kindWord, noteParent, sourceRef } from "./note-props.ts";
import type { NotePageProps } from "./note-props.ts";
import { openQuestionsAbout, OpenQuestions } from "./open-questions.tsx";
import { TrustLine } from "./trust-line.tsx";

// A board goal's page (GRA-2531): how the board would notice it, the
// workflows linked to it, and its wordings over time. The workflows are
// the company's own, read from the Workflows page's list for their names;
// with none linked, one line says so. A goal is reworded on the Vision
// page, which the page points to for the company's admins. Core gives a
// goal no state of its own, so its trust line says where it was set.

const styles = stylex.create({
  rows: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  row: {
    paddingBlock: space["3"],
    borderTopWidth: { default: size.hairline, ":first-child": 0 },
    borderTopStyle: "solid",
    borderTopColor: colors.border,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
  },
});

/** The sentence for the linked workflows the reader has no role in: after those named above it, or on its own. */
const unnamedText = (unnamed: number, afterNamed: boolean, i18n: I18n) =>
  afterNamed
    ? i18n._(
        msg({
          message: plural(unnamed, {
            one: "And # more you have no role in.",
            other: "And # more you have no role in.",
          }),
          comment:
            "After the workflows serving a goal that the reader may open: how many more serve it",
        })
      )
    : i18n._(
        msg({
          message: plural(unnamed, {
            one: "# workflow you have no role in serves it.",
            other: "# workflows you have no role in serve it.",
          }),
          comment:
            "The workflows serving a goal, when the reader may open none of them",
        })
      );

/**
 * What serves `goal`: the workflows the onboarding drew for it, by name and
 * status, and the company's workflows linked to it, by the names people
 * see, each to its page, read when the page opens. A read that failed says
 * so, with the way to read again; it never counts them as ones the reader
 * has no role in.
 */
const ServingWorkflows = ({
  goal,
  drawn,
}: {
  goal: Goal;
  drawn: readonly Workflow[];
}) => {
  const { t, i18n } = useLingui();
  const core = useCore();
  const [listed, setListed] = useState<Loaded<WorkflowSummary[]>>();
  const linked = goal.workflows.length;
  const reread = async () => {
    setListed(await loadFromCore(core, listWorkflows));
  };
  useEffect(() => {
    let left = false;
    // Only the company's workflows linked to it need their names read.
    if (linked > 0) {
      void (async () => {
        const read = await loadFromCore(core, listWorkflows);
        if (!left) {
          setListed(read);
        }
      })();
    }
    return () => {
      left = true;
    };
  }, [core, linked]);
  useReadAgainWhenBack(linked > 0 ? listed : undefined, undefined, reread);
  if (linked === 0 && drawn.length === 0) {
    return (
      <Text color="muted" size="sm">
        {t`No workflow is linked to this goal yet.`}
      </Text>
    );
  }
  const ready = listed?.state === "ready" ? listed.data : undefined;
  const named = goal.workflows.flatMap((id) => {
    const found = ready?.find(({ workflowId }) => workflowId === id);
    return found === undefined ? [] : [found];
  });
  const unnamed = ready === undefined ? 0 : linked - named.length;
  const shown = drawn.length + named.length;
  return (
    <>
      {shown > 0 ? (
        <ul {...stylex.props(styles.rows)}>
          {drawn.map((workflow) => (
            <li key={workflow.id} {...stylex.props(styles.row)}>
              {`${workflow.name} · ${i18n._(statusLabel[workflow.status])}`}
            </li>
          ))}
          {named.map((workflow) => (
            <li key={workflow.workflowId} {...stylex.props(styles.row)}>
              <TextLink asChild variant="plain">
                <Link
                  params={{ workflow: workflow.workflowId }}
                  to="/workflows/$workflow"
                >
                  {workflowLabel(workflow)}
                </Link>
              </TextLink>
            </li>
          ))}
        </ul>
      ) : null}
      {linked > 0 && listed === undefined ? <LoadingLines lines={1} /> : null}
      {linked > 0 && listed !== undefined ? (
        <PartNotLoaded
          onRetry={reread}
          page={listed}
          what={t`The workflows linked to this goal didn't load`}
        />
      ) : null}
      {unnamed > 0 ? (
        <Text color="muted" size="sm">
          {unnamedText(unnamed, shown > 0, i18n)}
        </Text>
      ) : null}
    </>
  );
};

export const GoalPage = ({ note, workspace, byId }: NotePageProps) => {
  const { t, i18n } = useLingui();
  const { identity } = useRouteContext({ from: "/_shell" });
  const goal = workspace.goals.find(({ id }) => id === note.id);
  const history = goal === undefined ? [] : changes(goal.versions);
  const set = history[0]?.value;
  const now = history.at(-1)?.value;
  const before = history.at(-1)?.previous;
  // Where the board set or reworded it, as the brain names that source.
  const whereIn = (sourceId: string) => {
    const ref = sourceRef(workspace, byId, sourceId);
    return ref === undefined ? null : <NoteLinks refs={[ref]} />;
  };
  const facts: NoteFact[] = [
    ...(set === undefined
      ? []
      : [
          {
            name: t({
              message: "Set in",
              context: "fact: where a goal was set",
            }),
            value: (
              <>
                {whereIn(set.sourceId)}
                {formatDay(set.date)}
              </>
            ),
          },
        ]),
    ...(now === undefined || before === undefined
      ? []
      : [
          {
            name: t({
              message: "Reworded in",
              context: "fact: where a goal was last reworded",
            }),
            value: (
              <>
                {whereIn(now.sourceId)}
                {formatDay(now.date)}
              </>
            ),
          },
          {
            name: t({
              message: "Before",
              context: "fact: a goal's wording before the last",
            }),
            value: before.title,
          },
        ]),
  ];
  // Where it was set is the fact beside it, linked as the brain names it.
  let setWords = t`Not set by the board yet.`;
  if (set !== undefined) {
    setWords =
      history.length > 1
        ? t`Set by the board, and reworded since.`
        : t`Set by the board.`;
  }
  const vision = byId.get("vision");
  const drawn = workspace.workflows.filter(({ goalId }) => goalId === note.id);
  return (
    <NoteLayout
      facts={
        <>
          <Facts facts={facts} />
          <Sources note={note} />
        </>
      }
      icon={RocketIcon}
      kind={i18n._(kindWord("goal"))}
      lead={now?.howWeNotice}
      parent={noteParent(vision)}
      title={note.title}
      trust={
        <TrustLine open={openQuestionsAbout(workspace, [note.id]).length}>
          {setWords}
        </TrustLine>
      }
    >
      <OpenQuestions byId={byId} note={note} workspace={workspace} />
      <NoteSection
        count={(goal?.workflows.length ?? 0) + drawn.length}
        title={t`Workflows that serve it`}
      >
        {goal === undefined ? null : (
          <ServingWorkflows drawn={drawn} goal={goal} />
        )}
        {isAdmin(identity.role) && vision !== undefined ? (
          <Text color="muted" size="sm">
            <TextLink asChild>
              <Link params={{ noteId: vision.id }} to="/brain/$noteId">
                {t`Reword this goal or link workflows on the Vision page`}
              </Link>
            </TextLink>
          </Text>
        ) : null}
      </NoteSection>
      <History note={note} />
    </NoteLayout>
  );
};
