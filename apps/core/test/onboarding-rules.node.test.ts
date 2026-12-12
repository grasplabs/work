import { addWorkingDays } from "@grasp-os/shared/admin/org-record";
import type { Plan, Roster } from "@grasp-os/shared/onboarding";
import { describe, expect, it } from "vite-plus/test";

import {
  agreementsIn,
  dueLinks,
  leadsTalked,
  progressOf,
  teamHold,
} from "../src/onboarding/rules.ts";
import type {
  InterviewState,
  LinkFacts,
  TeamCount,
} from "../src/onboarding/rules.ts";

// The onboarding's rules (src/onboarding/rules.ts): whose links are due,
// and what the company's admin may see. Pure logic, so tested on its own.
// How it can go wrong:
//
// - A link out too early: before its team's moment, before the lead had
//   their say, for someone away or in a team that doesn't take part.
// - A link that never goes: a lead who never talks holds the team forever.
// - Numbers that single someone out: a small team's, or numbers that move
//   the moment someone agrees.

const person = (id: string, team: string, away = false) => ({
  id,
  name: `Name of ${id}`,
  email: `${id}@acme.test`,
  team,
  title: "",
  away,
});

/** Sales, led by Lea, with five more; Ops, without a lead, with two. */
const roster: Roster = {
  teams: [
    { id: "sales", name: "Sales", lead: "lea", does: "", off: false },
    { id: "ops", name: "Ops", lead: null, does: "", off: false },
    { id: "legal", name: "Legal", lead: null, does: "", off: true },
  ],
  people: [
    person("lea", "sales"),
    person("sam", "sales"),
    person("sid", "sales"),
    person("sue", "sales"),
    person("sy", "sales"),
    person("sal", "sales", true),
    person("oli", "ops"),
    person("ona", "ops"),
    person("lou", "legal"),
  ],
};

/** Monday 12 October 2026. */
const plan: Plan = { start: "2026-10-12", days: 14 };

const nothing: LinkFacts = {
  sent: new Set(),
  interviews: new Map(),
  mapped: new Set(),
  unconfirmed: { teams: new Set(), people: new Set() },
};

const at = (day: string, time = "09:00:00") => `${day}T${time}.000Z`;

const completed = (
  ...people: [string, string][]
): Map<string, InterviewState> =>
  new Map(
    people.map(([id, when]) => [
      id,
      { person: id, startedAt: when, completedAt: when },
    ])
  );

describe("whose links are due", () => {
  it("sends nothing without a plan, and nothing before its moment", () => {
    expect(dueLinks(roster, null, nothing, at("2026-10-12"))).toStrictEqual([]);
    expect(
      dueLinks(roster, plan, nothing, at("2026-10-11", "23:59:59"))
    ).toStrictEqual([]);
  });

  it("sends the lead's on the start day, and a team without a lead at once, never anyone away or off", () => {
    expect(dueLinks(roster, plan, nothing, at("2026-10-12"))).toStrictEqual([
      "lea",
      "oli",
      "ona",
    ]);
  });

  it("sends every lead's on the start day when a team has several, the rest still waiting for the first", () => {
    const twoLeads: Roster = {
      ...roster,
      teams: roster.teams.map((team) =>
        team.id === "sales" ? { ...team, coLeads: ["sue"] } : team
      ),
    };
    expect(dueLinks(twoLeads, plan, nothing, at("2026-10-12"))).toStrictEqual([
      "lea",
      "sue",
      "oli",
      "ona",
    ]);
  });

  it("sends the team's once its lead agreed and the work is mapped", () => {
    const facts: LinkFacts = {
      ...nothing,
      sent: new Set(["lea", "oli", "ona"]),
      interviews: completed(["lea", at("2026-10-12")]),
      mapped: new Set(["sales"]),
    };
    expect(dueLinks(roster, plan, facts, at("2026-10-13"))).toStrictEqual([
      "sam",
      "sid",
      "sue",
      "sy",
    ]);
    // Agreed, but no map yet: they wait.
    expect(
      dueLinks(roster, plan, { ...facts, mapped: new Set() }, at("2026-10-13"))
    ).toStrictEqual([]);
  });

  it("sends the team's anyway three working days after the start, weekends not counted", () => {
    const facts: LinkFacts = {
      ...nothing,
      sent: new Set(["lea", "oli", "ona"]),
    };
    expect(addWorkingDays("2026-10-15", 3)).toBe("2026-10-20");
    expect(dueLinks(roster, plan, facts, at("2026-10-14"))).toStrictEqual([]);
    expect(dueLinks(roster, plan, facts, at("2026-10-15"))).toStrictEqual([
      "sam",
      "sid",
      "sue",
      "sy",
    ]);
  });

  it("holds a team planned later until its own moment, and a team not planned yet altogether", () => {
    const later: Plan = {
      ...plan,
      later: { ops: at("2026-10-19"), sales: null },
    };
    expect(dueLinks(roster, later, nothing, at("2026-10-12"))).toStrictEqual(
      []
    );
    expect(dueLinks(roster, later, nothing, at("2026-10-19"))).toStrictEqual([
      "oli",
      "ona",
    ]);
  });

  it("never sends a link twice", () => {
    const facts: LinkFacts = { ...nothing, sent: new Set(["lea"]) };
    expect(dueLinks(roster, plan, facts, at("2026-10-12"))).toStrictEqual([
      "oli",
      "ona",
    ]);
  });
});

