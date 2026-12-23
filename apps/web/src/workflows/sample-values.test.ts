import {
  descriptorFromCompact,
  schemaFromDescriptor,
} from "@grasp-os/runtime/host";
import type { CompactDescriptor } from "@grasp-os/runtime/host";
import { sampleRunFileId } from "@grasp-os/shared/run-files";
import { i18n } from "@lingui/core";
import { describe, expect, it } from "vite-plus/test";

import {
  draftOf,
  exampleOf,
  fittedTo,
  sampleOf,
  shapeOfDescriptor,
  shapeOfSchema,
} from "./sample-values.ts";
import type { SampleDraft, SampleWords } from "./sample-values.ts";

// The values a person fills in with ordinary fields: the examples a form
// starts from are ones the platform's own check takes, a value read into
// its fields comes back the same, what can't be sent is named, and what is
// typed stays while its field does.

const words: SampleWords = {
  now: new Date("2026-03-04T10:30:00"),
  text: (name) => `Example ${name}`,
};

const everyKind: CompactDescriptor = {
  kind: "object",
  fields: {
    text: { kind: "string", min: 20, max: 30 },
    mail: { kind: "string", email: true },
    site: { kind: "string", url: true },
    day: { kind: "string", date: true },
    moment: { kind: "string", datetime: true },
    count: { kind: "number", integer: true, min: 3 },
    share: { kind: "number", max: 0.5 },
    urgent: { kind: "boolean" },
    who: { kind: "person" },
    paper: { kind: "file" },
    model: { kind: "model" },
    letter: { kind: "template" },
    part: { kind: "string", segment: true },
    tone: { kind: "enum", values: ["warm", "formal"] },
    always: { kind: "literal", value: "yes" },
    at: { kind: "timestamp" },
    price: { kind: "money" },
    every: { kind: "schedule" },
    lines: {
      kind: "array",
      min: 2,
      item: { kind: "object", fields: { name: { kind: "string" } } },
    },
    side: {
      kind: "union",
      members: [
        { kind: "literal", value: "left" },
        { kind: "literal", value: "right" },
      ],
    },
    language: { kind: "string", default: "nl" },
    note: { kind: "string", optional: true },
    owner: { kind: "string", nullable: true },
  },
};

/** What the platform's check says of `value`: the value it takes, or why not. */
const checked = (descriptor: CompactDescriptor, value: unknown) =>
  schemaFromDescriptor(JSON.stringify(descriptorFromCompact(descriptor)))[
    "~standard"
  ].validate(value);

/** What `draft` makes of `descriptor`, or what is wrong with it. */
const made = (descriptor: CompactDescriptor, draft: SampleDraft) =>
  sampleOf(shapeOfDescriptor(descriptor), draft);

/** What the fields of `descriptor` show of `value`; none where it doesn't fit them. */
const shown = (descriptor: CompactDescriptor, value: unknown) =>
  draftOf(shapeOfDescriptor(descriptor), value);

/** A list of one line, as typed. */
const line = (count: string, mail: string): SampleDraft => ({
  kind: "group",
  fields: {
    lines: {
      kind: "list",
      rows: [
        {
          key: "4",
          name: "",
          draft: { kind: "group", fields: { count, mail } },
        },
      ],
    },
  },
});

const at = (name: string) => ["lines", "4", name];

/** Fields built by hand, called `names`. */
const named = (...names: string[]): SampleDraft => ({
  kind: "any",
  as: "group",
  draft: {
    kind: "list",
    rows: names.map((name, index) => ({
      key: String(index),
      name,
      draft: { kind: "any", as: "yes", draft: true },
    })),
  },
});

/** What `read` gives in each of the page's languages, in English again after. */
const inEach = <T>(read: () => T): T[] => {
  const given = ["en", "de", "nl", "es", "fr"].map((locale) => {
    i18n.loadAndActivate({ locale, messages: {} });
    return read();
  });
  i18n.loadAndActivate({ locale: "en", messages: {} });
  return given;
};

