import {
  brainRecordSchema,
  brainRecordsSchema,
  onboardingSourceIds,
} from "@grasp-os/shared/brain-records";
import type { BrainRecord } from "@grasp-os/shared/brain-records";
import { rosterSchema } from "@grasp-os/shared/onboarding";
import { describe, expect, it } from "vite-plus/test";

import {
  claims,
  drawingRecord,
  drawings,
  members,
  opinions,
  roster,
  teamKeys,
  teams,
} from "./brain-company.ts";
import {
  brainRecords,
  gapFates,
  goalLinks,
  inCalls,
  servingWorkflows,
  signingIn,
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

/** Every id `record` names besides its own. */
const namedBy = (record: BrainRecord): string[] => {
  switch (record.type) {
    case "source": {
      return record.teamIds;
    }
    case "tool": {
      return [record.sourceId, ...record.teamIds];
    }
    case "statement": {
      return [
        record.sourceId,
        ...record.teamIds,
        ...record.toolIds,
        ...(record.candidateId === undefined ? [] : [record.candidateId]),
        ...(record.followsUp === undefined ? [] : [record.followsUp]),
      ];
    }
    case "team":
    case "goal": {
      return [record.sourceId];
    }
    case "teamCount":
    case "stakeholder": {
      return [record.sourceId, record.teamId];
    }
    case "gap": {
      return [record.sourceId, ...record.about];
    }
    case "goalVersion": {
      return [record.sourceId, record.goalId];
    }
    case "goalLink": {
      return [record.goalId];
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

  it("names only what the onboarding gives or an earlier record added", () => {
    const held = new Set([
      ...onboardingSourceIds,
      ...teamKeys.map(placing.team),
    ]);
    const missing: string[] = [];
    for (const record of records) {
      missing.push(
        ...namedBy(brainRecordSchema.parse(record))
          .filter((id) => !held.has(id))
          .map((id) => `${record.id} names ${id}`)
      );
      held.add(record.id);
    }

    expect(missing).toStrictEqual([]);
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

  it("settles only questions it added, through someone who signs in", () => {
    const gaps = new Map(
      records.flatMap((record) =>
        record.type === "gap" ? [[record.id, record.owner] as const] : []
      )
    );
    const jobs = new Set(members().map(({ title }) => title));

    expect(gapFates.filter(({ gap }) => !gaps.has(gap))).toStrictEqual([]);
    expect(signingIn.filter((job) => !jobs.has(job))).toStrictEqual([]);
    expect(
      gapFates.filter(
        (fate) =>
          fate.does === "ask" && !signingIn.includes(gaps.get(fate.gap) ?? "")
      )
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
  it("is a staff list the onboarding takes, with a lead for every team", () => {
    const parsed = rosterSchema.parse(roster());

    expect(parsed.teams.filter(({ lead }) => lead === null)).toStrictEqual([]);
    expect(parsed.teams).toHaveLength(teams.length);
  });

  it("has someone who told the work of every team with a claim or a drawing", () => {
    const told = new Set(
      teams.filter(({ othersTalked }) => othersTalked > 0).map(({ key }) => key)
    );

    expect(
      [...claims, ...drawings].filter(({ team }) => !told.has(team))
    ).toStrictEqual([]);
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
