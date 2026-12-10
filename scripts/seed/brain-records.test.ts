import {
  brainGapSubjects,
  brainRecordSchema,
  brainRecordsSchema,
  onboardingSourceIds,
} from "@grasp-os/shared/brain-records";
import type { BrainRecord } from "@grasp-os/shared/brain-records";
import {
  onlyForAsking,
  sharedWithTeam,
} from "@grasp-os/shared/interview-links";
import { minTeamShown, rosterSchema } from "@grasp-os/shared/onboarding";
import { describe, expect, it } from "vite-plus/test";

import {
  claims,
  drawingRecord,
  drawings,
  members,
  opinions,
  roster,
  teamKeys,
  tellerLines,
  teams,
} from "./brain-company.ts";
import {
  brainRecords,
  gapFates,
  goalLinks,
  inCalls,
  servingWorkflows,
} from "./brain-records.ts";

// The Brain's seed is data core checks only once a stack runs: these hold
// it to what core takes, so a record it would refuse fails here first.

const placing = {
  team: (key: string): string => `roster-${key}`,
  day: (daysAgo: number): string =>
    new Date(Date.UTC(2026, 5, 30) - daysAgo * 86_400_000)
      .toISOString()
      .slice(0, 10),
};

const records = brainRecords(placing);

/** How many records of `type` the seed adds. */
const countOf = (type: BrainRecord["type"]): number =>
  records.filter((record) => record.type === type).length;

/** What became of question `id`: open unless the seed settles it. */
const fateOf = (id: string): string =>
  gapFates.find(({ gap }) => gap === id)?.does ?? "open";

/** What a reference must be: a record of that type, or for `note` any a question may be about. */
type Named = BrainRecord["type"] | "note";

/** Every record `record` names besides itself, with the type it must have. */
const namedBy = (record: BrainRecord): { type: Named; id: string }[] => {
  const of = (type: Named, ids: readonly string[]) =>
    ids.map((id) => ({ type, id }));
  switch (record.type) {
    case "source": {
      return of("team", record.teamIds);
    }
    case "tool": {
      return [
        ...of("source", [record.sourceId]),
        ...of("team", record.teamIds),
      ];
    }
    case "statement": {
      return [
        ...of("source", [record.sourceId]),
        ...of("team", record.teamIds),
        ...of("tool", record.toolIds),
        ...of(
          "candidate",
          record.candidateId === undefined ? [] : [record.candidateId]
        ),
        ...of(
          "statement",
          record.followsUp === undefined ? [] : [record.followsUp]
        ),
      ];
    }
    case "team":
    case "goal": {
      return of("source", [record.sourceId]);
    }
    case "teamCount":
    case "stakeholder": {
      return [
        ...of("source", [record.sourceId]),
        ...of("team", [record.teamId]),
      ];
    }
    case "gap": {
      return [...of("source", [record.sourceId]), ...of("note", record.about)];
    }
    case "goalVersion": {
      return [
        ...of("source", [record.sourceId]),
        ...of("goal", [record.goalId]),
      ];
    }
    case "goalLink": {
      return of("goal", [record.goalId]);
    }
    case "candidate": {
      return [];
    }
    case "workflow":
    case "workflowVersion": {
      throw new Error(`The seed adds no ${record.type}`);
    }
    default: {
      return record satisfies never;
    }
  }
};

/** Whether a record of type `held` is what a reference of type `named` needs. */
const fits = (named: Named, held: BrainRecord["type"]): boolean =>
  named === "note"
    ? brainGapSubjects.some((subject) => subject === held)
    : named === held;

describe(brainRecords, () => {
  it("makes calls `brain.addRecords` takes", () => {
    for (const call of inCalls(records)) {
      expect(brainRecordsSchema.safeParse(call).error?.issues).toBeUndefined();
    }
  });

  it("gives every record an id of its own", () => {
    const ids = records.map(({ id }) => id);

    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toStrictEqual(
      []
    );
  });

  it("names only what the onboarding gives or an earlier record added, of the type it must be", () => {
    const held = new Map<string, BrainRecord["type"]>([
      ...[...onboardingSourceIds].map((id) => [id, "source"] as const),
      ...teamKeys.map((key) => [placing.team(key), "team"] as const),
    ]);
    const wrong: string[] = [];
    for (const record of records) {
      for (const { type, id } of namedBy(brainRecordSchema.parse(record))) {
        const found = held.get(id);
        if (found === undefined || !fits(type, found)) {
          wrong.push(`${record.id} names ${id} as a ${type}`);
        }
      }
      held.set(record.id, record.type);
    }

    expect(wrong).toStrictEqual([]);
  });

  it("with the interviews' claims and opinions, fills the Brain as its pictures show it", () => {
    expect({
      pieces: countOf("candidate"),
      // The admin's, then the teams' claims and the company's opinions,
      // which the onboarding gives the Brain beside them.
      statements: countOf("statement") + claims.length + opinions.length,
      tools: countOf("tool"),
      questions: countOf("gap"),
      goals: countOf("goal"),
      teams: countOf("team"),
    }).toStrictEqual({
      pieces: 40,
      statements: 143,
      tools: 18,
      questions: 13,
      goals: 6,
      teams: 1,
    });
  });

  it("says something of every kind", () => {
    const kinds = new Set(
      records.flatMap((record) =>
        record.type === "statement" ? [record.kind] : []
      )
    );

    expect([...kinds].toSorted()).toStrictEqual([
      "blocker",
      "goal",
      "handover",
      "rule",
      "timeSink",
      "tool",
      "wish",
    ]);
  });

  it("settles only questions it added, each owner and answerer a job on the staff list", () => {
    const gaps = records.flatMap((record) =>
      record.type === "gap" ? [record] : []
    );
    const jobs = new Set(members().map(({ title }) => title));
    const answerers = gapFates.flatMap((fate) =>
      fate.does === "answer" || fate.does === "redact" ? [fate.by] : []
    );

    expect(
      gapFates.filter(({ gap }) => !gaps.some(({ id }) => id === gap))
    ).toStrictEqual([]);
    expect(
      [...gaps.map(({ owner }) => owner), ...answerers].filter(
        (job) => !jobs.has(job)
      )
    ).toStrictEqual([]);
  });

  it("settles each question once at most", () => {
    const settled = gapFates.map(({ gap }) => gap);

    expect(
      settled.filter((gap, index) => settled.indexOf(gap) !== index)
    ).toStrictEqual([]);
  });

  it("leaves eight questions open, answers three, closes one and takes one answer away", () => {
    const gaps = records.filter((record) => record.type === "gap");
    const settled = gaps.map(({ id }) => fateOf(id));
    const tally = (fate: string): number =>
      settled.filter((each) => each === fate).length;

    expect({
      open: tally("open") + tally("ask"),
      answered: tally("answer"),
      closed: tally("close"),
      redacted: tally("redact"),
    }).toStrictEqual({ open: 8, answered: 3, closed: 1, redacted: 1 });
  });
});