/** `id`'s interview, finished at `completedAt`, as Sales's lead when their link went out. */
const ledSales = (
  id: string,
  completedAt: string
): [string, InterviewState] => [
  id,
  { person: id, startedAt: completedAt, completedAt, ledTeam: "sales" },
];

describe("why the rest of a team waits for its lead", () => {
  const leadsOut: LinkFacts = {
    ...nothing,
    sent: new Set(["lea", "oli", "ona"]),
  };
  const leadTalked: LinkFacts = {
    ...leadsOut,
    interviews: completed(["lea", at("2026-10-12")]),
  };

  it("waits for the lead's interview, then for the team's map, each at most until the third working day", () => {
    expect({
      lead: teamHold(roster, plan, leadsOut, "sales", at("2026-10-12")),
      map: teamHold(roster, plan, leadTalked, "sales", at("2026-10-13")),
      mapped: teamHold(
        roster,
        plan,
        { ...leadTalked, mapped: new Set(["sales"]) },
        "sales",
        at("2026-10-13")
      ),
      thirdDay: teamHold(roster, plan, leadsOut, "sales", at("2026-10-15")),
    }).toStrictEqual({
      lead: { why: "lead", until: "2026-10-15" },
      map: { why: "map", until: "2026-10-15" },
      mapped: null,
      thirdDay: null,
    });
    // The day it names is the day their links are due by themselves.
    expect(dueLinks(roster, plan, leadsOut, at("2026-10-15"))).toStrictEqual([
      "sam",
      "sid",
      "sue",
      "sy",
    ]);
  });

  it("counts the days from a team's own later moment, and holds nothing before it", () => {
    const later: Plan = { ...plan, later: { sales: at("2026-10-19") } };
    expect({
      before: teamHold(roster, later, leadsOut, "sales", at("2026-10-16")),
      after: teamHold(roster, later, leadsOut, "sales", at("2026-10-19")),
    }).toStrictEqual({
      before: null,
      after: { why: "lead", until: "2026-10-22" },
    });
  });

  it("holds nobody where nobody waits for the lead: a team without one, links sent by the admin or all out", () => {
    const everyone: LinkFacts = {
      ...leadsOut,
      sent: new Set(roster.people.map(({ id }) => id)),
    };
    expect({
      noLead: teamHold(roster, plan, leadsOut, "ops", at("2026-10-12")),
      opened: teamHold(
        roster,
        plan,
        { ...leadsOut, opened: new Set(["sales"]) },
        "sales",
        at("2026-10-12")
      ),
      allOut: teamHold(roster, plan, everyone, "sales", at("2026-10-12")),
      unconfirmed: teamHold(
        roster,
        plan,
        {
          ...leadsOut,
          unconfirmed: { teams: new Set(["sales"]), people: new Set() },
        },
        "sales",
        at("2026-10-12")
      ),
    }).toStrictEqual({
      noLead: null,
      opened: null,
      allOut: null,
      unconfirmed: null,
    });
  });

  it("still waits for the first lead when another lead of the team talked", () => {
    const twoLeads: Roster = {
      ...roster,
      teams: roster.teams.map((team) =>
        team.id === "sales" ? { ...team, coLeads: ["sue"] } : team
      ),
    };
    const sueTalked: LinkFacts = {
      ...leadsOut,
      sent: new Set(["lea", "sue", "oli", "ona"]),
      interviews: new Map([ledSales("sue", at("2026-10-12"))]),
    };
    expect({
      // The admin's numbers count Sue as Sales's lead who talked.
      counted: leadsTalked(
        twoLeads,
        sueTalked.interviews,
        at("2026-10-13")
      ).has("sales"),
      held: teamHold(twoLeads, plan, sueTalked, "sales", at("2026-10-13")),
    }).toStrictEqual({
      counted: true,
      held: { why: "lead", until: "2026-10-15" },
    });
  });
});

const counts = (
  ...rows: [team: string, day: string, asked: number, talked: number][]
): TeamCount[] =>
  rows.map(([team, day, asked, talked]) => ({ team, day, asked, talked }));

