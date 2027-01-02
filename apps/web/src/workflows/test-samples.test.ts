import { brainCatalog, isWorkflowBrainAction } from "@grasp-os/runtime/brain";
import { teammateDraftAnswerSchema } from "@grasp-os/shared/teammates";
import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { loadExpressionParser } from "./expression-reads.ts";
import type { SampleDraft, SampleWords } from "./sample-values.ts";
import {
  asks,
  fittedDrafts,
  repeats,
  testInputOf,
  testPartsOf,
} from "./test-samples.ts";

// What a draft's test is given: one answer for each step that would reach
// outside, under its binding and its own ID, in the form core checks, from
// examples nobody had to type.

const words: SampleWords = {
  now: new Date("2026-03-04T10:30:00"),
  text: (name) => (name === "" ? "Example text" : `Example ${name}`),
};

const steps = [
  { type: "generate", id: "classify", returns: { kind: "boolean" } },
  {
    type: "generate",
    id: "reply",
    returns: { kind: "object", fields: { text: { kind: "string" } } },
  },
  { type: "decide", id: "legal", decision: "review" },
  { type: "call", id: "lookup", app: "crm", function: "find" },
  { type: "call", id: "send", connection: "mail", action: "mail.send" },
  {
    type: "call",
    id: "keep",
    connection: "drive",
    action: "read",
    into: "out",
  },
  { type: "call", id: "open", files: "out", action: "read" },
  { type: "call", id: "save", files: "out", action: "write" },
  { type: "call", id: "recall", brain: "brain", action: "recall" },
  { type: "call", id: "find", brain: "brain", action: "entities.find" },
  { type: "call", id: "pick", brain: "brain", action: "skills.select" },
  { type: "call", id: "skill", brain: "brain", action: "skills.read" },
  { type: "call", id: "card", brain: "brain", action: "entities.get" },
  { type: "call", id: "write", teammate: "ada", action: "draft" },
  { type: "wait", id: "pause", for: "1 minute" },
];

/** Step `id` of `kind`, at `pointer`. */
const at = (id: string, kind: string, pointer: string): DiagramTask => ({
  id,
  pointer,
  kind,
  label: null,
  detail: null,
  guarded: false,
  app: null,
  scopes: [],
});

const tasks: DiagramTask[] = steps.map(({ id, type }, index) =>
  at(id, type, `/steps/${String(index)}`)
);

const draft = (rest: Record<string, unknown> = {}): string =>
  JSON.stringify({ steps, ...rest });

/** What the examples of `source` make. */
const examples = async (source: string) => {
  const parts = testPartsOf(source, tasks);
  const read = await testInputOf(parts, fittedDrafts(parts, undefined, words));
  if (!read.ok) {
    throw new Error(`${read.key}: ${read.fault.problem}`);
  }
  return { parts, input: read.input };
};

/** The fields of the sample approval of a draft with `rest`, and what a decline with `comment` sends. */
const approvalOf = async (rest: Record<string, unknown>, comment = "") => {
  const parts = testPartsOf(draft(rest), tasks);
  const part = parts.find(({ kind }) => kind === "approval");
  const fields =
    part?.shape.kind === "group"
      ? part.shape.fields.map(({ name }) => name)
      : [];
  const read = await testInputOf(parts, {
    ...fittedDrafts(parts, undefined, words),
    "review/legal": {
      kind: "group",
      fields: { answer: "declined", comment },
    },
  });
  return {
    fields,
    value: read.ok ? read.input.fixtures["review/legal"]?.result : undefined,
  };
};

/** A draft whose decisions go by contract `key`. */
const contract = (key: string) => ({
  bindings: { decisions: { review: { contract: key } } },
});

/** A field someone named, holding `draft`. */
const row = (key: string, name: string, held: SampleDraft) => ({
  key,
  name,
  draft: held,
});

/** A decline, with what is said with it. */
const given = (value: unknown) => ({
  answered: true,
  approved: false,
  by: "test",
  value,
});