describe(goalLinks, () => {
  const links = goalLinks({
    workflow: (name) => `wf-${name}`,
    day: placing.day,
  });

  it("links workflows to goals the seed sets, and leaves one goal unserved", () => {
    const goals = records.flatMap((record) =>
      record.type === "goal" ? [record.id] : []
    );
    const served = new Set(
      links.flatMap((link) => (link.type === "goalLink" ? [link.goalId] : []))
    );

    expect([...served].filter((goal) => !goals.includes(goal))).toStrictEqual(
      []
    );
    expect(goals.filter((goal) => !served.has(goal))).toHaveLength(1);
  });

  it("makes one call `brain.addRecords` takes, with ids of their own", () => {
    const ids = [...records, ...links].map(({ id }) => id);

    expect(brainRecordsSchema.safeParse(links).error?.issues).toBeUndefined();
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toStrictEqual(
      []
    );
    expect(new Set(servingWorkflows.map(({ name }) => name)).size).toBe(
      servingWorkflows.length
    );
  });
});

describe(roster, () => {
  it("has as many people in each team as talked in it", () => {
    const everyone = members();

    expect(
      teams.filter(
        ({ key, othersTalked }) =>
          othersTalked >
          everyone.filter((person) => person.team === key && !person.lead)
            .length
      )
    ).toStrictEqual([]);
  });

  it("has the tellers core lets the company's opinions stand on", () => {
    // Each team whose people talked has one teller, who backs every
    // opinion. Core counts as one who may back an opinion only someone
    // with an approved line left only counted anonymously, never one
    // shared as the team's nor one only for asking (`#anonymousLines`);
    // the company needs two more of them than the floor, and an opinion
    // the floor among its backers (`companyMayHaveOpinions`,
    // `opinionBackersMin` in apps/core/src/onboarding/company-opinions.ts).
    const tellers = teams.filter(({ othersTalked }) => othersTalked > 0);
    const anonymous = tellerLines.filter(
      ({ tag, share }) => share !== "team" && !onlyForAsking(tag, "own")
    );
    const shared = tellerLines.filter((line) => sharedWithTeam(line, "own"));

    expect(anonymous.length).toBeGreaterThan(0);
    expect(shared.length).toBeGreaterThan(0);
    expect(tellers.length).toBeGreaterThanOrEqual(minTeamShown + 2);
    expect(opinions.length).toBeGreaterThan(0);
  });

  it("is a staff list the onboarding takes, with a lead for every team", () => {
    const parsed = rosterSchema.parse(roster());

    expect(parsed.teams.filter(({ lead }) => lead === null)).toStrictEqual([]);
    expect(parsed.teams).toHaveLength(teams.length);
  });

  it("has someone who told the work of every team with a claim", () => {
    const told = new Set(
      teams.filter(({ othersTalked }) => othersTalked > 0).map(({ key }) => key)
    );

    expect(claims.filter(({ team }) => !told.has(team))).toStrictEqual([]);
  });

  it("draws work only for a team whose lead and whose people talked", () => {
    // Core keeps a drawing only while its team's map stands on its lead's
    // interview, and while someone in the team told its work.
    const drawable = new Set(
      teams
        .filter(
          ({ leadTalkedDaysAgo, othersTalked }) =>
            leadTalkedDaysAgo !== undefined && othersTalked > 0
        )
        .map(({ key }) => key)
    );

    expect(drawings.filter(({ team }) => !drawable.has(team))).toStrictEqual(
      []
    );
  });
});

describe(drawingRecord, () => {
  it("makes every drawing one core reads", () => {
    expect(() =>
      drawings.map((seed) =>
        drawingRecord(seed, {
          workflowId: `onb-wf-${seed.key}`,
          sourceId: "onb-src-team",
          date: placing.day(20),
        })
      )
    ).not.toThrow();
  });
});
