import type { Workspace } from "@grasp-os/shared/brain";
import { describe, expect, it } from "vite-plus/test";

import { atlasOf } from "./brain-atlas.ts";
import type { Atlas, AtlasRegion } from "./brain-atlas.ts";
import { brainMarks, regionMarks } from "./brain-marks.ts";
import type { RegionMarks } from "./brain-marks.ts";
import { inside, outlinePolygon } from "./brain-outline.ts";
import { buildBrain } from "./brain.ts";
import { testWorkspace } from "./test-workspace.ts";

// Where the still drawing puts each mark: one for every note a region
// holds and a diamond for every question still open there, inside the
// region's outline, never two in one place, and each in the same place
// however core orders what it sends.

const atlasFrom = (ws: Workspace): Atlas => atlasOf(ws, buildBrain(ws));

/** Every mark and diamond of a region, as where it stands. */
const spots = (marks: RegionMarks) => [
  ...marks.marks.map((mark) => ({ id: mark.noteId, x: mark.x, y: mark.y })),
  ...marks.questions.map((question) => ({
    id: question.id,
    x: question.x,
    y: question.y,
  })),
];

/** What a region holds that the drawing marks: its notes but the ways of collecting, which are groups. */
const marked = (region: AtlasRegion): string[] =>
  region.notes.filter((note) => note.kind !== "channel").map((note) => note.id);

/** The workspace as core might send it in another order: every list turned round but what was said, whose order is when it was told (the team that told a piece of work first is its team). */
const reordered = (ws: Workspace): Workspace => ({
  ...ws,
  teams: ws.teams.toReversed(),
  candidates: ws.candidates.toReversed(),
  sources: ws.sources.toReversed(),
  gaps: ws.gaps.toReversed(),
  goals: ws.goals.toReversed(),
});

/** The test company with a team on its staff list that nobody has talked to yet. */
const withUnheardTeam = (ws: Workspace): Workspace => ({
  ...ws,
  teams: [
    ...ws.teams,
    {
      id: "team-legal",
      name: "Legal",
      sourceId: "src-directory",
      counts: [{ sourceId: "src-directory", date: "2026-08-20", people: 4 }],
      stakeholders: [],
    },
  ],
  teamGroups: ws.teamGroups.map((group, at) =>
    at === 0 ? { ...group, teamIds: [...group.teamIds, "team-legal"] } : group
  ),
});

/** A region of `ws`'s atlas by name. */
const regionNamed = (atlas: Atlas, name: string): AtlasRegion => {
  const found = atlas.regions.find((region) => region.name === name);
  if (found === undefined) {
    throw new Error(`No region ${name}`);
  }
  return found;
};

/** Where each mark of `atlas` stands, by what it marks. */
const placesIn = (atlas: Atlas) =>
  new Map(
    brainMarks(atlas).flatMap((marks) =>
      spots(marks).map((spot) => [spot.id, `${spot.x},${spot.y}`])
    )
  );

