import { describe, expect, it } from "vite-plus/test";

import { speakerOf } from "../src/brain.ts";
import type { Team } from "../src/brain.ts";

/** A team whose counts each say how many hold "Clerk", on a day. */
const team = (id: string, counts: [date: string, clerks: number][]): Team => ({
  id,
  name: id,
  sourceId: "list",
  counts: counts.map(([date, people]) => ({
    sourceId: "list",
    date,
    people: 12,
    roles: [{ name: "Clerk", people }],
  })),
  stakeholders: [],
});

const named = (
  teams: readonly Team[],
  teamIds: string[] | undefined,
  who?: string,
  speakerTeamMissing?: true
) => {
  const speaker = speakerOf(teams, {
    teamIds,
    who,
    ...(speakerTeamMissing === undefined ? {} : { speakerTeamMissing }),
  });
  return speaker && [speaker.team.id, speaker.role];
};

describe("who gave a source, as the company may read it", () => {
  it("withholds a role when its count contradicts the team size or another count", () => {
    const office = team("office", [["2026-10-14", 5]]);
    const [count] = office.counts;
    if (!count) {
      throw new Error("Missing team count");
    }
    count.people = 4;
    expect(named([office], ["office"], "Clerk")).toStrictEqual([
      "office",
      null,
    ]);
    count.people = 12;
    count.roles?.push({ name: "Clerk", people: 2 });
    expect(named([office], ["office"], "Clerk")).toStrictEqual([
      "office",
      null,
    ]);
  });

  it("places them in the source's first team, named by a role only where five or more of it hold it by its newest count, and nowhere their team is lost or absent", () => {
    const four = team("four", [["2026-10-14", 4]]);
    const five = team("five", [["2026-10-14", 5]]);
    // Its newest by date, whatever order the counts came in.
    const shrunk = team("shrunk", [
      ["2026-10-21", 4],
      ["2026-10-14", 9],
    ]);
    // Of one day, the one added last.
    const sameDay = team("same-day", [
      ["2026-10-14", 9],
      ["2026-10-14", 2],
    ]);
    const teams = [four, five, shrunk, sameDay];
    expect([
      named(teams, ["five", "four"], "Clerk"),
      named(teams, ["four", "five"], "Clerk"),
      named(teams, ["shrunk"], "Clerk"),
      named(teams, ["same-day"], "Clerk"),
      named(teams, ["five"], "Controller"),
      named(teams, ["five"], ""),
      named(teams, ["five"]),
      named(teams, ["gone", "five"], "Clerk"),
      // Their own team is lost, the next it speaks for kept: never theirs.
      named(teams, ["five"], "Clerk", true),
      named(teams, [], "Clerk"),
      named(teams, undefined, "Clerk"),
    ]).toStrictEqual([
      ["five", "Clerk"],
      ["four", null],
      ["shrunk", null],
      ["same-day", null],
      ["five", null],
      ["five", null],
      ["five", null],
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});