describe("a value filled in with fields", () => {
  it("starts from an example of every kind that the platform's own check takes, as a descriptor and as JSON Schema say it", () => {
    const shape = shapeOfDescriptor(everyKind);
    const example = sampleOf(shape, exampleOf(shape, "", words));
    const value = example.ok ? example.value : example;
    expect(checked(everyKind, value)).toStrictEqual({ value });
    expect(value).toMatchObject({
      count: 3,
      language: "nl",
      owner: null,
      // One a files step takes.
      paper: { id: sampleRunFileId },
    });
    const byName = shapeOfSchema({
      type: "object",
      properties: {
        lines: { type: "array", items: { type: "integer" }, minItems: 2 },
        owner: { anyOf: [{ type: "string" }, { type: "null" }] },
        note: { type: "string" },
      },
      required: ["lines", "owner"],
    });
    expect(sampleOf(byName, exampleOf(byName, "", words))).toStrictEqual({
      ok: true,
      value: { lines: [1, 1], owner: null },
    });
  });

  it("reads a value into its fields and back unchanged, one of no known shape too", () => {
    const value = {
      items: [{ id: 7, tags: ["a", "b"], done: false, note: null }],
      total: 1.25,
    };
    const shape = shapeOfDescriptor({ kind: "json" });
    const draft = draftOf(shape, value);
    expect(
      draft === undefined ? undefined : sampleOf(shape, draft)
    ).toStrictEqual({ ok: true, value });
  });

  it("names the field that can't be sent and why, a number that may be another too", () => {
    const descriptor: CompactDescriptor = {
      kind: "object",
      fields: {
        lines: {
          kind: "array",
          item: {
            kind: "object",
            fields: {
              count: { kind: "number", max: 10 },
              mail: { kind: "string", email: true },
            },
          },
        },
      },
    };
    expect({
      decimal: made(descriptor, line("2.5", "a@b.test")),
      comma: made(descriptor, line("2,5", "a@b.test")),
      number: made(descriptor, line("two", "a@b.test")),
      high: made(descriptor, line("11", "a@b.test")),
      empty: made(descriptor, line(" ", "a@b.test")),
      mail: made(descriptor, line("1", "nobody")),
    }).toStrictEqual({
      decimal: {
        ok: true,
        value: { lines: [{ count: 2.5, mail: "a@b.test" }] },
      },
      comma: { ok: false, path: at("count"), problem: "number" },
      number: { ok: false, path: at("count"), problem: "number" },
      high: { ok: false, path: at("count"), problem: "high" },
      empty: { ok: false, path: at("count"), problem: "missing" },
      mail: { ok: false, path: at("mail"), problem: "email" },
    });
  });

  it("refuses two fields of one name, and one with none, in a value built by hand", () => {
    expect({
      fine: made({ kind: "json" }, named("sent", "id")),
      twice: made({ kind: "json" }, named("sent", "sent")),
      unnamed: made({ kind: "json" }, named("sent", " ")),
    }).toStrictEqual({
      fine: { ok: true, value: { sent: true, id: true } },
      twice: { ok: false, path: ["1"], problem: "twice" },
      unnamed: { ok: false, path: ["1"], problem: "unnamed" },
    });
  });

  it("keeps what was typed where its field still stands, and starts the rest from an example", () => {
    const before: SampleDraft = {
      kind: "group",
      fields: { reply: "Typed by hand", urgent: false, gone: "x" },
    };
    const was = shapeOfDescriptor({
      kind: "object",
      fields: {
        reply: { kind: "string" },
        urgent: { kind: "boolean" },
        gone: { kind: "string" },
      },
    });
    const now = shapeOfDescriptor({
      kind: "object",
      fields: {
        reply: { kind: "string" },
        urgent: { kind: "number" },
        reason: { kind: "string" },
      },
    });
    expect(
      sampleOf(now, fittedTo(now, { shape: was, draft: before }, "", words))
    ).toStrictEqual({
      ok: true,
      value: { reply: "Typed by hand", urgent: 1, reason: "Example reason" },
    });
  });

  it("takes only days and times the calendar has, typed or as a default, and asks for one that was cleared", () => {
    const day: CompactDescriptor = { kind: "string", date: true };
    const moment: CompactDescriptor = { kind: "string", datetime: true };
    const instant: CompactDescriptor = { kind: "timestamp" };
    const local = new Date("2028-02-29T10:30");
    const missing = { ok: false, path: [], problem: "missing" };

    expect([
      made(day, "2028-02-29"),
      made(moment, "2028-02-29T10:30"),
      made(instant, "2028-02-29T10:30"),
    ]).toStrictEqual([
      { ok: true, value: "2028-02-29" },
      { ok: true, value: local.toISOString() },
      { ok: true, value: local.getTime() },
    ]);
    // A day no month has would become one of the next.
    expect([
      made(day, "2026-02-30"),
      made(day, ""),
      made(moment, "2026-02-30T10:30"),
      made(moment, "2026-03-04T24:00"),
      made(moment, "2026-03-04T"),
      made(moment, "T10:30"),
      made(instant, "2026-02-30T10:30"),
    ]).toStrictEqual(Array.from({ length: 7 }, () => missing));
    expect([
      shown(day, "2028-02-29"),
      shown(moment, local.toISOString()),
      shown(instant, local.getTime()),
    ]).toStrictEqual(["2028-02-29", "2028-02-29T10:30", "2028-02-29T10:30"]);
    expect([
      shown(day, "2026-02-30"),
      shown(day, "soon"),
      shown(day, 20_260_304),
      shown(moment, "2026-02-30T10:30:00Z"),
      shown(moment, "2026-03-04"),
      shown(instant, "2026-03-04T10:30:00Z"),
      shown(instant, Number.MAX_VALUE),
    ]).toStrictEqual(Array.from({ length: 7 }));
  });

  it("keeps a day or a time cleared in a test, never filling the example in again", () => {
    const shape = shapeOfDescriptor({
      kind: "object",
      fields: {
        day: { kind: "string", date: true },
        at: { kind: "string", datetime: true },
        until: { kind: "string", datetime: true },
      },
    });
    const draft: SampleDraft = {
      kind: "group",
      fields: { day: "", at: "T10:30", until: "2026-03-04T" },
    };
    expect(fittedTo(shape, { shape, draft }, "", words)).toStrictEqual(draft);
  });

  it("shows numbers and amounts as each language writes them, examples too, and reads every one back unchanged", () => {
    const descriptor: CompactDescriptor = {
      kind: "object",
      fields: {
        count: { kind: "number", min: 1234.5 },
        rate: { kind: "number", default: 0.004 },
        price: { kind: "money" },
      },
    };
    const shape = shapeOfDescriptor(descriptor);
    const value = {
      count: 12_345.678,
      rate: 1e-7,
      price: { minorUnits: 123_450, currency: "EUR" },
    };
    const back = inEach(() => {
      const draft = draftOf(shape, value);
      return draft === undefined ? undefined : sampleOf(shape, draft);
    });
    const examples = inEach(() => sampleOf(shape, exampleOf(shape, "", words)));
    const [english, german] = inEach(() => draftOf(shape, value));

    expect(back).toStrictEqual(back.map(() => ({ ok: true, value })));
    expect(examples).toStrictEqual(
      examples.map(() => ({
        ok: true,
        value: {
          count: 1234.5,
          rate: 0.004,
          price: { minorUnits: 10_000, currency: "EUR" },
        },
      }))
    );
    expect(english).toMatchObject({ fields: { count: "12,345.678" } });
    expect(german).toMatchObject({
      fields: {
        count: "12.345,678",
        price: '{"amount":"1234,50","currency":"EUR"}',
      },
    });
  });

  it("preserves seconds and milliseconds in timestamps and allows null items in nullable lists", () => {
    const schema = {
      type: "object",
      required: ["at", "scores"],
      properties: {
        at: { type: "string", format: "date-time" },
        scores: {
          type: "array",
          items: { anyOf: [{ type: "number" }, { type: "null" }] },
        },
      },
    };
    const shape = shapeOfSchema(schema);
    const value = {
      at: "2026-10-28T10:30:45.123Z",
      scores: [1, null, 3],
    };
    const draft = draftOf(shape, value);
    expect(
      draft === undefined ? undefined : sampleOf(shape, draft)
    ).toStrictEqual({ ok: true, value });
  });

  it("keeps optional nullable fields distinct between omitted, null, and a concrete value", () => {
    const schema = {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" },
        note: { anyOf: [{ type: "string" }, { type: "null" }] },
      },
    };
    const shape = shapeOfSchema(schema);
    const descriptorShape = shapeOfDescriptor({
      kind: "object",
      fields: {
        id: { kind: "string" },
        note: { kind: "string", optional: true, nullable: true },
      },
    });
    for (const candidate of [shape, descriptorShape]) {
      for (const value of [
        { id: "1" },
        { id: "1", note: null },
        { id: "1", note: "hello" },
      ]) {
        const draft = draftOf(candidate, value);
        expect(
          draft === undefined ? undefined : sampleOf(candidate, draft)
        ).toStrictEqual({ ok: true, value });
      }
    }
  });
});
