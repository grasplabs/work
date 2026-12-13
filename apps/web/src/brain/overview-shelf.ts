import type { Workspace } from "@grasp-os/shared/brain";
import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";

import { formatList } from "../format.ts";
import { spacesOf } from "./brain-atlas.ts";
import type { Atlas } from "./brain-atlas.ts";
import { kindLabel } from "./brain.ts";
import type { Brain, Note, NotePoint } from "./brain.ts";

// The Brain's overview as a shelf (brain-overview.tsx): the pages of each space, each drawn as a
// sheet of paper tucked in a pocket (page-card.tsx). A page says two different things in its two
// places, never one sentence twice: under the pocket its lead, a team's "What it does" in the
// admin's own words or else the first sentence of its summary; on the sheet in the pocket the
// rest of the page, the summary's other sentences, its points and what is still open. All of it
// is read from the note as the Brain built it.

/** A line on a page's sheet: its summary's prose, one of its points, or something still open. */
export type SheetLine =
  | { kind: "prose"; text: string }
  | { kind: "point"; label: string; text: string }
  | { kind: "open"; text: string };

/** One page on the shelf. */
export interface ShelfPage {
  note: Note;
  /** Under the pocket: what the page is, in a line. "" when the page says nothing of itself. */
  lead: string;
  /** On the sheet in the pocket: the rest of the page, in its order, never the lead again. */
  sheet: SheetLine[];
  /** The day it last changed, as an ISO date; "" when nothing on it is dated. */
  updated: string;
  /** Its words, folded, for the search. */
  words: string;
}

/** A space on the shelf, with its pages. */
export interface Shelf {
  /** Its space's id (`BrainSpace`); "tools" for the tools and systems, which sit beside every space. */
  id: string;
  name: string;
  /** What it holds, where its pages' titles don't say it already: a group of teams' line names them. */
  about?: string;
  pages: ShelfPage[];
  /** The latest day any page in it changed; "" when none is dated. */
  updated: string;
  /** Every page changed that same day, so it is said once, for the space. */
  oneDay: boolean;
}

/** Text as the search compares it: lower case, without accents, so "Überweisung" is found by "uberw". */
export const fold = (text: string): string =>
  text
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLocaleLowerCase(i18n.locale);

/** Whether a page holds every word typed, anywhere in it. */
export const pageMatches = (page: ShelfPage, query: string): boolean =>
  fold(query)
    .split(/\s+/u)
    .filter((word) => word !== "")
    .every((word) => page.words.includes(word));

/** A text's sentences, as the reader's language ends them. */
const sentencesOf = (text: string): string[] =>
  Array.from(
    new Intl.Segmenter(i18n.locale, { granularity: "sentence" }).segment(text),
    ({ segment }) => segment.trim()
  ).filter((sentence) => sentence !== "");

/** What a point says: its references' words, as a list. */
const pointText = (point: NotePoint): string =>
  formatList(
    point.refs.map((ref) => ref.label.trim()).filter((label) => label !== "")
  );

/** The latest of some ISO dates; "" when there are none. */
const latestOf = (dates: readonly string[]): string => {
  let latest = "";
  for (const date of dates) {
    if (date > latest) {
      latest = date;
    }
  }
  return latest;
};

/** What a team does, as the company's admin described it. */
const teamDoes = (ws: Workspace, note: Note): string =>
  note.kind === "team"
    ? (ws.teams.find((team) => team.id === note.id)?.does ?? "").trim()
    : "";

/** A note as a page on the shelf: its lead under the pocket, the rest of it on the sheet. */
export const shelfPage = (
  ws: Workspace,
  note: Note,
  space: string
): ShelfPage => {
  const does = teamDoes(ws, note);
  const summary = sentencesOf(
    note.summary.trim() === "" ? (note.article?.[0] ?? "") : note.summary
  );
  const [first = "", ...rest] = summary;
  const lead = does === "" ? first : does;
  // Each sentence once: a line that says what the lead or an earlier line said is left out.
  const said = new Set([lead]);
  const sheet: SheetLine[] = [];
  const add = (line: SheetLine) => {
    if (line.text === "" || said.has(line.text)) {
      return;
    }
    said.add(line.text);
    sheet.push(line);
  };
  for (const text of does === "" ? rest : summary) {
    add({ kind: "prose", text });
  }
  for (const point of note.points) {
    add({ kind: "point", label: point.label, text: pointText(point) });
  }
  for (const text of note.open) {
    add({ kind: "open", text });
  }
  const words = [
    note.title,
    lead,
    i18n._(kindLabel[note.kind]),
    space,
    ...sheet.flatMap((line) =>
      line.kind === "point" ? [line.label, line.text] : [line.text]
    ),
  ].join("\n");
  return {
    note,
    lead,
    sheet,
    updated: latestOf(note.timeline.map((event) => event.date)),
    words: fold(words),
  };
};

/** A space with its pages, and the day they last changed. */
const shelfOf = (
  ws: Workspace,
  id: Shelf["id"],
  name: string,
  about: string | undefined,
  notes: Note[]
): Shelf => {
  const pages = notes.map((note) => shelfPage(ws, note, name));
  const updated = latestOf(pages.map((page) => page.updated));
  return {
    id,
    name,
    ...(about === undefined || about === "" ? {} : { about }),
    pages,
    updated,
    oneDay: pages.every((page) => page.updated === updated),
  };
};

/** Whether a note is a page of its own, as a space counts them (`spacePageCount`): not an open question, not a folder of sources. */
const isPage = (note: Note): boolean =>
  note.kind !== "gap" && note.kind !== "channel";

/**
 * The shelf: each space that holds a page, in the brain's order (the company in front, then the
 * groups of teams), with the tools and systems last, as the Brain's sidebar lists them. The
 * sources are the Library's, not a space's.
 */
export const shelvesOf = (
  ws: Workspace,
  atlas: Atlas,
  brain: Brain
): Shelf[] => {
  const spaces = spacesOf(ws, atlas)
    .filter((each) => each.id !== "stem" && each.name !== "")
    .map((each) =>
      shelfOf(
        ws,
        each.id,
        each.name,
        // A group of teams says what it holds by naming them: its cards name them already.
        each.id === "frontal" ? each.does : undefined,
        each.notes.filter(isPage)
      )
    );
  const tools = brain.notes.filter(
    (note) => note.kind === "tool" || note.kind === "app"
  );
  return [
    ...spaces,
    ...(tools.length === 0
      ? []
      : [
          shelfOf(
            ws,
            "tools",
            t`Tools & Systems`,
            t`Applications and systems across teams`,
            tools
          ),
        ]),
  ].filter((shelf) => shelf.pages.length > 0);
};
