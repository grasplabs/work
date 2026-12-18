import type { Source, Statement, StatementKind } from "@grasp-os/shared/brain";
import {
  heardOn,
  isBoardInterview,
  speakerTeamIdOf,
} from "@grasp-os/shared/brain";

import type { Place } from "./transcript.ts";

/**
 * What a note's page says about its statements: who they came from, when it was last heard, and
 * how many there are of each kind. Nothing here is ranked or scored.
 */

export interface StatementRow {
  statement: Statement;
  place: Place;
  /**
   * Who said it as the company may read it (witness.ts `labelOf`): a role
   * five or more in the team have, else the team; none for a document.
   */
  who?: string | undefined;
}

/** Someone the team was heard through in an interview, as the source names them. */
export interface Interviewee {
  sourceId: string;
  /** What the source calls them: "Finance assistant 1", or the stakeholder's role. Grasp keeps no names. */
  label: string;
  /** Their role. */
  role: string;
  /** Initials for the banner, numbered where several share a role: "FA1". */
  initials: string;
  /** How they were interviewed, as the source says it: "Live, 45 minutes", "Chat interview". */
  how?: string;
  /** ISO date. */
  date: string;
  stakeholder: boolean;
}

export interface Kern {
  /** Everyone interviewed whose words are here, the stakeholder first, then by date. */
  interviewed: Interviewee[];
  /** The date of the newest source the statements came from, as an ISO date. */
  lastHeard?: string;
  /** How many statements of each kind, in the order kinds are counted elsewhere. */
  counts: { kind: StatementKind; count: number }[];
}

const initialsOf = (role: string): string =>
  role
    .split(" ")
    .map((word) => word.charAt(0).toUpperCase())
    .join("")
    .slice(0, 2);

const trailingNumber = /\d+$/u;

/**
 * Who a source heard, as one person: an employee's interview names them by role and number ("Chat
 * interview: Finance assistant 1"), a stakeholder's by role alone. Initials carry the number, so
 * two finance assistants are told apart.
 */
const intervieweeOf = (source: Source): Interviewee => {
  const stakeholder = source.interviewee === "stakeholder";
  const role = source.who ?? "";
  const label =
    stakeholder || source.interviewee === undefined
      ? role
      : (source.title.split(": ").at(-1) ?? role);
  const number = trailingNumber.exec(label)?.[0] ?? "";
  return {
    sourceId: source.id,
    label,
    role,
    initials: `${initialsOf(role)}${number}`,
    how: source.how,
    date: source.date,
    stakeholder,
  };
};

/**
 * The team's own interviews the statements came from, one person each, the stakeholder first: not
 * another team's, whose people may name this team too, nor the board's (`isBoardInterview`), nor a
 * chat, whoever it names as its interviewee. One naming no interviewee outside the board's is one
 * of the team's people, as a member's pool of it reads.
 */
const interviewedIn = (teamId: string, rows: StatementRow[]): Interviewee[] => {
  const sources = [
    ...new Map(
      rows.map((row) => [row.place.source.id, row.place.source])
    ).values(),
  ].filter(
    (source) =>
      source.kind === "interview" &&
      !isBoardInterview(source) &&
      speakerTeamIdOf(source) === teamId
  );
  return sources
    .map(intervieweeOf)
    .toSorted(
      (a, b) =>
        Number(b.stakeholder) - Number(a.stakeholder) ||
        a.date.localeCompare(b.date)
    );
};

const countOrder: StatementKind[] = [
  "timeSink",
  "blocker",
  "handover",
  "wish",
  "goal",
  "rule",
  "tool",
];

export const kernOf = (noteId: string, rows: StatementRow[]): Kern => {
  const dates = rows
    .map((row) => heardOn(row.statement, row.place.source))
    .toSorted();
  return {
    interviewed: interviewedIn(noteId, rows),
    lastHeard: dates.at(-1),
    counts: countOrder.flatMap((kind) => {
      const count = rows.filter((row) => row.statement.kind === kind).length;
      return count > 0 ? [{ kind, count }] : [];
    }),
  };
};

/** The longest a sentence of a summary may be to stand as a fact of its own under a note's title. */
const FACT_LENGTH = 32;

/** The most facts a summary may stand as: more reads as text. */
const MOST_FACTS = 3;

/** A sentence's full stop at its end. */
const fullStop = /\.$/u;

/**
 * A summary as the few short facts it says, each a sentence without its full stop ("9 people. Not
 * interviewed yet." is "9 people" and "Not interviewed yet"), split as `locale` splits sentences;
 * none when it is text to be read as a sentence: longer, or more than a few.
 */
export const summaryFacts = (
  summary: string,
  locale: string
): string[] | undefined => {
  const sentences = [
    ...new Intl.Segmenter(locale, { granularity: "sentence" }).segment(summary),
  ]
    .map(({ segment }) => segment.trim().replace(fullStop, ""))
    .filter((sentence) => sentence !== "");
  return sentences.length > 0 &&
    sentences.length <= MOST_FACTS &&
    sentences.every((sentence) => sentence.length <= FACT_LENGTH)
    ? sentences
    : undefined;
};
