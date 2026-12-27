import { describe, expect, it } from "vite-plus/test";

import { bindingTargetSchema } from "../src/binding-approvals.ts";

const taken = (decider: string) =>
  bindingTargetSchema.safeParse({ kind: "decision", deciders: [decider] })
    .success;

describe("who an approved decision names", () => {
  it("is whoever a workflow's decision can ask, and nobody a run would refuse", () => {
    expect({
      person: taken("person:u_1-a"),
      team: taken("team:finance"),
      role: taken("role:admin"),
      unknownRole: taken("role:owner"),
      dottedTeam: taken("team:a.b"),
    }).toStrictEqual({
      person: true,
      team: true,
      role: true,
      unknownRole: false,
      dottedTeam: false,
    });
  });
});