describe(brainMarks, () => {
  it("marks every note of each region once and every question still open there once, inside the region, none on another", () => {
    const atlas = atlasFrom(testWorkspace());
    const regions = brainMarks(atlas);
    const read = regions.map((marks) => {
      const region = atlas.regions.find((each) => each.id === marks.region);
      const polygon = outlinePolygon(marks.region);
      const all = spots(marks);
      const nearest = Math.min(
        ...all.flatMap((one, at) =>
          all
            .slice(at + 1)
            .map((other) => Math.hypot(one.x - other.x, one.y - other.y))
        )
      );
      return {
        region: marks.region,
        notes: marks.marks.map((mark) => mark.noteId).toSorted(),
        questions: marks.questions.map((question) => question.id).toSorted(),
        inside: all.every((spot) => inside(polygon, spot)),
        apart: all.length < 2 || nearest >= marks.pitch * 0.99,
        expected: {
          notes: region === undefined ? [] : marked(region).toSorted(),
          questions: (region?.open ?? []).map((each) => each.id).toSorted(),
        },
      };
    });
    expect(
      read.map(({ region, notes, questions, inside: within, apart }) => ({
        region,
        notes,
        questions,
        within,
        apart,
      }))
    ).toStrictEqual(
      read.map(({ region, expected }) => ({
        region,
        ...expected,
        within: true,
        apart: true,
      }))
    );
  });

  it("puts each note in the same place however core orders what it sends", () => {
    const ws = testWorkspace();
    const asSent = placesIn(atlasFrom(ws));
    const turned = placesIn(atlasFrom(reordered(ws)));
    expect(Object.fromEntries(turned)).toStrictEqual(
      Object.fromEntries(asSent)
    );
  });

  it("says each note's state as the note has it, and gives a source none", () => {
    const ws = withUnheardTeam(testWorkspace());
    const atlas = atlasFrom(ws);
    const states = new Map(
      brainMarks(atlas).flatMap((marks) =>
        marks.marks.map((mark) => [mark.noteId, mark.state ?? "none"])
      )
    );
    const source = ws.sources.find((each) => states.has(each.id))?.id ?? "";
    expect({
      unheard: states.get("team-legal"),
      heard: states.get("team-service"),
      source: states.get(source),
    }).toStrictEqual({ unheard: "waiting", heard: "known", source: "none" });
  });

  it("draws a region past its room as a sample it says is one, keeping every question and what it is about", () => {
    const ws = testWorkspace();
    const team = ws.teamGroups[0]?.teamIds[0] ?? "";
    const [work] = ws.candidates;
    const [said] = ws.statements;
    if (work === undefined || said === undefined) {
      throw new Error("The test company has work and statements");
    }
    // Far more pieces of work than the region has room for, each told by the team.
    const many = Array.from({ length: 800 }, (_, at) => ({
      ...work,
      id: `work-many-${String(at)}`,
      name: `Piece of work ${String(at)}`,
    }));
    const crowded: Workspace = {
      ...ws,
      candidates: [...ws.candidates, ...many],
      statements: [
        ...ws.statements,
        ...many.map((each, at) => ({
          ...said,
          id: `said-many-${String(at)}`,
          candidateId: each.id,
          teamIds: [team],
        })),
      ],
    };
    const atlas = atlasFrom(crowded);
    const region = regionNamed(atlas, ws.teamGroups[0]?.name ?? "");
    const marks = regionMarks(region);
    const drawn = new Set(marks.marks.map((mark) => mark.noteId));
    expect({
      sample: marks.drawn < marks.total,
      counted: marks.total,
      shown: marks.marks.length + marks.questions.length,
      questions: marks.questions.length,
      beside: region.open.every((question) =>
        question.subjects.some((id) => drawn.has(id))
      ),
    }).toStrictEqual({
      sample: true,
      counted: marked(region).length + region.open.length,
      shown: marks.drawn,
      questions: region.open.length,
      beside: true,
    });
  });

  it("never puts two marks in one place, however many questions a region holds", () => {
    const atlas = atlasFrom(testWorkspace());
    const region = atlas.regions.find(
      (each) => each.group !== undefined && each.notes.length > 0
    );
    const work = region?.notes.find((note) => note.kind === "candidate");
    if (region === undefined || work === undefined) {
      throw new Error("The test company has a lobe with work in it");
    }
    const shapes = [60, 600, 6000].map((count) => {
      const notes = Array.from({ length: count }, (_, at) => ({
        ...work,
        id: `work-asked-${String(at)}`,
      }));
      const open = notes.map((note, at) => ({
        id: `gap-asked-${String(at)}`,
        noteId: `gap-asked-${String(at)}`,
        subjects: [note.id],
        place: region.id,
      }));
      const marks = regionMarks({
        ...region,
        notes: [...region.notes, ...notes],
        open: [...region.open, ...open],
      });
      const where = spots(marks);
      let nearest = Number.POSITIVE_INFINITY;
      for (const [at, one] of where.entries()) {
        for (const other of where.slice(at + 1)) {
          nearest = Math.min(
            nearest,
            Math.hypot(one.x - other.x, one.y - other.y)
          );
        }
      }
      const asked = marks.questions.length;
      const drawn = new Set(marks.marks.map((mark) => mark.noteId));
      const beside = marks.questions.filter((question) =>
        drawn.has(question.id.replace("gap-", "work-"))
      ).length;
      return {
        apart: nearest >= marks.pitch * 0.99,
        drawn: where.length === marks.drawn,
        questionsFirst:
          asked === Math.min(marks.drawn, open.length + region.open.length),
        theirNotesNext:
          beside >= Math.min(asked - region.open.length, marks.drawn - asked),
      };
    });
    expect(shapes).toStrictEqual(
      shapes.map(() => ({
        apart: true,
        drawn: true,
        questionsFirst: true,
        theirNotesNext: true,
      }))
    );
  });

  it("draws a sample of the questions alone when thousands are about one note, each in a place of its own", () => {
    const atlas = atlasFrom(testWorkspace());
    const region = atlas.regions.find(
      (each) => each.group !== undefined && each.notes.length > 0
    );
    const work = region?.notes.find((note) => note.kind === "candidate");
    if (region === undefined || work === undefined) {
      throw new Error("The test company has a lobe with work in it");
    }
    const shared = Array.from({ length: 20_000 }, (_, at) => ({
      id: `gap-shared-${String(at)}`,
      noteId: `gap-shared-${String(at)}`,
      subjects: [work.id],
      place: region.id,
    }));
    const marks = regionMarks({ ...region, open: [...region.open, ...shared] });
    const where = spots(marks);
    expect({
      notes: marks.marks.length,
      questions: marks.questions.length === marks.drawn,
      ownPlaces: new Set(where.map(({ x, y }) => `${x},${y}`)).size,
      total: marks.total,
    }).toStrictEqual({
      notes: 0,
      questions: true,
      ownPlaces: marks.drawn,
      total: region.notes.length + region.open.length + shared.length,
    });
  });
});
