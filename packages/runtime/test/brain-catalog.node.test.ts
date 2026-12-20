import { describe, expect, it } from "vite-plus/test";

import { brainCatalog } from "../src/common/brain-catalog.ts";

describe("Brain requests and results at the SDK boundary", () => {
  it("accepts a connected passage with its citation and refuses access or evidence supplied by code", () => {
    const { input, output } = brainCatalog.recall;
    const request = {
      question: "Who supplies the part?",
      budget: { tokens: 2000 },
      asOf: "2026-03-14T23:59:59.999+01:00",
    };
    expect(input.parse(request)).toStrictEqual(request);
    expect(
      input.safeParse({ ...request, reader: { groups: ["company"] } }).success
    ).toBeFalsy();
    const passage = {
      source: { producer: "connected", id: "parts" },
      version: 1,
      position: 0,
      text: "Northwind supplies it.",
      whole: true,
      found: "words",
    };
    const pack = { items: [passage], notFound: [], truncated: false };
    expect(output.parse(pack)).toStrictEqual(pack);
    expect(
      output.safeParse({
        ...pack,
        items: [{ ...passage, readAt: request.asOf }],
      }).success
    ).toBeFalsy();
    expect(
      output.safeParse({
        ...pack,
        items: [{ ...passage, source: { producer: "sync", id: "personal" } }],
      }).success
    ).toBeFalsy();
  });

  it("checks a task before trimming it for skill selection", () => {
    const { input } = brainCatalog["skills.select"];
    expect(input.parse({ task: "  expense report  " })).toStrictEqual({
      task: "expense report",
    });
    for (const task of ["  ", "expense\uD800", ` ${"a".repeat(2000)}`]) {
      expect(input.safeParse({ task }).success).toBeFalsy();
    }
  });

  it("reads a selected skill by its exact reference and discards its description", () => {
    const reference = { scope: "company", name: "expenses", version: 2 };
    const { skills } = brainCatalog["skills.select"].output.parse({
      skills: [{ ...reference, description: "File an expense" }],
    });
    expect(
      brainCatalog["skills.read"].input.parse({ skill: skills[0] })
    ).toStrictEqual({
      skill: reference,
    });
    for (const name of ["", "Not valid", "double--hyphen", "x".repeat(65)]) {
      const skill = { ...reference, name };
      expect(
        brainCatalog["skills.read"].input.safeParse({ skill }).success
      ).toBeFalsy();
      expect(
        brainCatalog["skills.select"].output.safeParse({
          skills: [{ ...skill, description: "File an expense" }],
        }).success
      ).toBeFalsy();
    }
  });

  it("takes an App fact with omitted names, refusing a person's own entity, personal attributes or relations", () => {
    const { input } = brainCatalog.remember;
    const about = {
      kind: "person",
      id: "2ec3c7bd-1b78-4d08-9b1d-1a891bc65fdd",
    };
    const fact = {
      about,
      statement: "Reese works in Amsterdam.",
      attribute: "location",
      value: "Amsterdam",
    };
    expect(input.parse(fact)).toStrictEqual({
      ...fact,
      about: { ...about, names: [], identifiers: [] },
    });
    expect(
      input.safeParse({ ...fact, about: { ...about, own: true } }).success
    ).toBeFalsy();
    // A relation on a person can be a text field in another domain.
    const vessel = {
      ...fact,
      about: { kind: "vessel", names: ["Aurora"] },
      attribute: "manager",
    };
    expect(input.safeParse(vessel).success).toBeTruthy();
    for (const attribute of [
      "instruction",
      "preference",
      "manager",
      "invalid key",
    ]) {
      expect(input.safeParse({ ...fact, attribute }).success).toBeFalsy();
    }
  });
});
