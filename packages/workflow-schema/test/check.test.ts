import { describe, expect, it } from "vite-plus/test";

import { checkWorkflow } from "../src/check.ts";
import { workflowSchemaUrl } from "../src/format.ts";
import {
  decision,
  eventWait,
  everyCall,
  everyOperator,
  everyStep,
  followedBy,
  keeping,
  problemsOf,
  withDecisions,
  withEventWaits,
  withLoops,
} from "./fixtures.ts";

// Checking workflow/1: its Zod schema, each rule refusing with its
// own code, then only what a schema can't say. Each way a document can be
// wrong, refused with where it is.

/** The codes of `document`'s problems by their pointers, or "ok". */
const codesAt = (document: unknown): unknown => {
  const result = checkWorkflow(document);
  return result.ok
    ? "ok"
    : Object.fromEntries(
        result.problems.map(({ pointer, code }) => [pointer, code])
      );
};

/** The codes of `document`'s problems, or "ok". */
const codesOf = (document: unknown): unknown => {
  const result = checkWorkflow(document);
  return result.ok ? "ok" : result.problems.map(({ code }) => code);
};

/** A connection call passing `subject`, as step `id`. */
const mailing = (id: string, subject: unknown) => ({
  id,
  type: "call",
  connection: "mail",
  action: "mail.send",
  args: { to: "ada@example.com", subject },
});

/**
 * `everyStep` with an App binding `alias` listing `functions`, then a
 * call with `call`'s fields.
 */
const callingApp = (
  functions: Record<string, string>,
  call: Record<string, unknown>,
  alias = "notes"
) => {
  const document = followedBy({ id: "noted", type: "call", ...call });
  return {
    ...document,
    bindings: {
      ...document.bindings,
      apps: { [alias]: { app: "app-1", functions } },
    },
  };
};

/** `everyStep` followed by a call whose subject is expression `source`. */
const reading = (source: string) =>
  followedBy(mailing("probe", { $expr: source }));

/** A raise of `invoice.rejected` in `message`, as step `id`. */
const raise = (id: string, message: string) => ({
  id,
  type: "raise",
  error: { code: "invoice.rejected", message },
});

/** `levels` arrays, one inside another, around a string. */
const nested = (levels: number): unknown =>
  levels === 0 ? "x" : [nested(levels - 1)];

/** `nested` as an expression's array literal. */
const deep = (levels: number): string =>
  `${"[".repeat(levels)}"x"${"]".repeat(levels)}`;

/** A call of the mail connection's `action`, as step `id`. */
const sending = (id: string, action: string) => ({
  id,
  type: "call",
  connection: "mail",
  action,
});

const codeOf = (id: string): unknown => codesAt(followedBy(mailing(id, "x")));

const raising = (error: Record<string, unknown>) =>
  codesAt(
    followedBy({
      id: "refuse",
      type: "raise",
      error: { code: "invoice.rejected", message: "No.", ...error },
    })
  );

/** The codes of an event wait's problems, matching by `equals`. */
const matching = (equals: unknown) =>
  codesAt(withEventWaits(eventWait({ match: { field: "/invoice", equals } })));

/** The codes of `everyStep`'s problems with a sensitive parameter of `type`. */
const declaring = (type: Record<string, unknown>) => {
  const document = everyStep();
  return codesAt({
    ...document,
    params: { ...document.params, secret: { label: "Secret", type } },
  });
};

/** The codes of a workflow of `returns` whose early end, in a try, gives `end`. */
const ending = (end: Record<string, unknown>, returns?: unknown) =>
  codesAt({
    $schema: workflowSchemaUrl,
    ...(returns === undefined ? {} : { returns, result: "done" }),
    steps: [
      {
        id: "tried",
        type: "try",
        try: [{ id: "declined", type: "end", ...end }],
        catch: {},
      },
    ],
  });

/** A value step of `value`. */
const prepared = (value: unknown) => ({
  id: "prepared",
  type: "value",
  value,
});