describe("what the company's admin sees", () => {
  it("shows every team that takes part its numbers, however few were asked or talked, and one left out none", () => {
    const progress = progressOf(
      roster,
      new Map(),
      counts(
        ["sales", "2026-10-12", 5, 3],
        ["ops", "2026-10-12", 2, 1],
        ["legal", "2026-10-12", 1, 1]
      ),
      at("2026-10-14")
    );
    const [sales, ops, legal] = progress.teams;
    expect({ sales, ops, legal }).toMatchObject({
      sales: { people: 6, talked: 3, asked: 5 },
      ops: { people: 2, talked: 1, asked: 2 },
      legal: { talked: null, asked: null },
    });
    // Together, the teams that take part.
    expect(progress).toMatchObject({ talked: 4, asked: 7 });
  });

  it("moves its numbers once a day", () => {
    const tallies = counts(
      ["sales", "2026-10-12", 5, 3],
      ["sales", "2026-10-14", 0, 1]
    );
    const morning = progressOf(
      roster,
      new Map(),
      tallies,
      at("2026-10-14", "07:00:00")
    );
    const noon = progressOf(
      roster,
      new Map(),
      tallies,
      at("2026-10-14", "12:00:00")
    );
    const tomorrow = progressOf(roster, new Map(), tallies, at("2026-10-15"));
    expect(noon.talked).toBe(morning.talked);
    expect(noon.asOf).toBe("2026-10-14");
    expect(tomorrow.talked).toBe(morning.talked + 1);
  });

  it("moves no number when the roster changes: someone marked away or gone", () => {
    const tallies = counts(["sales", "2026-10-12", 5, 3]);
    const edited: Roster = {
      ...roster,
      people: roster.people
        .filter(({ id }) => id !== "sid")
        .map((one) => (one.id === "sam" ? { ...one, away: true } : one)),
    };
    const before = progressOf(roster, new Map(), tallies, at("2026-10-14"));
    const after = progressOf(edited, new Map(), tallies, at("2026-10-14"));
    expect(after.teams[0]).toMatchObject({
      talked: before.teams[0]?.talked,
      asked: before.teams[0]?.asked,
    });
    expect(after.talked).toBe(before.talked);
  });

  it("says whether each lead talked, and counts the leads apart", () => {
    const progress = progressOf(
      roster,
      new Map([
        [
          "lea",
          {
            person: "lea",
            startedAt: at("2026-10-12"),
            completedAt: at("2026-10-12"),
            ledTeam: "sales",
          },
        ],
      ]),
      [],
      at("2026-10-13")
    );
    expect(progress.teams[0]?.leadTalked).toBeTruthy();
    expect(progress).toMatchObject({ leadsTalked: 1, leads: 1 });
  });

  it("takes the first of two leads of a team to finish, to the minute", () => {
    const talked = leadsTalked(
      roster,
      new Map([
        ledSales("sam", at("2026-10-12", "15:00:00")),
        ledSales("lea", at("2026-10-12", "09:00:00")),
      ]),
      at("2026-10-13")
    );
    expect(talked.get("sales")).toStrictEqual({
      person: "lea",
      day: "2026-10-12",
    });
  });

  it("tells nothing of someone made a lead after their link went out", () => {
    // Sam talked as one of Sales; then the admin makes Sam the only
    // member and lead of a team of their own.
    const edited: Roster = {
      ...roster,
      teams: [
        ...roster.teams,
        { id: "solo", name: "Solo", lead: "sam", does: "", off: false },
      ],
      people: roster.people.map((one) =>
        one.id === "sam" ? { ...one, team: "solo" } : one
      ),
    };
    const progress = progressOf(
      edited,
      completed(["sam", at("2026-10-12")]),
      [],
      at("2026-10-14")
    );
    expect(progress.teams.find(({ id }) => id === "solo")).toMatchObject({
      leadTalked: false,
    });
    expect(progress).toMatchObject({ leadsTalked: 0 });
  });
});

describe("the agreements", () => {
  it("are in only with both agreements and the works council agreed or not there", () => {
    expect(agreementsIn(null)).toBeFalsy();
    expect(
      agreementsIn({ processing: true, assessment: true, council: "agreed" })
    ).toBeTruthy();
    expect(
      agreementsIn({ processing: true, assessment: true, council: "none" })
    ).toBeTruthy();
    expect(
      agreementsIn({ processing: true, assessment: true, council: "waiting" })
    ).toBeFalsy();
    expect(
      agreementsIn({ processing: true, assessment: false, council: "none" })
    ).toBeFalsy();
  });

  it("wait only for the ones asked of the company, and for nothing where none is", () => {
    const onlyProcessing = {
      processing: true,
      assessment: false,
      council: "waiting" as const,
    };
    expect({
      asked: agreementsIn(onlyProcessing, ["processing"]),
      alsoCouncil: agreementsIn(onlyProcessing, ["processing", "council"]),
      notTheOne: agreementsIn(onlyProcessing, ["assessment"]),
      noneAsked: agreementsIn(null, []),
      noneGiven: agreementsIn(null, ["processing"]),
    }).toStrictEqual({
      asked: true,
      alsoCouncil: false,
      notTheOne: false,
      noneAsked: true,
      noneGiven: false,
    });
  });
});