describe("what a draft's test is given", () => {
  beforeAll(async () => {
    await loadExpressionParser();
  });

  it("answers every step that reaches outside under its binding and its own ID, two AI steps apart, and asks nothing of one whose answer is made up", async () => {
    const { parts, input } = await examples(draft());
    expect(Object.keys(input.fixtures)).toStrictEqual([
      "ai/classify",
      "ai/reply",
      "review/legal",
      "crm/find/lookup",
      "mail/send",
      "drive/keep",
      "out/open",
      "out/save",
      "brain/recall",
      "brain/find",
      "brain/pick",
      "brain/skill",
      "brain/card",
      "ada/write",
    ]);
    expect({
      classify: input.fixtures["ai/classify"]?.result,
      reply: input.fixtures["ai/reply"]?.result,
      legal: input.fixtures["review/legal"]?.result,
      save: input.fixtures["out/save"]?.result,
      // What a Soul's step answers in core.
      drafted: teammateDraftAnswerSchema.safeParse(
        input.fixtures["ada/write"]?.result
      ).success,
    }).toStrictEqual({
      classify: true,
      reply: { text: "Example text" },
      legal: { answered: true, approved: true, by: "test", value: null },
      save: { write: null },
      drafted: true,
    });
    const legal = async (answer: string, comment = {}) => {
      const read = await testInputOf(parts, {
        ...fittedDrafts(parts, undefined, words),
        "review/legal": {
          kind: "group",
          fields: { answer, ...comment },
        },
      });
      return read.ok ? read.input.fixtures["review/legal"]?.result : read;
    };
    expect([await legal("declined"), await legal("unanswered")]).toStrictEqual([
      { answered: true, approved: false, by: "test", value: null },
      { answered: false },
    ]);
    expect(
      parts.filter((part) => !asks(part)).map(({ key }) => key)
    ).toStrictEqual([
      "out/save",
      "brain/find",
      "brain/pick",
      "brain/card",
      "ada/write",
    ]);
  });

  it("takes a comment with an approval only where the draft reads it or its contract may ask for one, and sends none left empty", async () => {
    const reads = {
      ...contract("grasp/approval"),
      result: { note: { $expr: "legal.payload?.comment" } },
    };
    const fieldsWhere = async (expression: string) => {
      const { fields } = await approvalOf({
        ...contract("grasp/approval"),
        result: { note: { $expr: expression } },
      });
      return fields;
    };
    expect({
      named: await fieldsWhere('legal["payload"]?.comment'),
      guarded: await fieldsWhere(
        'legal.timedOut ? "" : "Said: " + legal?.["payload"]["comment"]'
      ),
      // Text that says it, another's, and the rest of the answer read none.
      words: await fieldsWhere('"see legal.payload"'),
      others: await fieldsWhere("args.legal.payload"),
      answer: await fieldsWhere("legal.approved"),
    }).toStrictEqual({
      named: ["answer", "comment"],
      guarded: ["answer", "comment"],
      words: ["answer"],
      others: ["answer"],
      answer: ["answer"],
    });
    expect({
      plain: await approvalOf(contract("grasp/approval")),
      read: await approvalOf(reads, " Too long. "),
      empty: await approvalOf(reads, " "),
      own: await approvalOf(contract("acme/sign-off"), "Fine"),
    }).toStrictEqual({
      plain: { fields: ["answer"], value: given(null) },
      read: {
        fields: ["answer", "comment"],
        value: given({ comment: "Too long." }),
      },
      empty: { fields: ["answer", "comment"], value: given(null) },
      own: { fields: ["answer", "comment"], value: given({ comment: "Fine" }) },
    });
  });

  it("gives a file its real size and digest, and one a connection hands over its content", async () => {
    const { input } = await examples(draft());
    expect({
      open: input.fixtures["out/open"]?.result,
      keep: input.fixtures["drive/keep"]?.result,
    }).toStrictEqual({
      open: {
        read: {
          file: {
            name: "sample.txt",
            type: "text/plain",
            size: 12,
            sha256: await (async () => {
              const digest = await crypto.subtle.digest(
                "SHA-256",
                new TextEncoder().encode("Example text")
              );
              return Buffer.from(digest).toString("hex");
            })(),
          },
          text: "Example text",
        },
      },
      keep: {
        name: "sample.txt",
        contentType: "text/plain",
        encoding: "base64",
        content: Buffer.from("Example text").toString("base64"),
      },
    });
  });

  it("answers for the Brain as the Brain's own contract has it", async () => {
    const { input } = await examples(draft());
    const refused = steps.flatMap(({ id, brain, action }) =>
      brain !== undefined &&
      action !== undefined &&
      isWorkflowBrainAction(action) &&
      !brainCatalog[action].output.safeParse(
        input.fixtures[`brain/${id}`]?.result
      ).success
        ? [action]
        : []
    );
    expect(refused).toStrictEqual([]);
  });

  it("answers a wait with a reply from its sender's own domain, and one for another event with none until someone gives its details, never the one the run matches", async () => {
    const waits = [
      {
        type: "waitForEvent",
        id: "answer",
        events: "inbox",
        eventType: "grasp.email.reply",
      },
      {
        type: "waitForEvent",
        id: "paid",
        events: "billing",
        eventType: "invoice.paid",
        match: { field: "/invoice/id", equals: "7" },
      },
    ];
    const source = JSON.stringify({
      bindings: {
        events: {
          inbox: { contract: "grasp/email-reply" },
          billing: { contract: "acme/billing" },
        },
      },
      steps: waits,
    });
    const parts = testPartsOf(source, [
      at("answer", "waitForEvent", "/steps/0"),
      at("paid", "waitForEvent", "/steps/1"),
    ]);
    const drafts = fittedDrafts(parts, undefined, words);
    const first = await testInputOf(parts, drafts);
    const typed = await testInputOf(parts, {
      ...drafts,
      "inbox/answer": { kind: "group", fields: { answer: "none" } },
      "billing/paid": {
        kind: "group",
        fields: {
          answer: "received",
          details: {
            kind: "any",
            as: "group",
            draft: {
              kind: "list",
              rows: [
                row("0", "invoice", {
                  kind: "any",
                  as: "group",
                  draft: {
                    kind: "list",
                    rows: [
                      row("0", "id", { kind: "any", as: "text", draft: "9" }),
                      row("1", "paid", { kind: "any", as: "yes", draft: true }),
                    ],
                  },
                }),
              ],
            },
          },
        },
      },
    });
    const results = [first, typed].map((read) =>
      read.ok
        ? [
            read.input.fixtures["inbox/answer"]?.result,
            read.input.fixtures["billing/paid"]?.result,
          ]
        : read
    );

    expect(results).toMatchObject([
      [
        {
          timedOut: false,
          event: {
            type: "grasp.email.reply",
            data: {
              from: { address: "alex@example.com" },
              text: "Example message",
              authentication: {
                dmarc: { result: "pass", domain: "example.com" },
              },
            },
          },
        },
        { timedOut: true },
      ],
      [
        { timedOut: true },
        {
          timedOut: false,
          event: { type: "invoice.paid", data: { invoice: { paid: true } } },
        },
      ],
    ]);
    expect(JSON.stringify(results[1])).not.toContain('"9"');
  });

  it("answers an action by what it says it answers, a file it hands over beside the rest of that", async () => {
    const file = {
      type: "object",
      properties: { size: { type: "integer" }, content: { type: "string" } },
      required: ["size", "content"],
    };
    const sent = {
      type: "object",
      properties: { id: { type: "string" }, thread: { type: "string" } },
      required: ["id"],
    };
    const parts = testPartsOf(
      draft(),
      tasks,
      new Map([
        ["send", { input: {}, output: sent, readOnly: false }],
        ["keep", { input: {}, output: file, readOnly: true }],
        // An App's function that says nothing of its answer.
        ["lookup", { input: {}, output: null, readOnly: true }],
      ])
    );
    const read = await testInputOf(
      parts,
      fittedDrafts(parts, undefined, words)
    );
    const fixtures = read.ok ? read.input.fixtures : {};

    expect(fixtures["mail/send"]?.result).toStrictEqual({ id: "Example id" });
    expect(fixtures["drive/keep"]?.result).toMatchObject({
      size: 1,
      encoding: "base64",
      contentType: "text/plain",
    });
    expect(fixtures["crm/find/lookup"]?.result).toStrictEqual({});
  });

  it("leaves out an answer that can't be sent where the test may never need it, and stops at any other", async () => {
    const parts = testPartsOf(
      draft({
        args: { kind: "object", fields: { total: { kind: "number" } } },
      }),
      tasks
    );
    const drafts = {
      ...fittedDrafts(parts, undefined, words),
      "crm/find/lookup": { kind: "any", as: "number", draft: "many" },
    } as const;
    const spared = await testInputOf(
      parts,
      drafts,
      ({ step }) => step?.id !== "lookup"
    );
    const stopped = await testInputOf(parts, drafts);

    expect(spared.ok && Object.keys(spared.input.fixtures)).not.toContain(
      "crm/find/lookup"
    );
    expect(spared.ok).toBeTruthy();
    expect(stopped).toMatchObject({ ok: false, key: "crm/find/lookup" });
  });

  it("knows a step in a loop or in steps tried again may run more than once, and no other", () => {
    const source = JSON.stringify({
      steps: [
        { type: "forEach", id: "each", do: [{ type: "generate", id: "a" }] },
        {
          type: "try",
          id: "retried",
          try: [{ type: "generate", id: "b" }],
          catch: { retry: { attempts: 3 }, do: [{ type: "decide", id: "c" }] },
        },
        { type: "try", id: "once", try: [{ type: "generate", id: "d" }] },
        {
          type: "repeat",
          id: "poll",
          do: [{ type: "generate", id: "status" }],
          until: { $expr: "status.done" },
        },
      ],
    });
    const nested = [
      at("each", "forEach", "/steps/0"),
      at("a", "generate", "/steps/0/do/0"),
      at("retried", "try", "/steps/1"),
      at("b", "generate", "/steps/1/try/0"),
      at("c", "decide", "/steps/1/catch/do/0"),
      at("once", "try", "/steps/2"),
      at("d", "generate", "/steps/2/try/0"),
      at("poll", "repeat", "/steps/3"),
      at("status", "generate", "/steps/3/do/0"),
    ];
    expect(
      nested.flatMap((task) => (repeats(source, nested, task) ? [task.id] : []))
    ).toStrictEqual(["a", "b", "status"]);
  });

  it("asks only for the settings that have no default, and for nothing a workflow doesn't take", async () => {
    const { input } = await examples(
      draft({
        args: { kind: "object", fields: { message: { kind: "string" } } },
        params: {
          limit: { label: "Limit", type: { kind: "number", min: 5 } },
          tone: { label: "Tone", type: { kind: "string", default: "warm" } },
        },
      })
    );
    const bare = await examples(draft());
    expect({
      args: input.args,
      params: input.params,
      bare: [bare.input.args, bare.input.params],
    }).toStrictEqual({
      args: { message: "Example message" },
      params: { limit: 5 },
      bare: [{}, {}],
    });
  });
});
