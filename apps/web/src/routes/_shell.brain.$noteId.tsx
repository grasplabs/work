import { useLingui } from "@lingui/react/macro";
import { createFileRoute, useLocation } from "@tanstack/react-router";
import type { ComponentType } from "react";

import { useBrainData } from "../brain/brain-data.ts";
import { BrainNotFound } from "../brain/brain-not-found.tsx";
import type { NoteKind } from "../brain/brain.ts";
import { GoalPage } from "../brain/note/goal-page.tsx";
import type { NotePageProps } from "../brain/note/note-props.ts";
import { PlainNotePage } from "../brain/note/plain-note-page.tsx";
import { TeamPage } from "../brain/note/team-page.tsx";
import { ToolPage } from "../brain/note/tool-page.tsx";
import { VisionPage } from "../brain/note/vision-page.tsx";
import { WorkPage } from "../brain/note/work-page.tsx";

// One note of the brain: the page of its kind (brain/note/), each on the
// one layout every note shares (note-layout.tsx). A kind with no page of
// its own yet keeps the plain page (plain-note-page.tsx) until it moves.

/** Each kind's page; the kinds missing here still show the plain page. */
const pages: Partial<Record<NoteKind, ComponentType<NotePageProps>>> = {
  candidate: WorkPage,
  team: TeamPage,
  tool: ToolPage,
  vision: VisionPage,
  goal: GoalPage,
};

const NotePage = () => {
  const { t } = useLingui();
  const { noteId } = Route.useParams();
  const { brain, workspace } = useBrainData();
  // The statement a link opened: its id is the address's hash.
  const hash = useLocation({ select: (location) => location.hash });
  const note = brain.notes.find((candidate) => candidate.id === noteId);
  if (!note) {
    return <BrainNotFound title={t`Note not found`} />;
  }
  const Page = pages[note.kind] ?? PlainNotePage;
  return (
    <Page
      brain={brain}
      byId={new Map(brain.notes.map((candidate) => [candidate.id, candidate]))}
      // Everything in it starts afresh for another note.
      key={note.id}
      note={note}
      opened={hash === "" ? undefined : hash}
      workspace={workspace}
    />
  );
};

export const Route = createFileRoute("/_shell/brain/$noteId")({
  component: NotePage,
});
