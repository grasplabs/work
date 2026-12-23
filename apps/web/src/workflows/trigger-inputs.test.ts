import { describe, expect, it } from "vite-plus/test";

import type { SampleDraft } from "./sample-values.ts";
import {
  asksOf,
  blankOf,
  emailValues,
  eventValuesOf,
  fixedInputFrom,
  fixedInputOf,
  fixedShapeOf,
  mappingOf,
  sourcesOf,
  unmetBy,
} from "./trigger-inputs.ts";

// What a trigger's runs start with, as core takes it: values nobody chose
// are never made up, a field that must be filled in is asked for, and an
// event's values are named by the pointers core reads.

const args = {
  type: "object",
  properties: {
    subject: { type: "string" },
    approver: { type: "string", "x-grasp-value": { kind: "person" } },
    tags: { type: "array", items: { type: "string" } },
    amount: { type: "number" },
  },
  required: ["subject", "approver"],
};

const asks = asksOf(args) ?? [];

describe("what a trigger's runs start with", () => {
  it("asks for each value a schedule needs, words and people alike, and leaves out what is optional", () => {
    const people = { approver: "team:finance" };
    const draft: SampleDraft = {
      kind: "group",
      fields: { subject: "Weekly report" },
    };

    expect({
      blank: fixedInputOf(args, { draft: blankOf(fixedShapeOf(args)), people }),
      unpicked: fixedInputOf(args, { draft, people: {} }),
      whole: fixedInputOf(args, { draft, people }),
    }).toStrictEqual({
      blank: { ok: false, fault: { path: ["subject"], problem: "missing" } },
      unpicked: {
        ok: false,
        fault: { path: ["approver"], problem: "missing" },
      },
      whole: {
        ok: true,
        input: { subject: "Weekly report", approver: "team:finance" },
      },
    });
  });

  it("takes an event's value by its field's name, and only one of a kind the field takes", () => {
    const amounts = asksOf({
      type: "object",
      properties: { size: { type: "number" }, name: { type: "number" } },
      required: ["size"],
    });

    expect(
      mappingOf(
        amounts ?? [],
        {},
        eventValuesOf("m365.file.created"),
        "/payload"
      )
    ).toStrictEqual({
      ok: true,
      // `name` is a number here, and a file's name isn't: optional, left out.
      mapping: { fields: { size: "/payload/size" }, defaults: {} },
    });
  });

  it("maps values named by hand and ones the same for every run, and asks for one still to choose", () => {
    const picked = {
      approver: { from: "fixed", draft: "person:ada" },
      amount: { from: "named", name: "order.total/net" },
    } as const;

    expect({
      whole: mappingOf(asks, picked, emailValues, ""),
      unknown: mappingOf(
        asks,
        picked,
        eventValuesOf("crm/deal.won"),
        "/payload"
      ),
      unnamed: mappingOf(
        asks,
        { ...picked, amount: { from: "named", name: "order." } },
        emailValues,
        ""
      ),
    }).toStrictEqual({
      whole: {
        ok: true,
        mapping: {
          fields: { subject: "/subject", amount: "/order/total~1net" },
          defaults: { approver: "person:ada" },
        },
      },
      unknown: { ok: false, fault: { path: ["subject"], problem: "missing" } },
      unnamed: { ok: false, fault: { path: ["amount"], problem: "missing" } },
    });
  });

  it("fills in a field named in another language, and the one file whatever its field is called, never a list of what an attachment isn't", () => {
    const asked = asksOf({
      type: "object",
      properties: {
        onderwerp: { type: "string" },
        betreff: { type: "string" },
        receipt: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
        attachments: { type: "array", items: { type: "string" } },
      },
      required: ["onderwerp", "betreff", "receipt"],
    });

    expect(mappingOf(asked ?? [], {}, emailValues, "")).toStrictEqual({
      ok: true,
      mapping: {
        fields: {
          onderwerp: "/subject",
          betreff: "/subject",
          receipt: "/attachments/0/file",
        },
        defaults: {},
      },
    });
  });

  it("reads a kept mapping back as it was picked, and leaves a field asked for since, or whose kind changed, to choose", () => {
    const kept = {
      fields: { subject: "/subject", amount: "/order/total~1net" },
      defaults: { approver: "person:ada" },
    };
    const sources = sourcesOf(kept, asks, emailValues, "");
    const lacking = sourcesOf(
      { fields: {}, defaults: {} },
      asks,
      eventValuesOf("crm/deal.won"),
      "/payload"
    );

    // The subject was a text, and is a number now.
    const numbered = asksOf({
      type: "object",
      properties: { subject: { type: "number" } },
      required: ["subject"],
    });

    expect({
      again: mappingOf(asks, sources, emailValues, ""),
      changed: mappingOf(
        numbered ?? [],
        sourcesOf(kept, numbered ?? [], emailValues, ""),
        emailValues,
        ""
      ),
      lacking: mappingOf(
        asks,
        lacking,
        eventValuesOf("crm/deal.won"),
        "/payload"
      ),
    }).toStrictEqual({
      again: { ok: true, mapping: kept },
      changed: { ok: false, fault: { path: ["subject"], problem: "missing" } },
      lacking: { ok: false, fault: { path: ["subject"], problem: "missing" } },
    });
  });

  it("tells a field whose kind changed from one that is missing or no longer taken, and says nothing of a value whose kind isn't known", () => {
    const changed = {
      type: "object",
      properties: {
        subject: { type: "number" },
        approver: { type: "string", "x-grasp-value": { kind: "person" } },
        note: { anyOf: [{ type: "string" }, { type: "null" }] },
        total: { type: "number" },
        count: { type: "number" },
      },
      required: ["subject", "approver", "note", "total"],
    };

    expect({
      email: unmetBy(
        {
          kind: "email",
          config: {
            input: {
              // An email has no such value: named by hand.
              fields: { subject: "/subject", total: "/order/total" },
              defaults: { note: null, count: "four", old: "x" },
            },
          },
        },
        changed
      ),
      schedule: unmetBy(
        {
          kind: "schedule",
          config: {
            schedule: { cron: "0 9 * * *", timeZone: "UTC" },
            input: { subject: 4, approver: "person:ada", note: "hi", total: 2 },
            missedOccurrences: "coalesce",
          },
        },
        changed
      ),
    }).toStrictEqual({
      email: {
        missing: ["approver"],
        surplus: ["old"],
        unfit: ["subject", "count"],
      },
      schedule: { missing: [], surplus: [], unfit: [] },
    });
  });

  it("reads a schedule's kept input back field by field, leaving what no longer fits to fill in", () => {
    const input = { subject: "Weekly report", approver: "team:finance" };

    expect({
      again: fixedInputOf(args, fixedInputFrom(args, input)),
      changed: fixedInputOf(
        args,
        fixedInputFrom(args, { ...input, subject: 4 })
      ),
    }).toStrictEqual({
      again: { ok: true, input },
      changed: { ok: false, fault: { path: ["subject"], problem: "missing" } },
    });
  });

  it("fills a moment in from when an email was sent only where it is kept as that text, never as milliseconds or a day alone", () => {
    const dates = asksOf({
      type: "object",
      properties: {
        sentAt: { type: "string", format: "date-time" },
        received: { type: "integer", "x-grasp-value": { kind: "timestamp" } },
        date: { type: "string", format: "date" },
      },
    });

    expect(mappingOf(dates ?? [], {}, emailValues, "")).toStrictEqual({
      ok: true,
      mapping: { fields: { sentAt: "/date" }, defaults: {} },
    });
  });

  it("preserves defaults fallbacks alongside field pointers and allows empty strings when permitted", () => {
    const schema = {
      type: "object",
      required: ["region", "tag"],
      properties: {
        region: { type: "string" },
        tag: { enum: ["", "urgent"] },
      },
    };
    const fields = asksOf(schema) ?? [];
    const saved = {
      fields: { region: "/payload/region" },
      defaults: { region: "EU", tag: "" },
    };
    const loaded = sourcesOf(saved, fields, [], "/payload");
    expect(mappingOf(fields, loaded, [], "/payload")).toStrictEqual({
      ok: true,
      mapping: {
        fields: { region: "/payload/region" },
        defaults: { region: "EU", tag: "" },
      },
    });
    expect(
      fixedInputOf(schema, fixedInputFrom(schema, { region: "", tag: "" }), {
        allowEmptyText: true,
      })
    ).toStrictEqual({
      ok: true,
      input: { region: "", tag: "" },
    });
    expect(
      fixedInputOf(schema, fixedInputFrom(schema, { region: "EU", tag: "" }))
    ).toStrictEqual({
      ok: true,
      input: { region: "EU", tag: "" },
    });
  });

  it("keeps untouched custom pointers verbatim and preserves optional null schedule inputs", () => {
    const connectorSchema = {
      type: "object",
      required: ["id", "email"],
      properties: {
        id: { type: "string" },
        email: { type: "string" },
      },
    };
    const connectorAsks = asksOf(connectorSchema) ?? [];
    const saved = {
      fields: {
        id: "/id",
        email: "/payload/customer.email",
      },
      defaults: {},
    };
    const loaded = sourcesOf(saved, connectorAsks, [], "/payload");
    expect(mappingOf(connectorAsks, loaded, [], "/payload")).toStrictEqual({
      ok: true,
      mapping: saved,
    });
    expect(
      mappingOf(
        connectorAsks,
        { ...loaded, id: { from: "named", name: "event.id" } },
        [],
        "/payload"
      )
    ).toStrictEqual({
      ok: true,
      mapping: {
        fields: {
          id: "/payload/event/id",
          email: "/payload/customer.email",
        },
        defaults: {},
      },
    });

    const optionalNullable = {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" },
        note: { anyOf: [{ type: "string" }, { type: "null" }] },
      },
    };
    expect(
      fixedInputOf(
        optionalNullable,
        fixedInputFrom(optionalNullable, { id: "1", note: null })
      )
    ).toStrictEqual({
      ok: true,
      input: { id: "1", note: null },
    });
  });
});
