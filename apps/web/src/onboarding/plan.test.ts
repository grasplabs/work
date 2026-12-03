import { describe, expect, it } from "vite-plus/test";

import { roundsOf } from "./plan.ts";

const person = (id: string, team: string, name: string, away = false) => ({
  id,
  team,
  name,
  email: "",
  title: "",
  away,
});

const team = (
  id: string,
  name: string,
  lead: string | null,
  coLeads: string[] = []
) => ({
  id,
  name,
  lead,
  coLeads,
  does: "",
  off: false,
});

describe("who the plan reaches, and when", () => {
  it("has only the leads go when the list is only leads", () => {
    const roster = {
      teams: [team("t1", "Sales", "p1"), team("t2", "Finance", "p2")],
      people: [
        person("p1", "t1", "Sanne de Vries"),
        person("p2", "t2", "Pieter Jansen"),
      ],
    };
    expect(roundsOf(roster, { later: {} })).toStrictEqual({
      leadCount: 2,
      leads: ["Sanne", "Pieter"],
      others: 0,
      held: [],
      total: 2,
    });
  });

  it("has the leads go first and their teams after, and says which teams wait", () => {
    const roster = {
      teams: [team("t1", "Sales", "p1"), team("t2", "Finance", "p3")],
      people: [
        person("p1", "t1", "Sanne"),
        person("p2", "t1", "Noor"),
        person("p4", "t1", "Lea", true),
        person("p3", "t2", "Pieter"),
        person("p5", "t2", "Sam"),
      ],
    };
    expect(
      roundsOf(roster, { later: { t2: "2026-12-07T08:00:00.000Z" } })
    ).toStrictEqual({
      leadCount: 1,
      leads: ["Sanne"],
      others: 1,
      held: [{ teams: ["Finance"], at: "2026-12-07T08:00:00.000Z" }],
      total: 4,
    });
  });

  it("has everyone go at once in teams without a lead", () => {
    const roster = {
      teams: [team("t1", "Sales", null)],
      people: [person("p1", "t1", "Sanne"), person("p2", "t1", "Noor")],
    };
    expect(roundsOf(roster, null)).toMatchObject({ leadCount: 0, others: 2 });
  });
});
