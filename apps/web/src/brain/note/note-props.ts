import type { Workspace } from "@grasp-os/shared/brain";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { atlasOf } from "../brain-atlas.ts";
import { kindLabel } from "../brain.ts";
import type { Brain, Note, NoteKind, NoteRef } from "../brain.ts";
import type { NoteParent } from "./note-layout.tsx";

/** What every kind's page is given: the note, the brain it is in, and what was read to build it. */
export interface NotePageProps {
  note: Note;
  workspace: Workspace;
  brain: Brain;
  byId: ReadonlyMap<string, Note>;
  /** The statement a link opened: the address's hash, when it names one. */
  opened: string | undefined;
}

/** The region of the brain `noteId` lives in, as a link that opens it in the brain; none for a note in no region. */
export const regionParent = (
  workspace: Workspace,
  brain: Brain,
  noteId: string
): NoteParent | undefined => {
  const atlas = atlasOf(workspace, brain);
  const home = atlas.regions.find(({ id }) => id === atlas.home.get(noteId));
  return home === undefined
    ? undefined
    : {
        label: home.name,
        link: { to: "/brain", search: { region: home.id } },
      };
};

/** Another note as the one this note belongs to, a link to its page. */
export const noteParent = (note: Note | undefined): NoteParent | undefined =>
  note === undefined
    ? undefined
    : {
        label: note.title,
        link: { to: "/brain/$noteId", params: { noteId: note.id } },
      };

/** "Week 49, 2026", from an ISO week (`2026-W49`). */
export const weekParts = (week: string): { week: number; year: number } => ({
  week: Number(week.slice(-2)),
  year: Number(week.slice(0, 4)),
});

/**
 * What a kind of note is called on a note's page, in the redesign's words
 * (a piece of work, a question); every other kind as the brain calls it.
 * Render with `i18n._(...)`.
 */
export const kindWord = (kind: NoteKind): MessageDescriptor => {
  if (kind === "candidate") {
    return msg({
      message: "Piece of work",
      context: "a kind of note in the brain: work a team does",
    });
  }
  if (kind === "gap") {
    return msg({
      message: "Question",
      context: "a kind of note in the brain: something it does not know yet",
    });
  }
  return kindLabel[kind];
};

/**
 * Source `sourceId` as the brain names it: its note's title (in the
 * reader's language, or that it was removed from the brain: a removed
 * source stays a note), linked to its page; a source the brain keeps no
 * note of (an import or run log past the kickoff) by its title alone;
 * nothing for one the reader has not been given.
 */
export const sourceRef = (
  workspace: Workspace,
  byId: ReadonlyMap<string, Note>,
  sourceId: string
): NoteRef | undefined => {
  const note = byId.get(sourceId);
  if (note !== undefined) {
    return { label: note.title, to: note.id };
  }
  const source = workspace.sources.find(({ id }) => id === sourceId);
  return source === undefined ? undefined : { label: source.title };
};

/**
 * `ids` as links to their notes, each by its title; a team the brain keeps
 * no note of by its name alone, unlinked; anything else left out, never
 * shown by its bare id.
 */
export const noteRefs = (
  ids: readonly string[],
  byId: ReadonlyMap<string, Note>,
  workspace: Workspace
): NoteRef[] =>
  ids.flatMap((id) => {
    const note = byId.get(id);
    if (note !== undefined) {
      return [{ label: note.title, to: note.id }];
    }
    const team = workspace.teams.find((each) => each.id === id);
    return team === undefined ? [] : [{ label: team.name }];
  });
