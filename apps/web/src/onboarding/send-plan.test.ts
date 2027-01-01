import { describe, expect, it } from "vite-plus/test";

import {
  choiceAgain,
  choiceHolds,
  choiceOfPlan,
  choiceShown,
  firstChoice,
  momentOf,
  mondayOf,
  planOf,
  replanOf,
  unchangedFrom,
  weeksOffered,
  workingWeek,
} from "./send-plan.ts";

// From the prototype's `lib/send-plan.test.ts`.

describe("a choice", () => {
  const choice = firstChoice("2026-10-05");

  it("starts at nine on the next working day, for every team", () => {
    expect(choice).toStrictEqual({
      day: "2026-10-06",
      time: "09:00",
      held: [],
      heldDay: null,
      heldTime: "09:00",
    });
    expect(choiceHolds(choice, ["a", "b"])).toBeTruthy();
  });

  it("becomes a plan with the moment on this device's clock", () => {
    const plan = planOf(choice, 14);
    expect(plan.start).toBe("2026-10-06");
    expect(plan.at).toBe(new Date("2026-10-06T09:00:00").toISOString());
    expect(plan.later).toBeUndefined();
  });

  it("keeps the teams left out for later, with or without a moment", () => {
    expect(planOf({ ...choice, held: ["b"] }, 14).later).toStrictEqual({
      b: null,
    });
    expect(
      planOf({ ...choice, held: ["b"], heldDay: "2026-10-12" }, 14).later
    ).toStrictEqual({ b: new Date("2026-10-12T09:00:00").toISOString() });
  });

  it("does not hold without a real moment or with nobody to send to, and no team held back stands in its way", () => {
    expect(choiceHolds({ ...choice, time: "" }, ["a"])).toBeFalsy();
    expect(
      choiceHolds({ ...choice, held: ["a", "b"] }, ["a", "b"])
    ).toBeFalsy();
    expect(
      choiceHolds({ ...choice, held: ["b"], heldDay: "2026-10-05" }, ["a", "b"])
    ).toBeTruthy();
    expect(momentOf("tomorrow", "09:00")).toBeNull();
  });

  it("comes back from the plan it made", () => {
    const later = { ...choice, held: ["b"], heldDay: "2026-10-12" };
    expect(choiceOfPlan(planOf(later, 14))).toStrictEqual(later);
    expect(choiceOfPlan({ start: "2026-10-06" })).toStrictEqual(choice);
  });

  it("holds back no team that no longer takes part", () => {
    const later = { ...choice, held: ["b", "legal"], heldDay: "2026-10-12" };
    expect(
      choiceShown(planOf(later, 14), "2026-10-05", ["a", "b"])
    ).toStrictEqual({ ...later, held: ["b"] });
  });
});

describe("the weeks the days are offered in", () => {
  it("shows the working days together, and on a weekend the week after", () => {
    expect({
      wednesday: mondayOf("2026-12-30"),
      monday: mondayOf("2026-12-28"),
      saturday: mondayOf("2027-01-02"),
      sunday: mondayOf("2027-01-03"),
      // Over the turn of the year.
      week: workingWeek("2026-12-28"),
    }).toStrictEqual({
      wednesday: "2026-12-28",
      monday: "2026-12-28",
      saturday: "2027-01-04",
      sunday: "2027-01-04",
      week: [
        "2026-12-28",
        "2026-12-29",
        "2026-12-30",
        "2026-12-31",
        "2027-01-01",
      ],
    });
  });

  it("offers this week and two years after it", () => {
    expect(weeksOffered("2026-11-25")).toStrictEqual({
      first: "2026-11-23",
      last: "2028-11-20",
    });
  });
});

