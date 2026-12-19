import { describe, expect, it } from "vite-plus/test";

import {
  endsAddress,
  firstProblem,
  movedTo,
  problemOf,
  readAddresses,
  withAddresses,
} from "./home-recipients.ts";

describe("the people on a line", () => {
  it.each([
    [
      "ann@acme.example, ben@acme.example",
      ["ann@acme.example", "ben@acme.example"],
    ],
    [
      "ann@acme.example;ben@acme.example\ncas@acme.example",
      ["ann@acme.example", "ben@acme.example", "cas@acme.example"],
    ],
    [
      '"Jansen, Ann" <ann@acme.example>, Ben <ben@acme.example>',
      ["ann@acme.example", "ben@acme.example"],
    ],
    ["Ann <mailto:ann@acme.example>", ["ann@acme.example"]],
    [" , ;\n", []],
    ["ann@", ["ann@"]],
  ])("reads %j", (written, addresses) => {
    expect(readAddresses(written)).toStrictEqual(addresses);
  });

  it("ends an address at a comma, but not at one in a name", () => {
    expect(endsAddress("ann@acme.example,")).toBeTruthy();
    expect(endsAddress('"Jansen, Ann')).toBeFalsy();
    expect(endsAddress('"Jansen, Ann" <ann@acme.example>')).toBeFalsy();
  });

  it("puts people in at a place, nobody twice", () => {
    expect(
      withAddresses(
        ["a@x.example", "b@x.example"],
        ["B@x.example", "c@x.example", "C@x.example"],
        1
      )
    ).toStrictEqual(["a@x.example", "c@x.example", "b@x.example"]);
  });

  it("puts someone on one line alone, whatever lines had them", () => {
    expect(
      movedTo(
        {
          to: ["ann@acme.example", "ben@acme.example"],
          cc: ["Ben@acme.example"],
          bcc: ["cas@acme.example"],
        },
        "ben@acme.example",
        "bcc"
      )
    ).toStrictEqual({
      to: ["ann@acme.example"],
      cc: [],
      bcc: ["cas@acme.example", "ben@acme.example"],
    });
  });

  it("finds an address that isn't whole, and one on two lines at the later one", () => {
    const people = {
      to: ["ann@acme.example"],
      cc: ["ben", "Ann@acme.example"],
      bcc: [],
    };
    expect(problemOf("ann@acme.example", "to", people)).toBeUndefined();
    expect(problemOf("Ann@acme.example", "cc", people)).toStrictEqual({
      kind: "twice",
      line: "to",
    });
    expect(firstProblem(people)).toStrictEqual({
      address: "ben",
      problem: { kind: "unfinished" },
    });
    expect(
      firstProblem({ to: ["ann@acme.example"], cc: [], bcc: [] })
    ).toBeUndefined();
  });
});
