import type { Source } from "@grasp-os/shared/brain";
import { describe, expect, it } from "vite-plus/test";

import { kernOf, summaryFacts } from "./article-kern.ts";
import type { StatementRow } from "./article-kern.ts";
import { buildBrain } from "./brain.ts";
import { testWorkspace } from "./test-workspace.ts";
import { placeOf } from "./transcript.ts";

// The prototype's tests of a note's kern, on the brain's test company: the
// same assertions, with its counts where the company differs.

/** A statement about Finance, as `source` heard it. */
const rowOf = (source: Source): StatementRow => ({
  statement: {
    id: `st-${source.id}`,
    kind: "blocker",
    text: "Invoices wait.",
    sourceId: source.id,
    teamIds: ["team-finance"],
    toolIds: [],
  },
  place: { source, context: [], own: 0 },
});

/** A statement heard in `id`, an employee's interview for Finance but as `fields` say. */
const heard = (id: string, fields: Partial<Source>): StatementRow =>
  rowOf({
    id,
    kind: "interview",
    title: `Interview: Clerk ${id}`,
    date: "2026-10-14",
    who: "Clerk",
    interviewee: "employee",
    teamIds: ["team-finance"],
    ...fields,
  });

describe(kernOf, () => {
  const ws = testWorkspace();
  const brain = buildBrain(ws);
  const rowsOf = (noteId: string): StatementRow[] =>
    (
      brain.notes.find((note) => note.id === noteId)?.statementIds ?? []
    ).flatMap((id) => {
      const statement = ws.statements.find((each) => each.id === id);
      const place = statement ? placeOf(statement, ws.sources) : undefined;
      return statement && place ? [{ statement, place }] : [];
    });

  it("counts the statements by kind, in the order kinds are counted elsewhere", () => {
    const kern = kernOf("team-finance", rowsOf("team-finance"));
    expect(kern.counts).toStrictEqual([
      { kind: "timeSink", count: 5 },
      { kind: "blocker", count: 1 },
      { kind: "wish", count: 2 },
      { kind: "goal", count: 1 },
    ]);
  });

  it("says when the team was last heard", () => {
    const kern = kernOf("team-finance", rowsOf("team-finance"));
    expect(kern.lastHeard).toBe("2026-09-20");
  });

  it("names everyone interviewed once, the stakeholder first, numbered where several share a role", () => {
    const people = kernOf("team-finance", rowsOf("team-finance")).interviewed;
    expect(people.map((person) => person.initials)).toStrictEqual([
      "C",
      "FA1",
      "FA2",
      "B1",
    ]);
    expect(people[0]).toMatchObject({
      label: "Controller",
      role: "Controller",
      stakeholder: true,
      how: "Live",
    });
    expect(people[1]).toMatchObject({
      label: "Finance assistant 1",
      role: "Finance assistant",
      stakeholder: false,
    });
  });

  it("names only the team’s own people, not those of other teams who name it", () => {
    const people = kernOf("team-mortgage", rowsOf("team-mortgage")).interviewed;
    expect(people).toHaveLength(2);
    expect(people[0]).toMatchObject({
      role: "Team lead mortgage advice",
      stakeholder: true,
    });
    expect(
      people.every(
        (person) =>
          ws.sources
            .find((source) => source.id === person.sourceId)
            ?.teamIds?.includes("team-mortgage") === true
      )
    ).toBeTruthy();
  });

  it("names no one heard in a chat, the board's interview, or an interview for another team or whose team is gone", () => {
    // Naming no interviewee, nor who: the board's in step 1, a team's
    // otherwise, named by its title as any of the team's people.
    const {
      interviewee: _employee,
      who: _who,
      ...unnamed
    } = heard("unnamed", {}).place.source;
    const people = kernOf("team-finance", [
      heard("own", {}),
      heard("chat", { kind: "chat" }),
      heard("other", { teamIds: ["team-legal", "team-finance"] }),
      heard("gone", { speakerTeamMissing: true }),
      rowOf({ ...unnamed, step: 2 }),
      rowOf({ ...unnamed, id: "board", step: 1 }),
    ]).interviewed;
    expect(
      people.map(({ sourceId, label }) => [sourceId, label])
    ).toStrictEqual([
      ["own", "Clerk own"],
      ["unnamed", "Clerk unnamed"],
    ]);
  });

  it("counts the rules a team works by as a kind of their own", () => {
    expect(
      kernOf("team-compliance", rowsOf("team-compliance")).counts.some(
        ({ kind }) => kind === "rule"
      )
    ).toBeTruthy();
  });
});

describe(summaryFacts, () => {
  it("stands a summary of a few short sentences as its facts, each without its full stop", () => {
    expect({
      en: summaryFacts("9 people. Not interviewed yet.", "en"),
      nl: summaryFacts("9 mensen. Nog niet geïnterviewd.", "nl"),
    }).toStrictEqual({
      en: ["9 people", "Not interviewed yet"],
      nl: ["9 mensen", "Nog niet geïnterviewd"],
    });
  });

  it("keeps a summary that says more as a sentence to read", () => {
    expect({
      long: summaryFacts(
        "Invoices come in by email and are matched to orders by hand every morning.",
        "en"
      ),
      many: summaryFacts("One. Two. Three. Four.", "en"),
      empty: summaryFacts("", "en"),
    }).toStrictEqual({ long: undefined, many: undefined, empty: undefined });
  });
});