describe("a plan saved again", () => {
  const north = new Date("2026-10-12T09:00:00").toISOString();
  const south = new Date("2026-10-14T13:30:00").toISOString();
  // Saved from somewhere else: 21 days, the first links at a moment with seconds, and two teams each at their own moment.
  const saved = {
    start: "2026-10-06",
    days: 21,
    at: "2026-10-06T07:00:30.000Z",
    later: { north, south, east: null },
  };

  it("changes nothing the admin did not change", () => {
    expect(replanOf(choiceOfPlan(saved), saved, 14)).toStrictEqual(saved);
  });

  it("keeps how long the interviews run, and each team's moment, when only the first day changes", () => {
    const choice = { ...choiceOfPlan(saved), day: "2026-10-07" };
    expect(replanOf(choice, saved, 14)).toStrictEqual({
      start: "2026-10-07",
      days: 21,
      at: new Date(`2026-10-07T${choice.time}:00`).toISOString(),
      later: { north, south, east: null },
    });
  });

  it("moves only the team the first day now comes after, where that is missed or picked later", () => {
    const teams = ["north", "south", "east", "west"];
    const missed = replanOf(choiceAgain(saved, "2026-10-12", teams), saved, 14);
    const picked = replanOf(
      { ...choiceOfPlan(saved), day: "2026-10-15" },
      saved,
      14
    );
    expect({
      missed: [missed.start, missed.later],
      picked: [picked.start, picked.later],
    }).toStrictEqual({
      // North's own day passed with the first; South's is still to come, and East has none.
      missed: [
        "2026-10-13",
        {
          north: new Date("2026-10-14T09:00:00").toISOString(),
          south,
          east: null,
        },
      ],
      picked: [
        "2026-10-15",
        {
          north: new Date("2026-10-16T09:00:00").toISOString(),
          south: new Date("2026-10-16T13:30:00").toISOString(),
          east: null,
        },
      ],
    });
  });

  it("gives a team newly held the moment shown, and every held team the moment the admin sets", () => {
    const shown = choiceOfPlan(saved);
    expect(
      replanOf({ ...shown, held: [...shown.held, "west"] }, saved, 14).later
    ).toStrictEqual({
      north,
      south,
      east: null,
      west: north,
    });
    const moved = new Date("2026-10-20T10:00:00").toISOString();
    expect(
      replanOf(
        { ...shown, heldDay: "2026-10-20", heldTime: "10:00" },
        saved,
        14
      ).later
    ).toStrictEqual({ north: moved, south: moved, east: moved });
  });

  it("is unchanged only as it was saved, the teams held in any order, and never where nothing was", () => {
    const teams = ["north", "south", "east", "west"];
    const shown = choiceShown(saved, "2026-10-05", teams);
    expect({
      same: unchangedFrom(shown, saved, teams),
      reordered: unchangedFrom(
        { ...shown, held: shown.held.toReversed() },
        saved,
        teams
      ),
      otherDay: unchangedFrom({ ...shown, day: "2026-10-07" }, saved, teams),
      otherHour: unchangedFrom({ ...shown, time: "10:00" }, saved, teams),
      oneHeldLess: unchangedFrom(
        { ...shown, held: shown.held.slice(1) },
        saved,
        teams
      ),
      laterMoved: unchangedFrom(
        { ...shown, heldDay: "2026-10-20" },
        saved,
        teams
      ),
      none: unchangedFrom(firstChoice("2026-10-05"), null, teams),
    }).toStrictEqual({
      same: true,
      reordered: true,
      otherDay: false,
      otherHour: false,
      oneHeldLess: false,
      laterMoved: false,
      none: false,
    });
  });

  it("is unchanged as shown when a team held in it no longer takes part", () => {
    const teams = ["north", "east", "west"];
    expect({
      unchanged: unchangedFrom(
        choiceShown(saved, "2026-10-05", teams),
        saved,
        teams
      ),
    }).toStrictEqual({ unchanged: true });
  });

  it("runs the usual days when there was no plan", () => {
    const choice = firstChoice("2026-10-05");
    expect(replanOf(choice, null, 14)).toStrictEqual(planOf(choice, 14));
  });
});
