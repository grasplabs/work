import { checkWorkflow } from "@grasp-os/workflow-schema/check";
import { i18n, setupI18n } from "@lingui/core";
import { describe, expect, it } from "vite-plus/test";

/* oxlint-disable unicorn/no-thenable -- an if step's list is its then */
import { messages as dutch } from "../locales/nl/messages.po";
import { documentOf, stepRecordAt, topSteps } from "./draft-document.ts";
import {
  callableMembers,
  insertAction,
  lackFor,
  stepFor,
} from "./insert-action.ts";
import {
  at,
  idsAt,
  problems,
  source,
  workflow,
} from "./workflow-edit-harness.ts";
import { deleteStep, duplicateStep } from "./workflow-edit.ts";

/** The kinds of `choices` whose step, put first in `draft`, the format's own check refuses, and why. */
const refusedIn = (
  draft: string,
  choices: readonly Parameters<typeof insertAction>[2][]
) =>
  choices.flatMap((choice) => {
    const made = insertAction(draft, { ...topSteps, index: 0 }, choice, i18n);
    const checked = checkWorkflow(documentOf(made.source));
    return checked.ok ? [] : [[choice.kind, checked.problems]];
  });

describe("the picker's steps", () => {
  it("makes every kind a draft can save and fill in", () => {
    expect(stepFor(source, { kind: "if" }, i18n)).toStrictEqual({
      type: "if",
      condition: { $expr: "true" },
      then: [],
      else: [],
    });
    expect(stepFor(source, { kind: "try" }, i18n)).toStrictEqual({
      type: "try",
      try: [],
      catch: { do: [] },
    });
    expect(stepFor(source, { kind: "decide" }, i18n)).toMatchObject({
      decision: "approve",
      recipients: ["role:admin"],
    });
    expect(stepFor(source, { kind: "raise" }, i18n)).toMatchObject({
      error: { code: "run.stopped", message: "The run stopped here." },
    });
    expect(
      stepFor(source, { kind: "connection", alias: "crm", action: "x.y" }, i18n)
    ).toStrictEqual({
      type: "call",
      connection: "crm",
      action: "x.y",
      args: {},
    });
  });

  it("writes a new step's words in the builder's language, and leaves those already in the draft as they are", () => {
    const start = { ...topSteps, index: 0 };
    const english = insertAction(source, start, { kind: "raise" }, i18n);
    const builder = setupI18n({ locale: "nl", messages: { nl: dutch } });
    const stopped = insertAction(
      english.source,
      start,
      { kind: "raise" },
      builder
    );
    const asked = insertAction(
      stopped.source,
      start,
      { kind: "decide" },
      builder
    );

    expect(at(asked.source, "steps")).toMatchObject([
      { id: "approval", decision: "approve", prompt: "Mag dit doorgaan?" },
      {
        id: "stop2",
        error: { code: "run.stopped2", message: "De run is hier gestopt." },
      },
      {
        id: "stop",
        error: { code: "run.stopped", message: "The run stopped here." },
      },
      ...workflow.steps,
    ]);
  });

  it("lists what the workflow may call", () => {
    expect(
      callableMembers(source).map((member) => [member.holder, member.member])
    ).toStrictEqual([
      ["Records", "contacts.find"],
      ["Notes", "notes.create"],
    ]);
    expect(callableMembers("nope")).toStrictEqual([]);
  });

  it("says what the workflow lacks for a step to pass", () => {
    const bare = JSON.stringify({ $schema: "x", steps: [] });
    const waits = JSON.stringify({
      $schema: "x",
      bindings: { events: { hook: { contract: "event@1" } } },
      steps: [
        {
          id: "hear",
          type: "waitForEvent",
          events: "hook",
          eventType: "invoice.paid",
          timeout: "1 day",
        },
      ],
    });
    expect(
      (["generate", "decide", "waitForEvent", "wait"] as const).map((kind) => [
        lackFor(bare, { kind }),
        lackFor(source, { kind }),
        lackFor(waits, { kind }),
      ])
    ).toStrictEqual([
      ["model", null, "model"],
      ["decisions", null, "decisions"],
      ["events", "events", null],
      [null, null, null],
    ]);
    expect(stepFor(waits, { kind: "waitForEvent" }, i18n)).toMatchObject({
      events: "hook",
      eventType: "invoice.paid",
    });
  });

  it("waits for a reply to the run's own mail where the draft knows no event, beside the sources it declares, never for a made-up one", () => {
    const declared = JSON.stringify({
      $schema: "x",
      bindings: { events: { hook: { contract: "event@1" } } },
      steps: [],
    });
    const made = documentOf(
      insertAction(
        declared,
        { ...topSteps, index: 0 },
        { kind: "waitForEvent" },
        i18n
      ).source
    );

    expect(made).toMatchObject({
      bindings: {
        events: {
          hook: { contract: "event@1" },
          replies: { contract: "grasp/email-reply" },
        },
      },
      steps: [{ events: "replies", eventType: "grasp.email.reply" }],
    });
  });

  it("makes, of every kind, a step the format's own check passes, and in an empty draft each kind that declares what it needs itself", () => {
    const text = JSON.stringify({
      $schema: "https://joingrasp.app/schemas/workflow.v1.json",
      bindings: {
        model: { contract: "model@1" },
        decisions: { approve: { contract: "decision@1" } },
        events: { hook: { contract: "event@1" } },
        connectors: { crm: { contract: "crm@1" } },
      },
      steps: [],
    });
    const kinds = [
      { kind: "generate" },
      { kind: "if" },
      { kind: "repeat" },
      { kind: "forEach" },
      { kind: "try" },
      { kind: "decide" },
      { kind: "wait" },
      { kind: "waitForEvent" },
      { kind: "raise" },
      { kind: "connection", alias: "crm", action: "contacts.find" },
    ] as const;
    // The kinds that declare what they need themselves.
    const alone = [
      { kind: "generate" },
      { kind: "decide" },
      { kind: "recall" },
      { kind: "waitForEvent" },
    ] as const;
    const blank = JSON.stringify({ $schema: workflow.$schema, steps: [] });
    expect({
      declared: refusedIn(text, kinds),
      blank: refusedIn(blank, alone),
    }).toStrictEqual({ declared: [], blank: [] });
  });
});

