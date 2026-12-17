import { describe, expect, it } from "vite-plus/test";

import {
  addressError,
  endsAddress,
  readAddresses,
  withAddresses,
} from "./recipients.ts";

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

  it("says what is wrong only when something is", () => {
    expect(addressError(["ann@acme.example"])).toBeUndefined();
    expect(addressError(["ann@acme.example", "ben"])).toBe(
      "“ben” isn't a full address yet."
    );
    expect(addressError(["ann", "ben"])).toBe(
      "2 of these aren't full addresses yet."
    );
  });
});