describe("checking a workflow", () => {
  it("accepts every step kind of the format, and every call", () => {
    expect(
      [
        everyStep(),
        everyCall(),
        everyOperator(),
        withDecisions(decision()),
        withEventWaits(eventWait()),
        withLoops(),
        followedBy(keeping()),
      ].map((document) => codesOf(document))
    ).toStrictEqual(Array.from({ length: 7 }, () => "ok"));
  });

  it("refuses a document of another format, and older words", () => {
    expect(
      codesAt({
        $schema: "https://grasp.work/schemas/grasp-workflow/2.json",
        steps: [],
      })
    ).toStrictEqual({ "/$schema": "workflow.version" });
    expect(
      codesAt({
        $schema: workflowSchemaUrl,
        input: { kind: "object", fields: {} },
        permissions: {},
        steps: [],
      })
    ).toStrictEqual({
      "/input": "workflow.unknown_property",
      "/permissions": "workflow.unknown_property",
    });
    expect(
      codesOf(
        followedBy({
          id: "old",
          type: "do",
          binding: "mail",
          operation: "mail.send",
        })
      )
    ).toStrictEqual(["workflow.unknown_step_type"]);
  });

  it("takes what a run returns and its result together, or neither", () => {
    const { result: _result, ...noResult } = everyStep();
    const { returns: _returns, ...noReturns } = everyStep();
    expect(codesOf(noResult)).not.toBe("ok");
    expect(codesOf(noReturns)).not.toBe("ok");
    const { result: _r, returns: _s, ...neither } = everyStep();
    expect(codesOf(neither)).toBe("ok");
  });

  it("refuses two steps of one ID, and a binding of another kind or none", () => {
    expect(codesAt(followedBy(mailing("send", "again")))).toStrictEqual({
      "/steps/5/id": "workflow.duplicate_id",
    });
    expect(
      codesAt(
        followedBy({
          id: "nowhere",
          type: "call",
          connection: "nobody",
          action: "mail.send",
        })
      )
    ).toStrictEqual({ "/steps/5/connection": "workflow.unknown_binding" });
    expect(
      codesAt(
        withDecisions({
          id: "wrong",
          type: "call",
          connection: "approvers",
          action: "mail.send",
        })
      )
    ).toStrictEqual({ "/steps/5/connection": "workflow.binding_kind" });
    const { model: _model, ...noModel } = everyStep().bindings;
    expect(codesAt({ ...everyStep(), bindings: noModel })).toStrictEqual({
      "/steps/2": "workflow.unknown_binding",
    });
  });

  it("holds a call to one member, never none", () => {
    expect(codesOf(followedBy({ id: "neither", type: "call" }))).toStrictEqual([
      "workflow.call_kind",
    ]);
  });

  it("holds every kind's bindings together to one limit, `model` one of them", () => {
    const document = everyStep();
    // `everyStep` holds two: `ai` and the `mail` connection.
    const withEvents = (count: number) => ({
      ...document,
      bindings: {
        ...document.bindings,
        events: Object.fromEntries(
          Array.from({ length: count }, (_, index) => [
            `replies${index}`,
            { contract: "grasp.replies@1" },
          ])
        ),
      },
    });
    expect({
      most: codesAt(withEvents(62)),
      over: codesAt(withEvents(63)),
    }).toStrictEqual({
      most: "ok",
      over: { "/bindings": "workflow.too_many_bindings" },
    });
  });

  it("calls an App's function only by an ID its App binding lists, never a prototype's name", () => {
    const listed = { "fn-create": "notes.create", "fn-list": "notes.list" };
    expect({
      listed: codesOf(
        callingApp(listed, { app: "notes", function: "fn-create" })
      ),
      unlisted: codesAt(
        callingApp(listed, { app: "notes", function: "fn-remove" })
      ),
      undeclaredApp: codesAt(
        callingApp(listed, { app: "crm", function: "fn-create" })
      ),
      // A connection's alias is no App's.
      connection: codesAt(
        callingApp(listed, { app: "mail", function: "fn-create" })
      ),
      prototypeId: codesAt(
        callingApp(
          { constructor: "notes.create" },
          { app: "notes", function: "constructor" }
        )
      ),
      prototypePath: codesAt(
        callingApp(
          { "fn-create": "notes.__proto__" },
          { app: "notes", function: "fn-create" }
        )
      ),
      // Two functions one member, or one a member of the other.
      sameMember: codesAt(
        callingApp(
          { "fn-a": "notes.create", "fn-b": "notes.create" },
          { app: "notes", function: "fn-a" }
        )
      ),
      shadowed: codesAt(
        callingApp(
          { "fn-a": "notes.create", "fn-b": "notes.create.fast" },
          { app: "notes", function: "fn-a" }
        )
      ),
      sensitive: codesAt(
        callingApp(listed, {
          app: "notes",
          function: "fn-create",
          args: { title: { $expr: "params.token" } },
        })
      ),
      sharedAlias: codesAt(
        callingApp(listed, { app: "mail", function: "fn-create" }, "mail")
      ),
    }).toStrictEqual({
      listed: "ok",
      unlisted: { "/steps/5/function": "workflow.unknown_binding" },
      undeclaredApp: { "/steps/5/app": "workflow.unknown_binding" },
      connection: { "/steps/5/app": "workflow.unknown_binding" },
      prototypeId: {
        "/bindings/apps/notes/functions/constructor": "workflow.invalid_name",
        "/steps/5/function": "workflow.invalid_name",
      },
      prototypePath: {
        "/bindings/apps/notes/functions/fn-create": "workflow.invalid_name",
      },
      sameMember: {
        "/bindings/apps/notes/functions/fn-b": "workflow.duplicate",
      },
      shadowed: {
        "/bindings/apps/notes/functions/fn-b": "workflow.duplicate",
      },
      sensitive: { "/steps/5/args/title/$expr": "workflow.sensitive" },
      sharedAlias: {
        "/bindings/connectors/mail": "workflow.duplicate_alias",
      },
    });
  });

  it("names an App under one alias, and calls at most as many functions as a test run answers", () => {
    const listed = callingApp(
      { "fn-create": "notes.create" },
      { app: "notes", function: "fn-create" }
    );
    const twice = {
      ...listed,
      bindings: {
        ...listed.bindings,
        apps: {
          ...listed.bindings.apps,
          others: { app: "app-1", functions: { "fn-list": "notes.list" } },
        },
      },
    };
    /** 33 functions, each its own member. */
    const functions = Object.fromEntries(
      Array.from({ length: 33 }, (_, index) => [
        `fn-${index}`,
        `notes.call${index}`,
      ])
    );
    const one = callingApp(functions, { app: "notes", function: "fn-0" });
    // 66 in all, across two Apps.
    const many = {
      ...one,
      bindings: {
        ...one.bindings,
        apps: { ...one.bindings.apps, crm: { app: "app-2", functions } },
      },
    };
    expect({ twice: codesAt(twice), many: codesAt(many) }).toStrictEqual({
      twice: { "/bindings/apps/others/app": "workflow.duplicate" },
      many: { "/bindings/apps": "workflow.out_of_bounds" },
    });
  });

  it("refuses one alias under two kinds, and `ai` for anything but the model", () => {
    const document = everyStep();
    expect(
      codesAt({
        ...document,
        bindings: {
          ...document.bindings,
          decisions: { mail: { contract: "grasp.approvals@1" } },
          events: { ai: { contract: "grasp.replies@1" } },
        },
      })
    ).toMatchObject({
      "/bindings/decisions/mail": "workflow.duplicate_alias",
      "/bindings/events/ai": "workflow.duplicate_alias",
    });
  });

  it("names a step by an identifier that shadows nothing the code binds", () => {
    const reserved = [
      "args",
      "params",
      "run",
      "state",
      "inbox",
      "error",
      "current",
      "item",
      "output",
      "ctx",
      "thrown",
      "defineWorkflow",
      "v",
      "caughtError",
      "itemsOf",
      "sensitiveParam",
      "constructor",
      "prototype",
      "delete",
      "new",
      "await",
      "undefined",
      "eval",
    ];
    const invalid = ["send-invoice", "Send", "_send", "__proto__", "a.b"];
    expect({
      reserved: reserved.map((id) => codeOf(id)),
      invalid: invalid.map((id) => codeOf(id)),
      fine: codeOf("sendInvoice2"),
    }).toStrictEqual({
      reserved: reserved.map(() => ({ "/steps/5/id": "workflow.reserved_id" })),
      invalid: invalid.map(() => ({ "/steps/5/id": "workflow.invalid_id" })),
      fine: "ok",
    });
  });

  it("lets an expression read only the results of steps that ran before it, by their IDs", () => {
    // A later step, a step in an earlier step's list, and its own.
    const { result: _result, returns: _returns, ...open } = everyStep();
    const later = codesAt({
      ...open,
      steps: [mailing("first", { $expr: "second.id" }), mailing("second", "x")],
    });
    const at = "/steps/5/args/subject/$expr";
    expect({
      later,
      nested: codesAt(reading("fetch.id")),
      // Steps that have no result.
      noResult: codesAt(reading("linger.id")),
      flow: codesAt(reading("known")),
      unknown: codesAt(reading("nobody.id")),
      fine: codesOf(reading("send.id + greet.line")),
    }).toStrictEqual({
      later: { "/steps/0/args/subject/$expr": "workflow.unreadable" },
      nested: { [at]: "workflow.unreadable" },
      noResult: { [at]: "workflow.unreadable" },
      flow: { [at]: "workflow.unreadable" },
      unknown: { [at]: "expression.global" },
      fine: "ok",
    });
  });

  it("binds current only for a repeat and exposes completed steps only after its body", () => {
    const loop = {
      type: "repeat",
      id: "pages",
      do: [{ id: "page", type: "value", value: { $expr: "current" } }],
      until: { $expr: "page.done" },
      next: { $expr: "page.next" },
      collect: { $expr: "page.items" },
    };
    const changing = (change: Record<string, unknown>) =>
      codesAt(followedBy({ ...loop, ...change }));
    const read = mailing("summary", { $expr: "pages.length" });
    expect({
      valid: codesAt(followedBy(loop, read)),
      initial: changing({ initial: { $expr: "current" } }),
      inner: changing({ initial: { $expr: "page" } }),
      guard: changing({ if: { $expr: "current" } }),
      self: changing({ until: { $expr: "pages.length" } }),
      missing: codesAt(followedBy({ ...loop, collect: undefined }, read)),
      outside: codesAt(
        followedBy(loop, mailing("summary", { $expr: "current" }))
      ),
      sensitive: changing({ next: { $expr: "params.token" } }),
      fits: changing({ initial: nested(31), next: nested(31) }),
      depth: changing({
        initial: nested(32),
        next: nested(32),
        collect: nested(31),
      }),
    }).toStrictEqual({
      valid: "ok",
      initial: { "/steps/5/initial/$expr": "expression.global" },
      inner: { "/steps/5/initial/$expr": "workflow.unreadable" },
      guard: { "/steps/5/if/$expr": "expression.global" },
      self: { "/steps/5/until/$expr": "workflow.unreadable" },
      missing: { "/steps/6/args/subject/$expr": "workflow.unreadable" },
      outside: { "/steps/6/args/subject/$expr": "expression.global" },
      sensitive: { "/steps/5/next/$expr": "workflow.sensitive" },
      fits: "ok",
      depth: {
        "/steps/5/initial": "workflow.arguments_too_deep",
        "/steps/5/next": "workflow.arguments_too_deep",
        "/steps/5/collect": "workflow.arguments_too_deep",
      },
    });
  });

  it("collects each item's results after its steps and exposes only the list outside", () => {
    const loop = {
      id: "invoices",
      type: "forEach",
      items: { $expr: "args.pages" },
      do: [
        { id: "owner", type: "value", value: { $expr: "item.owner" } },
        {
          id: "marks",
          type: "forEach",
          items: { $expr: "item.marks" },
          do: [],
          collect: { $expr: "item" },
        },
      ],
    };
    const collecting = (collect: unknown) =>
      codesAt(followedBy({ ...loop, collect }));
    const useList = mailing("summary", { $expr: "invoices.length" });
    expect({
      after: codesAt(
        followedBy(
          {
            ...loop,
            collect: {
              name: { $expr: "owner" },
              open: { $expr: "item.open" },
              marks: { $expr: "marks" },
              line: { $expr: "greet.line" },
            },
          },
          useList
        )
      ),
      plain: codesAt(followedBy(loop, useList)),
      self: collecting({ $expr: "invoices" }),
      tooSoon: codesAt(followedBy({ ...loop, while: { $expr: "owner" } })),
      outside: codesAt(
        followedBy(
          { ...loop, collect: null },
          mailing("summary", { $expr: "marks" })
        )
      ),
      sensitive: collecting({ $expr: "params.token" }),
      fits: collecting(nested(30)),
      tooDeep: collecting(nested(31)),
    }).toStrictEqual({
      after: "ok",
      plain: { "/steps/6/args/subject/$expr": "workflow.unreadable" },
      self: { "/steps/5/collect/$expr": "workflow.unreadable" },
      tooSoon: { "/steps/5/while/$expr": "workflow.unreadable" },
      outside: { "/steps/6/args/subject/$expr": "workflow.unreadable" },
      sensitive: { "/steps/5/collect/$expr": "workflow.sensitive" },
      fits: "ok",
      tooDeep: { "/steps/5/collect": "workflow.arguments_too_deep" },
    });
  });

  it("offers the cursor in unknown-name diagnostics only after a repeat starts", () => {
    const missing = { $expr: "missing" };
    const checked = checkWorkflow(
      followedBy({
        id: "poll",
        type: "repeat",
        initial: missing,
        do: [],
        until: missing,
      })
    );
    expect(
      checked.ok
        ? []
        : checked.problems.map(({ pointer, message }) => [
            pointer,
            message.includes("current"),
          ])
    ).toStrictEqual([
      ["/steps/5/initial/$expr", false],
      ["/steps/5/until/$expr", true],
    ]);
  });

  it("lets `error` be read only in a catch, and `item` only in a loop", () => {
    expect(codesAt(reading("error.code"))).toStrictEqual({
      "/steps/5/args/subject/$expr": "expression.global",
    });
    expect(codesAt(reading("item.name"))).toStrictEqual({
      "/steps/5/args/subject/$expr": "expression.global",
    });
  });

  it("keeps a sensitive parameter to a connection call's args, whole", () => {
    expect(codesOf(reading("params.greeting"))).toBe("ok");
    expect(codesAt(reading('params.token + "!"'))).toStrictEqual({
      "/steps/5/args/subject/$expr": "workflow.unreadable",
    });
    expect(
      codesAt(
        followedBy({
          id: "told",
          type: "generate",
          instructions: { $expr: "params.token" },
          input: {},
          returns: { kind: "string" },
        })
      )
    ).toStrictEqual({ "/steps/5/instructions/$expr": "workflow.sensitive" });
  });

  it("lets `inbox.<alias>` read only a declared event binding's reply address", () => {
    expect(codesAt(reading("inbox.mail"))).toStrictEqual({
      "/steps/5/args/subject/$expr": "workflow.unreadable",
    });
    expect(
      codesOf(withEventWaits(mailing("asked", { $expr: "inbox.replies" })))
    ).toBe("ok");
  });

  it("holds a decision to its binding, and an event wait to its binding and a timeout", () => {
    expect(
      codesAt(withDecisions(decision({ decision: "mail" })))
    ).toStrictEqual({ "/steps/5/decision": "workflow.binding_kind" });
    expect(
      codesAt(withEventWaits(eventWait({ events: "mail" })))
    ).toStrictEqual({ "/steps/5/events": "workflow.binding_kind" });
    const { timeout: _timeout, ...endless } = eventWait();
    expect(codesAt(withEventWaits(endless))).toStrictEqual({
      "/steps/5": "workflow.missing_property",
    });
    expect(
      codesAt(withEventWaits(eventWait({ eventType: " padded" })))
    ).toStrictEqual({ "/steps/5/eventType": "workflow.invalid_event_type" });
    expect(
      codesOf(
        withEventWaits(
          eventWait({
            match: { field: "/invoice", equals: { $expr: "send.id" } },
          })
        )
      )
    ).toBe("ok");
  });

  it("keeps state only from a call or generate step's own result, of declared keys", () => {
    expect(codesOf(followedBy(keeping()))).toBe("ok");
    expect(
      codesAt(followedBy(keeping({ state: { unknown: true } })))
    ).toStrictEqual({
      "/steps/5/state/unknown": "workflow.undeclared_state_key",
    });
    expect(
      codesAt(followedBy(keeping({ state: { runs: "many" } })))
    ).toStrictEqual({ "/steps/5/state/runs": "workflow.state_type" });
    expect(
      codesAt(followedBy({ id: "nap", type: "wait", for: "1 hour", state: {} }))
    ).toStrictEqual({ "/steps/5/state": "workflow.state_not_allowed" });
  });

  it("keeps a step's ID from the name of a retrying try's `when`", () => {
    // `everyStep`'s try `guarded` retries by a `when`: `guardedRetries`.
    expect(codesAt(followedBy(mailing("guardedRetries", "x")))).toStrictEqual({
      "/steps/5/id": "workflow.duplicate_id",
    });
    // A retry with no `when` of its own still retries only where its
    // catch's `when` would take the failure: by `probeRetries`.
    expect(
      codesAt(
        followedBy(
          {
            id: "probe",
            type: "try",
            try: [mailing("probed", "x")],
            catch: {
              when: { $expr: 'error.code !== ""' },
              retry: { attempts: 2, delay: "1 minute", backoff: "constant" },
            },
          },
          mailing("probeRetries", "x")
        )
      )
    ).toStrictEqual({ "/steps/6/id": "workflow.duplicate_id" });
    // A try inside a retrying one whose catch takes a failure by its
    // `when`: whether it takes it is `innerTakes`, which only such a try
    // declares.
    const aroundInner = (id: string, retry?: unknown) =>
      followedBy(
        {
          id: "outer",
          type: "try",
          try: [
            {
              id: "inner",
              type: "try",
              try: [mailing("deep", "x")],
              catch: { when: { $expr: "true" } },
            },
          ],
          catch: retry === undefined ? {} : { retry },
        },
        mailing(id, "x")
      );
    const retry = { attempts: 2, delay: "1 minute", backoff: "constant" };
    expect({
      retrying: codesAt(aroundInner("innerTakes", retry)),
      notRetrying: codesOf(aroundInner("innerTakes")),
    }).toStrictEqual({
      retrying: { "/steps/6/id": "workflow.duplicate_id" },
      notRetrying: "ok",
    });
  });

  it("allows one retrying try around a step, never one inside another", () => {
    const retry = { attempts: 2, delay: "1 minute", backoff: "constant" };
    expect(
      codesAt(
        followedBy({
          id: "outer",
          type: "try",
          try: [
            {
              id: "inner",
              type: "try",
              try: [mailing("deep", "x")],
              catch: { retry },
            },
          ],
          catch: { retry },
        })
      )
    ).toStrictEqual({ "/steps/5/try/0/catch/retry": "workflow.retry_nested" });
  });

  it("refuses a raise passing its error off as the platform's", () => {
    for (const code of [
      "connect.unavailable",
      "workflow.failed",
      "permission.denied",
    ]) {
      expect(
        codesAt(
          followedBy({
            id: "fake",
            type: "raise",
            error: { code, message: "No." },
          })
        )
      ).toStrictEqual({
        "/steps/5/error/code": "workflow.reserved_error_code",
      });
    }
    expect(
      codesAt(
        followedBy({
          id: "malformed",
          type: "raise",
          error: { code: "Not A Code", message: "No." },
        })
      )
    ).toStrictEqual({ "/steps/5/error/code": "workflow.invalid_name" });
  });

  it("refuses a raise whose error `KnownError` can't build, at the part that can't be", () => {
    expect({
      // 250 emoji: 250 characters the schema counts, 500 code units.
      longest: raising({ message: "\u{1F600}".repeat(250) }),
      // 300 emoji: under the schema's 500 characters, 600 code units.
      emoji: raising({ message: "\u{1F600}".repeat(300) }),
      deepest: raising({ details: nested(31) }),
      tooDeep: raising({ details: nested(32) }),
      tooLarge: raising({ details: { note: "x".repeat(16 * 1024) } }),
    }).toStrictEqual({
      longest: "ok",
      emoji: { "/steps/5/error/message": "workflow.invalid_error" },
      deepest: "ok",
      tooDeep: { "/steps/5/error/details": "workflow.invalid_error" },
      tooLarge: { "/steps/5/error/details": "workflow.invalid_error" },
    });
  });

  it("holds one code to one raise, so a run that fails with it is that raise", () => {
    expect({
      same: codesAt(followedBy(raise("first", "No."), raise("again", "No."))),
      other: codesAt(
        followedBy(raise("first", "No."), raise("again", "Not now."))
      ),
    }).toStrictEqual({
      same: { "/steps/6/error/code": "workflow.duplicate" },
      other: { "/steps/6/error/code": "workflow.duplicate" },
    });
  });

  it("refuses two actions of a connection that a call would read as one member", () => {
    expect(
      codesAt(
        followedBy(
          sending("plain", "mail.send-mail"),
          sending("camel", "mail.sendMail")
        )
      )
    ).toStrictEqual({ "/steps/6/action": "workflow.duplicate" });
    // One a member of the other: `notes` can't be called and hold `add`.
    expect(
      codesAt(
        followedBy(
          sending("listed", "mail.notes"),
          sending("added", "mail.notes.add")
        )
      )
    ).toStrictEqual({ "/steps/6/action": "workflow.duplicate" });
  });

  it("passes two actions of a connection that nest only without their contract's group, each read by its whole name", () => {
    // Of `connector.mail@1`, group `mail`: `notes` and `notes.add` without
    // it, `mail.notes` and `notes.add` whole.
    expect(
      codesOf(
        followedBy(
          sending("listed", "mail.notes"),
          sending("added", "notes.add")
        )
      )
    ).toBe("ok");
  });

  it("refuses a decision's input and a state value nested deeper than a value the host takes", () => {
    expect({
      input: codesOf(withDecisions(decision({ input: nested(32) }))),
      inputTooDeep: codesAt(withDecisions(decision({ input: nested(33) }))),
      state: codesOf(
        followedBy(keeping({ state: { kept: { $expr: deep(32) } } }))
      ),
      stateTooDeep: codesAt(
        followedBy(keeping({ state: { kept: { $expr: deep(33) } } }))
      ),
    }).toStrictEqual({
      input: "ok",
      inputTooDeep: { "/steps/5/input": "workflow.arguments_too_deep" },
      state: "ok",
      stateTooDeep: {
        "/steps/5/state/kept": "workflow.arguments_too_deep",
      },
    });
  });

  it("refuses a duration longer than a year", () => {
    expect(
      codesAt(followedBy({ id: "forever", type: "wait", for: "53 weeks" }))
    ).toStrictEqual({ "/steps/5/for": "workflow.duration_too_long" });
  });

  it("refuses a descriptor that is both optional and defaulted by its own code, whatever its field is named", () => {
    const both = { kind: "string", optional: true, default: "x" };
    expect(
      codesAt({
        ...everyStep(),
        args: { kind: "object", fields: { id: both, timeout: both } },
      })
    ).toStrictEqual({
      "/args/fields/id": "schema.invalid",
      "/args/fields/timeout": "schema.invalid",
    });
  });

  it("refuses `state` on a binding as a property it doesn't have, and names each alias's own problem", () => {
    const document = everyStep();
    expect({
      binding: codesAt({
        ...document,
        bindings: {
          ...document.bindings,
          connectors: { mail: { contract: "connector.mail@1", state: {} } },
        },
      }),
      into: codesAt(
        followedBy({ ...sending("kept", "mail.read"), into: "my files" })
      ),
      from: codesAt(
        followedBy({ ...sending("attached", "mail.send"), from: "_files" })
      ),
      files: codesAt(
        followedBy({ id: "listed", type: "call", files: "1st", action: "list" })
      ),
      brain: codesAt(
        followedBy({
          id: "recalled",
          type: "call",
          brain: "the brain",
          action: "recall",
        })
      ),
    }).toStrictEqual({
      binding: {
        "/bindings/connectors/mail/state": "workflow.unknown_property",
      },
      into: { "/steps/5/into": "workflow.invalid_alias" },
      from: { "/steps/5/from": "workflow.invalid_alias" },
      files: { "/steps/5/files": "workflow.invalid_alias" },
      brain: { "/steps/5/brain": "workflow.invalid_alias" },
    });
  });

  it("matches an event wait by an expression, or by text, a number or a boolean the run takes, at most 512 characters as JSON", () => {
    const at = "/steps/5/match/equals";
    expect({
      // 510 characters of text, 512 as JSON with its quotes.
      longest: matching("x".repeat(510)),
      tooLong: matching("x".repeat(511)),
      escaped: matching(`${"x".repeat(509)}"`),
      number: matching(42),
      boolean: matching(true),
      none: matching(null),
      list: matching(["x"]),
      object: matching({ invoice: "x" }),
    }).toStrictEqual({
      longest: "ok",
      tooLong: { [at]: "workflow.out_of_bounds" },
      escaped: { [at]: "workflow.out_of_bounds" },
      number: "ok",
      boolean: "ok",
      none: { [at]: "workflow.wrong_type" },
      list: { [at]: "workflow.wrong_type" },
      object: {
        [at]: "workflow.missing_property",
        [`${at}/invoice`]: "workflow.unknown_property",
      },
    });
  });

  it("refuses an expression's key in a raise's details, at any depth, which are plain JSON", () => {
    expect({
      top: raising({ details: { $expr: "args.reason" } }),
      nested: raising({ details: { lines: [{ $expr: "args.reason" }] } }),
      plain: raising({ details: { expr: "args.reason" } }),
    }).toStrictEqual({
      top: { "/steps/5/error/details/$expr": "workflow.not_allowed" },
      nested: {
        "/steps/5/error/details/lines/0/$expr": "workflow.not_allowed",
      },
      plain: "ok",
    });
  });

  it("refuses every value a sensitive parameter's type holds as sensitive, a default at its top included", () => {
    const at = "/params/secret/type";
    expect({
      top: declaring({ kind: "string", default: "hunter2" }),
      nested: declaring({
        kind: "object",
        fields: { key: { kind: "string", default: "hunter2" } },
      }),
      none: declaring({ kind: "string" }),
    }).toStrictEqual({
      top: { [at]: "workflow.sensitive" },
      nested: { [at]: "workflow.sensitive" },
      none: "ok",
    });
  });

  it("answers what a caller relies on: args, returns and each parameter", () => {
    const result = checkWorkflow(everyStep());
    if (!result.ok) {
      throw new Error("everyStep is valid");
    }
    expect(result.workflow.contract.args).toMatchObject({ kind: "object" });
    expect(result.workflow.contract.returns).toMatchObject({ kind: "object" });
    expect([...result.workflow.contract.params.keys()]).toStrictEqual([
      "greeting",
      "token",
    ]);
    const { result: _r, returns: _s, args: _a, ...bare } = everyStep();
    const plain = checkWorkflow({ ...bare, steps: [] });
    expect(plain.ok && plain.workflow.contract.returns).toMatchObject({
      kind: "null",
    });
  });

  it("checks literal results against their schemas and leaves expressions for the run", () => {
    const returns = { kind: "array", item: { kind: "string" } };
    const resultOf = (result: unknown) =>
      codesAt({ $schema: workflowSchemaUrl, steps: [], returns, result });
    expect([
      resultOf(null),
      resultOf(["ok", 42]),
      resultOf(["ok"]),
      resultOf([{ $expr: ' "ok" ' }]),
    ]).toStrictEqual([
      { "/result": "workflow.result_type" },
      { "/result": "workflow.result_type" },
      "ok",
      "ok",
    ]);
  });

  it("holds an early end's result to what the workflow returns, wherever it stands", () => {
    const text = { kind: "string" };
    const at = "/steps/0/try/0";
    expect({
      fits: ending({ result: "declined" }, text),
      computed: ending({ result: { $expr: "run.id" } }, text),
      nothing: ending({}),
      unfit: ending({ result: 42 }, text),
      missing: ending({}, text),
      undeclared: ending({ result: "declined" }),
    }).toStrictEqual({
      fits: "ok",
      computed: "ok",
      nothing: "ok",
      unfit: { [`${at}/result`]: "workflow.result_type" },
      missing: { [`${at}/result`]: "end.missing_result" },
      undeclared: { [`${at}/result`]: "workflow.not_allowed" },
    });
  });

  it("holds each literal part of a result to `returns`, and lets only a draft's early end lack a required one", () => {
    const returns = {
      kind: "object",
      fields: {
        who: { kind: "string" },
        paid: { kind: "boolean" },
        note: { kind: "string", nullable: true },
        tag: { kind: "string", optional: true },
      },
    };
    const who = { $expr: "run.id" };
    const whole = { who, paid: true, note: null };
    const lacking = { who };
    const documentOf = (result: unknown, ended: unknown) => ({
      $schema: workflowSchemaUrl,
      returns,
      result,
      steps: [
        {
          id: "declined",
          type: "end",
          ...(ended === undefined ? {} : { result: ended }),
        },
      ],
    });
    const drafted = (ended?: unknown) => {
      const outcome = checkWorkflow(documentOf(whole, ended), { draft: true });
      const problems = outcome.ok
        ? outcome.workflow.incomplete
        : outcome.problems;
      return {
        drawn: outcome.ok,
        problems: problems
          .map(({ code, pointer }) => `${code} ${pointer}`)
          .toSorted(),
      };
    };
    const at = "/steps/0/result";
    expect({
      whole: codesAt(documentOf(whole, whole)),
      wrongNull: codesAt(documentOf({ ...whole, paid: null }, whole)),
      lackingResult: codesAt(documentOf(lacking, whole)),
      lackingEnd: codesAt(documentOf(whole, lacking)),
      drafts: {
        whole: drafted(whole),
        wrongNull: drafted({ ...whole, paid: null }),
        lacking: drafted(lacking),
        none: drafted(),
      },
    }).toStrictEqual({
      whole: "ok",
      wrongNull: { "/result": "workflow.result_type" },
      lackingResult: { "/result": "workflow.result_type" },
      lackingEnd: {
        [`${at}/paid`]: "end.missing_result",
        [`${at}/note`]: "end.missing_result",
      },
      drafts: {
        whole: { drawn: true, problems: [] },
        wrongNull: {
          drawn: false,
          problems: [`workflow.result_type ${at}`],
        },
        lacking: {
          drawn: true,
          problems: [
            `end.missing_result ${at}/note`,
            `end.missing_result ${at}/paid`,
          ],
        },
        none: { drawn: true, problems: [`end.missing_result ${at}`] },
      },
    });
  });

  it("reads a prepared value only after it, and prepares none from a sensitive parameter", () => {
    const text = { $expr: "'Dear ' + args.who" };
    const sensitive = everyStep();
    expect({
      after: codesAt(
        followedBy(
          prepared({ text }),
          mailing("probe", { $expr: "prepared.text" })
        )
      ),
      before: codesAt(
        followedBy(
          mailing("probe", { $expr: "prepared.text" }),
          prepared({ text })
        )
      ),
      sensitive: codesAt({
        ...sensitive,
        params: {
          ...sensitive.params,
          secret: { label: "Secret", type: { kind: "string" } },
        },
        steps: [...sensitive.steps, prepared({ $expr: "params.secret" })],
      }),
    }).toStrictEqual({
      after: "ok",
      before: { "/steps/5/args/subject/$expr": "workflow.unreadable" },
      sensitive: { "/steps/5/value/$expr": "workflow.sensitive" },
    });
  });

  it("refuses own __proto__ keys on steps, expressions, value bounds, raise details and object descriptors", () => {
    const stepWithProto: unknown = JSON.parse(
      `{"$schema":"${workflowSchemaUrl}","steps":[{"id":"w","type":"wait","for":"1 minute","__proto__":1}]}`
    );
    const exprWithProto: unknown = JSON.parse(
      `{"$schema":"${workflowSchemaUrl}","bindings":{"model":{"contract":"grasp/ai"}},"steps":[{"id":"g","type":"generate","instructions":"hi","input":{"__proto__":1,"$expr":"\\"hi\\""},"returns":{"kind":"string"}}]}`
    );
    const detailsWithProtoExpr: unknown = JSON.parse(
      `{"$schema":"${workflowSchemaUrl}","steps":[{"id":"r","type":"raise","error":{"code":"x.y","message":"boom","details":{"__proto__":{"$expr":"args.x"}}}}]}`
    );
    const descriptorWithProto: unknown = JSON.parse(
      `{"$schema":"${workflowSchemaUrl}","args":{"kind":"object","fields":{"__proto__":{"kind":"string"}}},"steps":[]}`
    );
    const maxPlusProto: unknown = JSON.parse(
      `{${Array.from({ length: 1024 }, (_, i) => `"k${i}":1`).join(",")},"__proto__":1}`
    );
    const overMaxValue = {
      $schema: workflowSchemaUrl,
      bindings: { model: { contract: "grasp/ai" } },
      steps: [
        {
          id: "g",
          type: "generate",
          instructions: "hi",
          input: maxPlusProto,
          returns: { kind: "string" },
        },
      ],
    };

    expect({
      step: codesAt(stepWithProto),
      expr: codesAt(exprWithProto),
      details: codesAt(detailsWithProtoExpr),
      descriptor: codesAt(descriptorWithProto),
      overMax: codesAt(overMaxValue),
    }).toStrictEqual({
      step: { "/steps/0/__proto__": "workflow.unknown_property" },
      expr: { "/steps/0/input/__proto__": "workflow.unknown_property" },
      details: {
        "/steps/0/error/details/__proto__": "workflow.unknown_property",
      },
      descriptor: { "/args/fields/__proto__": "workflow.unknown_property" },
      overMax: { "/steps/0/input/__proto__": "workflow.unknown_property" },
    });
  });

  it("reports missing required union properties as missing_property rather than wrong_type", () => {
    const missingGenerate = {
      $schema: workflowSchemaUrl,
      bindings: { model: { contract: "grasp/ai" } },
      steps: [{ id: "g", type: "generate", returns: { kind: "string" } }],
    };
    const missingWaitEvent = withEventWaits({
      id: "w",
      type: "waitForEvent",
      timeout: "1 hour",
      match: { field: "/id" },
    });
    const missingDoc: unknown = undefined;
    expect({
      generate: codesAt(missingGenerate),
      waitEvent: codesAt(missingWaitEvent),
      nonObject: codesAt(missingDoc),
    }).toStrictEqual({
      generate: { "/steps/0": "workflow.missing_property" },
      waitEvent: {
        "/steps/5": "workflow.missing_property",
        "/steps/5/match": "workflow.missing_property",
      },
      nonObject: { "": "workflow.wrong_type" },
    });
  });
});

