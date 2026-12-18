import { describe, expect, it } from "vite-plus/test";

import { copyOf, readingOf } from "./document-text.ts";
import { docOf, refOf } from "./place.ts";
import { synthetic500k as library } from "./synthetic-500k.ts";

const read = async (doc: string) => {
  const ref = refOf(doc);
  if (ref === undefined) {
    throw new Error(`No reference: ${doc}`);
  }
  return await library.read("company", ref);
};

describe("A document as Markdown", () => {
  it("copies a living page with its sources as footnotes and what differs under its own heading", async () => {
    const page = await read("entity:shared:brightwater/0");
    expect(copyOf(page, "Not settled yet")).toBe(`# Brightwater

## Overview

Brightwater moves refrigerated cargo through Rotterdam. Mila owns the renewal. (Shared fact)

## Working agreements

Route changes to the contract through Finance. (Said by Mila Vos)

## Coming up

The Rotterdam pilot starts with two dispatch desks on 12 January.[^1]

## Not settled yet

- Brightwater pays within 30 days of the invoice date.[^2]
- Brightwater has 45 days to pay under the renewal. (Said by Noor de Wit)

[^1]: Portal pilot brief: “The Rotterdam pilot starts with two dispatch desks on 12 January.”

[^2]: Brightwater renewal terms: “Brightwater pays within 30 days of the invoice date.”`);
  });

  it("copies a skill as its file and shows it without its frontmatter or title", async () => {
    const skill = await read("skill:company:quotes");
    expect(copyOf(skill, "")).toMatch(/^---\nname: quotes\n/u);
    expect(readingOf(skill).text).toMatch(/^1\. Check the latest/u);
  });
});

describe("A document's address", () => {
  it("leads back to the reference it was written from", () => {
    for (const ref of [
      { kind: "document", id: "handbook/4" },
      { kind: "workspace", id: "acme/0" },
      { kind: "entity", store: "shared", id: "brightwater/0" },
      { kind: "source", producer: "mail:work", id: "a:b/c" },
      { kind: "skill", scope: "company", name: "quotes" },
    ] as const) {
      expect(refOf(docOf(ref))).toStrictEqual(ref);
    }
  });

  it("names nothing when it is not a reference", () => {
    for (const doc of ["", "brightwater", "entity:all:x", "source:%:x"]) {
      expect(refOf(doc)).toBeUndefined();
    }
  });
});