describe("building a workflow from scratch", () => {
  it("adds an app's action, a file and an App's function to a blank workflow with what each binds, once for two of the same, and takes both out together", () => {
    const blank = JSON.stringify(
      { $schema: workflow.$schema, steps: [] },
      null,
      2
    );
    const place = { ...topSteps, index: 0 };
    const add = (text: string, choice: Parameters<typeof insertAction>[2]) =>
      insertAction(text, place, choice, i18n);
    const send = {
      kind: "action",
      contract: "action/microsoft-365/abc",
      title: "Microsoft 365",
      action: "users.sendMail",
      called: "Sends a message from a mailbox",
      answersFile: false,
    } as const;
    const fetch = {
      ...send,
      contract: "action/microsoft-365/def",
      action: "users.messages.attachments.get",
      called: "Reads a file attachment of a message",
      answersFile: true,
    } as const;
    const save = {
      kind: "files",
      action: "write",
      called: "Save text as a file",
    } as const;
    const note = {
      kind: "function",
      app: "app-1",
      title: "Notes",
      function: "fn_1",
      path: "notes.create",
      called: "Notes create",
    } as const;
    const each = [send, fetch, save, note].map((choice) => add(blank, choice));
    const twice = add(add(blank, send).source, send);
    const both = add(add(blank, fetch).source, save);

    expect({
      problems: each.map(({ source: text }) => problems(text)),
      sent: documentOf(each[0]?.source ?? ""),
      function: at(each[3]?.source ?? "", "bindings"),
      twice: [at(twice.source, "bindings"), idsAt(twice.source, "steps")],
      files: [
        at(both.source, "bindings", "files"),
        at(both.source, "steps", 1, "into"),
        at(both.source, "steps", 0, "files"),
      ],
      gone: each.map((made) => deleteStep(made.source, made.pointer)),
      left: at(deleteStep(twice.source, "/steps/0"), "bindings"),
    }).toStrictEqual({
      problems: [[], [], [], []],
      sent: {
        $schema: workflow.$schema,
        steps: [
          {
            id: "sendMail",
            type: "call",
            title: "Sends a message from a mailbox",
            connection: "microsoft",
            action: "users.sendMail",
            args: {},
          },
        ],
        bindings: {
          connectors: {
            microsoft: { contract: send.contract, title: send.title },
          },
        },
      },
      function: {
        apps: { notes: { app: "app-1", functions: { fn_1: "notes.create" } } },
      },
      twice: [
        {
          connectors: {
            microsoft: { contract: send.contract, title: send.title },
          },
        },
        ["sendMail2", "sendMail"],
      ],
      files: [
        { runFiles: { contract: "grasp/files" } },
        "runFiles",
        "runFiles",
      ],
      gone: [blank, blank, blank, blank],
      left: {
        connectors: {
          microsoft: { contract: send.contract, title: send.title },
        },
      },
    });
  });

  it("gives each Stop added or copied a label of its own, nested ones too, the copy handling its own failures as the first does", () => {
    const attempt = {
      id: "attempt",
      type: "try",
      try: [
        {
          id: "refuse",
          type: "raise",
          error: { code: "invoice.rejected", message: "Refused." },
        },
      ],
      catch: {
        code: "invoice.rejected",
        when: { $expr: "error.code === 'invoice.rejected'" },
        do: [
          {
            id: "giveUp",
            type: "raise",
            if: { $expr: 'error.code == "invoice.rejected"' },
            error: { code: "invoice.dropped", message: "Dropped." },
          },
          {
            id: "again",
            type: "try",
            try: [],
            catch: { do: [{ id: "rest", type: "wait", for: "1 minute" }] },
          },
        ],
      },
    };
    const start = JSON.stringify({
      $schema: "https://joingrasp.app/schemas/workflow.v1.json",
      steps: [attempt],
    });
    const stop = { kind: "raise" } as const;
    const one = insertAction(start, { ...topSteps, index: 1 }, stop, i18n);
    // A second one inside the try, and a copy of the first and of the try.
    const two = insertAction(
      one.source,
      { step: "/steps/0", path: "try", index: 1 },
      stop,
      i18n
    );
    const three = duplicateStep(two.source, "/steps/1");
    const four = duplicateStep(three.source, "/steps/0");
    const copy = stepRecordAt(four.source, four.pointer);

    expect({
      problems: [one, two, three, four].map(({ source: text }) =>
        problems(text)
      ),
      first: stepRecordAt(four.source, "/steps/0"),
      added: [one, two, three].map(
        (made) => stepRecordAt(made.source, made.pointer)?.error
      ),
      tries: at(four.source, "steps", 1, "try", 0, "error", "code"),
      caught: copy?.catch,
    }).toMatchObject({
      problems: [[], [], [], []],
      first: { try: [attempt.try[0], {}], catch: attempt.catch },
      added: [
        { code: "run.stopped" },
        { code: "run.stopped2" },
        { code: "run.stopped3" },
      ],
      tries: "invoice.rejected2",
      caught: {
        code: "invoice.rejected2",
        when: { $expr: 'error.code === "invoice.rejected2"' },
        do: [
          {
            if: { $expr: 'error.code == "invoice.rejected2"' },
            error: { code: "invoice.dropped2" },
          },
          { type: "try", catch: { do: [{ type: "wait" }] } },
        ],
      },
    });
  });

  it("keeps a new Stop out of a catch that waits for the usual label", () => {
    const text = JSON.stringify({
      steps: [
        {
          id: "a",
          type: "try",
          try: [],
          catch: { code: "run.stopped", do: [] },
        },
      ],
    });

    expect(stepFor(text, { kind: "raise" }, i18n)).toMatchObject({
      error: { code: "run.stopped2" },
    });
  });
});