describe("expressions reaching past the run's data", () => {
  // The threat model's first layer (`@grasp-os/runtime/check`):
  // whatever the document says, no expression reaches a prototype, a
  // computed name or a function.
  const refused = [
    "args.__proto__",
    "args.who.constructor",
    "send.constructor.constructor",
    "args.prototype",
    "({ __proto__: args })",
    "({ constructor: args })",
    "({ constructor })",
    'args["__proto__"]',
    'args["constructor"]',
    "args[args.who]",
    "args[1 + 1]",
    '"constructor" in args',
    "args instanceof args",
    "args.who.__lookupGetter__",
    "Object.getPrototypeOf(args)",
    "Date.now()",
    "Math.random()",
    "globalThis",
    "this",
    "(() => args)()",
    "args.lines.forEach((line) => line)",
    "args.lines.map(args.fn)",
    "Function('return this')()",
  ];

  it.each(refused)("refuses `%s`", (source) => {
    expect(problemsOf(reading(source)).length).toBeGreaterThan(0);
  });

  it("lets data's own fields named like a prototype's methods be read", () => {
    expect(
      [
        "args.values",
        "send.toString",
        // oxlint-disable-next-line no-template-curly-in-string -- an expression's template literal
        "`${args.who}`",
      ].map((source) => codesOf(reading(source)))
    ).toStrictEqual(["ok", "ok", "ok"]);
  });
});
