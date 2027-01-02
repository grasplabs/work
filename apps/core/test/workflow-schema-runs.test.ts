import { platformLimits } from "@grasp-os/shared/platform-limits";
import { valueDepth } from "@grasp-os/shared/value-depth";
import { workflowErrors } from "@grasp-os/shared/workflows";
import { env } from "cloudflare:workers";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
} from "vite-plus/test";

import type { HostedSealedRun } from "../src/workflows/sealed-run.ts";
import { endLiveResourceRuns } from "./json-workflow-apps.ts";
import { answeringProvider, connectModels } from "./model-provider.ts";
import {
  allowedModel,
  answerAs,
  checkedCalls,
  codeOf,
  deadlinePasses,
  decidingEngine,
  decisionsOf,
  decisionWorkflow,
  failedWith,
  hello,
  journalingEngine,
  ranAs,
  retryingEngine,
  reviewRun,
  sealedWorkflow,
  serving,
  waitingRun,
} from "./sealed-run-harness.ts";
import type {
  Engine,
  Journaled,
  Reviewed,
  Sealed,
} from "./sealed-run-harness.ts";
import {
  declared,
  fail,
  generated,
  guardedRan,
  objectOf,
  rowsOf,
  tell,
  unavailable,
} from "./workflow-schema-runs.ts";

/** Step `id` calling `action` of `mail`, in a try that takes any failure. */
const calling = (id: string, action: string) => ({
  id: `${id}Tried`,
  type: "try",
  try: [{ id, type: "call", connection: "mail", action, args: {} }],
  catch: {},
});

/**
 * `engine`, its activation evicted as step `name` was to start: nothing
 * of that step or after it journaled, as a later activation finds it.
 */
const evictedBefore = (engine: Engine, name: string): Engine => ({
  leaseOf: engine.leaseOf,
  step: {
    ...engine.step,
    do: async (step, config, fn) => {
      if (step === name) {
        throw new Error("The activation was evicted");
      }
      return await engine.step.do(step, config, fn);
    },
  },
});

const greeting = { kind: "object", fields: { line: { kind: "string" } } };

/** Try `guarded` around `inside`: its catch takes, and retries, while these hold. */
const guarded = (
  inside: unknown[],
  when: { catch: string; retry?: string }
) => ({
  id: "guarded",
  type: "try",
  try: inside,
  catch: {
    when: { $expr: when.catch },
    retry: {
      attempts: 3,
      delay: "1 second",
      backoff: "constant",
      ...(when.retry === undefined ? {} : { when: { $expr: when.retry } }),
    },
    do: [tell],
  },
});

const items = (count: number) => ({
  $expr: JSON.stringify(Array.from({ length: count }, () => 0)),
});

/** 100 outer visits, 9,800 empty inner visits and 98 skipped calls.
 * Exactly two items remain for the steps that follow. */
const almostAllItems = () => [
  {
    id: "batches",
    type: "forEach",
    items: items(100),
    do: [{ id: "empty", type: "forEach", items: items(98), do: [] }],
  },
  {
    id: "skipping",
    type: "forEach",
    items: items(98),
    do: [
      {
        ...fail,
        id: "skipped",
        if: { $expr: "item > 0" },
        args: { to: "a", subject: "never" },
      },
    ],
  },
];

/**
 * `guarded` in each page of a loop, around a loop over the page's rows:
 * where the try is written, `item` is the page, which says to retry;
 * inside the rows, where its step fails, it is a row, which says not to.
 */
const inPages = (when: { catch: string; retry?: string }) => [
  {
    id: "pages",
    type: "forEach",
    items: { $expr: "[{ again: true, rows: [{ again: false }] }]" },
    do: [
      guarded(
        [
          {
            id: "rows",
            type: "forEach",
            items: { $expr: "item.rows" },
            do: [fail],
          },
        ],
        when
      ),
    ],
  },
];

/** `decisionWorkflow`'s decision binding, as a document declares it. */
const approval = { decisions: { approval: { contract: "grasp.approvals@1" } } };

/** `decisionWorkflow`'s input: who reviews, and which invoice. */
const reviewing = objectOf({
  reviewer: { kind: "string" },
  invoice: { kind: "string" },
});

/** A decision of binding `approval` on input `{ reviewer, invoice }`. */
const review = (change: Record<string, unknown> = {}) => ({
  id: "review",
  type: "decide",
  decision: "approval",
  recipients: [{ $expr: "args.reviewer" }, "role:builder"],
  prompt: "Approve the invoice",
  input: { invoice: { $expr: "args.invoice" } },
  timeout: "7 days",
  ...change,
});

/** What a run ends with: how decision `review` ended, as later steps read it. */
const decided = {
  schema: objectOf({
    timedOut: { kind: "boolean" },
    approved: { kind: "boolean" },
    by: { kind: "string" },
    comment: { kind: "string" },
  }),
  value: {
    timedOut: { $expr: "review.timedOut" },
    approved: { $expr: "!review.timedOut && review.approved" },
    by: { $expr: 'review.timedOut ? "" : review.by' },
    comment: { $expr: 'review.timedOut ? "" : review.payload?.comment ?? ""' },
  },
};

/** What the early ends' run ends with: how, and the label it prepared. */
const endedAs = (status: unknown) => ({
  status,
  label: { $expr: "label.text" },
});

/** A run, and its replay, that ended so with `step` its one step. */
const ranTo = (status: string, label: string, step: string) => {
  const run = { ended: { status, label }, tampered: [] };
  return {
    runs: [run, run],
    steps: ["$params", step, "workflow:output"],
  };
};

describe("a workflow/1 workflow's generated code on the run host", () => {
  let sealed: Sealed;

  beforeAll(async () => {
    await connectModels(`test-model-key-${crypto.randomUUID()}`, [
      allowedModel,
    ]);
    sealed = await sealedWorkflow();
  });

  afterEach(endLiveResourceRuns);

  it("runs a wait, a connector call, an agent, an if and a try as sealed, refusing nothing", async () => {
    await answeringProvider(() => hello, { models: [allowedModel] });
    const { source, sealed: withTable } = await generated(
      [
        { id: "linger", type: "wait", for: "1 hour" },
        {
          id: "send",
          type: "call",
          connection: "mail",
          action: "mail.send",
          args: {
            to: { $expr: "args.who" },
            subject: { $expr: "params.token" },
          },
        },
        {
          id: "greet",
          type: "generate",
          instructions: "Greet them.",
          input: { who: { $expr: "args.who" } },
          returns: greeting,
        },
        {
          id: "known",
          type: "if",
          condition: { $expr: 'greet.line === "Hello Ada"' },
          // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
          then: [{ id: "pause", type: "wait", until: { $expr: "0" } }],
          else: [
            {
              id: "stop",
              type: "raise",
              error: { code: "test.stop", message: "Failed." },
            },
          ],
        },
        {
          id: "guarded",
          type: "try",
          try: [
            {
              id: "fetch",
              type: "call",
              connection: "mail",
              action: "mail.send",
              args: { to: { $expr: "args.who" }, subject: "x" },
            },
          ],
          catch: {
            retry: { attempts: 3, delay: "1 second", backoff: "constant" },
          },
        },
      ],
      {
        schema: objectOf({
          line: { kind: "string" },
          sent: { kind: "string" },
        }),
        value: {
          line: { $expr: "greet.line" },
          sent: { $expr: "typeof send.messageId" },
        },
      }
    );
    const runId = await waitingRun(sealed);
    const ran = await ranAs(runId, source, {
      engine: retryingEngine(),
      sealed: withTable,
    });
    const { sent } = await sealed.mail.did();
    const checked = await checkedCalls(runId);
    expect({
      ran,
      sent,
      checked: checked.map(({ step, call, binding }) => ({
        step,
        call,
        binding,
      })),
    }).toStrictEqual({
      ran: {
        ended: { line: "Hello Ada", sent: "string" },
        tampered: [],
      },
      sent: [
        { to: "Ada", subject: sealed.secret },
        { to: "Ada", subject: "x" },
      ],
      checked: [
        { step: "send:task", call: "grasp.connector", binding: "mail" },
        { step: "greet:task", call: "grasp.model", binding: "ai" },
        { step: "fetch:task", call: "grasp.connector", binding: "mail" },
      ],
    });
  });

  it("runs a loop's items in order, a catch taking an item's raise, and stops where its `while` doesn't hold", async () => {
    const { source, sealed: withTable } = await generated(
      [
        {
          id: "rows",
          type: "forEach",
          items: { $expr: "args.rows" },
          while: { $expr: 'item !== "stop"' },
          collect: {
            name: { $expr: "item" },
            sent: { $expr: "typeof notify.messageId" },
          },
          do: [
            {
              id: "notify",
              type: "call",
              connection: "mail",
              action: "mail.send",
              args: { to: { $expr: "item" }, subject: "row" },
            },
            {
              id: "guard",
              type: "try",
              try: [
                {
                  id: "check",
                  type: "raise",
                  if: { $expr: 'item === "b"' },
                  error: { code: "test.bad", message: "Failed." },
                },
              ],
              catch: { code: "test.bad" },
            },
          ],
        },
        {
          id: "names",
          type: "value",
          value: { $expr: "rows.map((row) => row.name + ':' + row.sent)" },
        },
      ],
      {
        schema: { kind: "array", item: { kind: "string" } },
        value: { $expr: "names" },
      },
      declared.bindings,
      declared.state,
      rowsOf({ kind: "string" })
    );
    const runId = await waitingRun(sealed);
    const ran = await ranAs(runId, source, {
      engine: retryingEngine(),
      // Its rows as its input, in place of the started run's.
      sealed: (run) =>
        withTable({ ...run, input: { rows: ["a", "b", "stop", "c"] } }),
    });
    const { sent } = await sealed.mail.did();
    const checked = await checkedCalls(runId);
    expect({
      ran,
      sent: sent.filter(({ subject }) => subject === "row"),
      checked: checked.map(({ step }) => step),
    }).toStrictEqual({
      ran: { ended: ["a:string", "b:string"], tampered: [] },
      // Item 2 is "stop": its `while` doesn't hold, and no step of it, nor
      // of item 3, runs. Item 1's raise its catch takes in the code.
      sent: [
        { to: "a", subject: "row" },
        { to: "b", subject: "row" },
      ],
      checked: ["notify:task", "notify:task@1"],
    });
  });

  it("collects nested lists in order, keeping empty lists distinct from skipped loops", async () => {
    const loop = {
      type: "forEach",
      items: { $expr: "[1, 2]" },
      do: [],
      collect: { $expr: "item" },
    };
    const { source, sealed: withTable } = await generated(
      [
        { ...loop, id: "skipped", if: { $expr: "false" } },
        { ...loop, id: "empty", items: items(0) },
        { ...loop, id: "stopped", while: { $expr: "false" } },
        {
          ...loop,
          id: "outer",
          if: { $expr: "true" },
          do: [{ ...loop, id: "inner", items: { $expr: "[item, item + 1]" } }],
          collect: { number: { $expr: "item" }, list: { $expr: "inner" } },
        },
      ],
      {
        schema: { kind: "json" },
        value: {
          skipped: { $expr: "skipped" },
          count: { $expr: "skipped?.map(row => row.id).length ?? 0" },
          total: { $expr: "outer?.reduce((sum, row) => sum + row.number, 0)" },
          empty: { $expr: "empty" },
          stopped: { $expr: "stopped" },
          outer: { $expr: "outer" },
        },
      }
    );
    const runId = await waitingRun(sealed);
    const ran = await ranAs(runId, source, {
      engine: retryingEngine(),
      sealed: withTable,
    });
    expect(ran).toStrictEqual({
      ended: {
        skipped: null,
        count: 0,
        total: 3,
        empty: [],
        stopped: [],
        outer: [
          { number: 1, list: [1, 2] },
          { number: 2, list: [2, 3] },
        ],
      },
      tampered: [],
    });
  });

  it("resumes pagination at the next call and collects the last page before stopping", async () => {
    const { source, sealed: withTable } = await generated(
      [
        {
          id: "pages",
          type: "repeat",
          initial: "first",
          do: [
            {
              id: "page",
              type: "value",
              value: {
                items: { $expr: 'current === "first" ? ["a"] : ["b", "c"]' },
                nextCursor: { $expr: 'current === "first" ? "last" : null' },
              },
            },
            {
              id: "rows",
              type: "forEach",
              items: { $expr: "page.items" },
              do: [
                {
                  id: "notify",
                  type: "call",
                  connection: "mail",
                  action: "mail.send",
                  args: {
                    to: { $expr: "item" },
                    subject: { $expr: '"cursor " + current' },
                  },
                },
              ],
              collect: { $expr: "item + ':' + typeof notify.messageId" },
            },
            {
              id: "copy",
              type: "repeat",
              initial: { $expr: "current" },
              do: [],
              until: { $expr: "true" },
              collect: { $expr: "current" },
              next: { $expr: "current.missing.value" },
            },
          ],
          until: { $expr: "!page.nextCursor" },
          next: { $expr: "page.nextCursor" },
          collect: { cursor: { $expr: "copy" }, sent: { $expr: "rows" } },
        },
      ],
      { schema: { kind: "json" }, value: { $expr: "pages" } }
    );
    const runId = await waitingRun(sealed);
    const journal = new Map<string, Journaled>();
    const second = "notify:task@1";
    const first = await ranAs(runId, source, {
      engine: evictedBefore(journalingEngine(journal, []), second),
      sealed: withTable,
    });
    const resumed: string[] = [];
    const replay = await ranAs(runId, source, {
      engine: journalingEngine(journal, resumed),
      sealed: withTable,
    });
    const { sent } = await sealed.mail.did();
    expect({
      first: first.tampered,
      replay,
      resumed,
      sent: sent.filter(({ subject }) => subject.startsWith("cursor ")),
    }).toStrictEqual({
      first: [],
      replay: {
        ended: [
          { cursor: ["first"], sent: ["a:string"] },
          { cursor: ["last"], sent: ["b:string", "c:string"] },
        ],
        tampered: [],
      },
      resumed: [second, "notify:task@2", "workflow:output"],
      sent: [
        { to: "a", subject: "cursor first" },
        { to: "b", subject: "cursor last" },
        { to: "c", subject: "cursor last" },
      ],
    });
  });

  it("waits between polls without a cursor and skips a guarded loop entirely", async () => {
    const answers = ["pending", "ready"];
    await answeringProvider(
      () => ({
        ...hello,
        text: JSON.stringify({ line: answers.shift() }),
      }),
      { models: [allowedModel] }
    );
    const { source, sealed: withTable } = await generated(
      [
        ...almostAllItems(),
        {
          id: "unused",
          type: "repeat",
          if: { $expr: "false" },
          do: [],
          until: { $expr: "false" },
          collect: 1,
        },
        {
          id: "poll",
          type: "repeat",
          if: { $expr: "true" },
          do: [
            { id: "pause", type: "wait", for: "1 minute" },
            {
              id: "status",
              type: "generate",
              instructions: "Check progress.",
              input: {},
              returns: greeting,
            },
          ],
          until: { $expr: 'status.line === "ready"' },
          collect: {
            value: { $expr: "current" },
            status: { $expr: "status.line" },
          },
        },
      ],
      {
        schema: { kind: "json" },
        value: { skipped: { $expr: "unused" }, poll: { $expr: "poll" } },
      }
    );
    const journal = new Map<string, Journaled>();
    const ran = await ranAs(await waitingRun(sealed), source, {
      engine: journalingEngine(journal, []),
      sealed: withTable,
    });
    expect(ran).toStrictEqual({
      ended: {
        skipped: null,
        poll: [
          { value: null, status: "pending" },
          { value: null, status: "ready" },
        ],
      },
      tampered: [],
    });
    expect(
      [...journal.keys()].filter((key) => key.startsWith("pause:"))
    ).toStrictEqual(["pause:task", "pause:task@1"]);
  });

  it("collects the full allowance on every invocation of a repeat", async () => {
    const { source, sealed: withTable } = await generated(
      [
        {
          id: "batches",
          type: "forEach",
          items: items(2),
          do: [
            {
              id: "pages",
              type: "repeat",
              initial: 1,
              do: [],
              next: { $expr: "current + 1" },
              until: {
                $expr: `current === ${platformLimits.workflowCollectionItems}`,
              },
              collect: { $expr: "current" },
            },
          ],
          collect: { $expr: "pages.length" },
        },
      ],
      { schema: { kind: "json" }, value: { $expr: "batches" } }
    );
    const ran = await ranAs(await waitingRun(sealed), source, {
      engine: retryingEngine(),
      sealed: withTable,
    });
    expect(ran).toStrictEqual({
      ended: [
        platformLimits.workflowCollectionItems,
        platformLimits.workflowCollectionItems,
      ],
      tampered: [],
    });
  });

  it.each([
    {
      limit: "one repeat",
      before: [],
      until: `current === ${platformLimits.workflowCollectionItems}`,
    },
    { limit: "all loops", before: almostAllItems(), until: "current === 2" },
  ])(
    "ends the run beyond the iteration limit for $limit even inside a try",
    async ({ before, until }) => {
      const { source, sealed: withTable } = await generated([
        ...before,
        {
          id: "attempt",
          type: "try",
          try: [
            {
              id: "pages",
              type: "repeat",
              do: [],
              initial: 0,
              until: { $expr: until },
              next: { $expr: "current + 1" },
            },
          ],
          catch: {},
        },
      ]);
      const ran = await ranAs(await waitingRun(sealed), source, {
        engine: retryingEngine(),
        sealed: withTable,
      });
      expect(ran).toMatchObject({ ended: "workflow.loop_limit", tampered: [] });
    }
  );

  // Each branch is 524,287 entries and fits on its own. No expression
  // reads the assembled pair again, so only the assignment can reject it.
  const branch = {
    $expr: `${items(18).$expr}.reduce((tree, n) => [tree, tree], JSON.parse("0"))`,
  };

  it.each([
    {
      limit: "depth",
      cursor: { next: { prev: { $expr: "current" } } },
      until: "false",
    },
    {
      limit: "entries",
      cursor: { next: [{ $expr: "current" }, { $expr: "current" }] },
      until: "false",
    },
    {
      limit: "initial entries",
      cursor: { initial: [branch, branch] },
      until: "true",
    },
    {
      limit: "next entries",
      cursor: { next: [branch, branch] },
      until: "current !== null",
    },
  ])(
    "catches a cursor exceeding the limit on $limit",
    async ({ cursor, until }) => {
      const { source, sealed: withTable } = await generated(
        [
          {
            id: "attempt",
            type: "try",
            try: [
              {
                id: "pages",
                type: "repeat",
                do: [],
                until: { $expr: until },
                ...cursor,
              },
            ],
            catch: {
              do: [
                { id: "caught", type: "end", result: { $expr: "error.code" } },
              ],
            },
          },
        ],
        { schema: { kind: "string" }, value: "finished" }
      );
      const ran = await ranAs(await waitingRun(sealed), source, {
        engine: retryingEngine(),
        sealed: withTable,
      });
      expect(ran).toStrictEqual({ ended: "expression.failed", tampered: [] });
    }
  );

  it("catches a value that exceeds the depth limit only when the outer loop collects it", async () => {
    const { source, sealed: withTable } = await generated(
      [
        {
          id: "guard",
          type: "try",
          try: [
            {
              id: "outer",
              type: "forEach",
              items: items(1),
              collect: { $expr: "inner" },
              do: [
                {
                  id: "inner",
                  type: "forEach",
                  items: items(1),
                  do: [],
                  collect: {
                    $expr:
                      'args.rows.reduce((rest, n) => [rest], JSON.parse("null"))',
                  },
                },
              ],
            },
          ],
          catch: {
            do: [
              { id: "caught", type: "end", result: { $expr: "error.code" } },
            ],
          },
        },
      ],
      { schema: { kind: "string" }, value: "finished" },
      declared.bindings,
      declared.state,
      rowsOf({ kind: "number" })
    );
    const rows = Array.from({ length: valueDepth - 2 }, (_, index) => index);
    const runId = await waitingRun(sealed);
    const ran = await ranAs(runId, source, {
      engine: retryingEngine(),
      sealed: (run) => withTable({ ...run, input: { rows } }),
    });
    expect(ran).toStrictEqual({ ended: "expression.failed", tampered: [] });
  });

  it("ends early with its result from inside nested loops, a try and a catch, running nothing after, and prepares values without a call", async () => {
    const { source, sealed: withTable } = await generated(
      [
        { id: "none", type: "value", value: [] },
        {
          id: "label",
          type: "value",
          value: { text: { $expr: "args.rows.join(' + ')" } },
        },
        {
          id: "skipped",
          type: "value",
          if: { $expr: "args.rows.length > 9" },
          value: { text: { $expr: "label.text" } },
        },
        {
          id: "pages",
          type: "forEach",
          items: { $expr: "[args.rows, args.rows]" },
          do: [
            {
              id: "rows",
              type: "forEach",
              items: { $expr: "item" },
              collect: { $expr: "item" },
              do: [
                {
                  id: "guard",
                  type: "try",
                  try: [
                    {
                      id: "duplicate",
                      type: "end",
                      if: { $expr: 'item === "duplicate"' },
                      result: endedAs("duplicate"),
                    },
                    {
                      id: "check",
                      type: "raise",
                      if: { $expr: 'item === "bad"' },
                      error: { code: "test.bad", message: "Failed." },
                    },
                  ],
                  catch: {
                    code: "test.bad",
                    do: [
                      {
                        id: "declined",
                        type: "end",
                        result: endedAs({ $expr: "error.code" }),
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
        {
          id: "send",
          type: "call",
          connection: "mail",
          action: "mail.send",
          args: {
            to: { $expr: 'skipped?.text ?? "nobody"' },
            subject: {
              $expr: "args.rows.some((row) => none.includes(row)) ? 'a' : 'b'",
            },
          },
        },
      ],
      {
        schema: objectOf({
          status: { kind: "string" },
          label: { kind: "string" },
        }),
        value: endedAs("done"),
      },
      declared.bindings,
      declared.state,
      rowsOf({ kind: "string" })
    );
    // Each run twice: as it ran, then replayed from its own journal.
    const ended = async (rows: string[]) => {
      const journal = new Map<string, Journaled>();
      const steps: string[] = [];
      const runId = await waitingRun(sealed);
      const ran = async () =>
        await ranAs(runId, source, {
          engine: journalingEngine(journal, steps),
          sealed: (run) => ({ ...withTable(run), input: { rows } }),
        });
      return { runs: [await ran(), await ran()], steps };
    };
    const { sent: before } = await sealed.mail.did();
    const results = {
      duplicate: await ended(["a", "duplicate", "bad"]),
      declined: await ended(["bad", "duplicate"]),
      done: await ended(["a"]),
    };
    const { sent } = await sealed.mail.did();
    expect({ results, sent: sent.slice(before.length) }).toStrictEqual({
      results: {
        duplicate: ranTo("duplicate", "a + duplicate + bad", "duplicate:task"),
        declined: ranTo("test.bad", "bad + duplicate", "declined:task"),
        done: ranTo("done", "a", "send:task"),
      },
      sent: [{ to: "nobody", subject: "b" }],
    });
  });

  it("runs a nested loop of any ID, its items reading a field named like a built-in's method", async () => {
    const { source, sealed: withTable } = await generated(
      [
        {
          id: "pages",
          type: "forEach",
          items: { $expr: "args.rows" },
          do: [
            {
              // `own`: the generated code reads such a field by `$own`.
              id: "own",
              type: "forEach",
              items: { $expr: "item.rows" },
              do: [
                {
                  id: "notify",
                  type: "call",
                  connection: "mail",
                  action: "mail.send",
                  args: { to: { $expr: "item.at" }, subject: "nested" },
                },
              ],
            },
          ],
        },
      ],
      undefined,
      declared.bindings,
      declared.state,
      rowsOf(
        objectOf({
          rows: { kind: "array", item: objectOf({ at: { kind: "string" } }) },
        })
      )
    );
    const runId = await waitingRun(sealed);
    const ran = await ranAs(runId, source, {
      engine: retryingEngine(),
      sealed: (run) =>
        withTable({
          ...run,
          input: { rows: [{ rows: [{ at: "nestedA" }, { at: "nestedB" }] }] },
        }),
    });
    const { sent } = await sealed.mail.did();
    expect({
      ran,
      sent: sent.filter(({ subject }) => subject === "nested"),
    }).toStrictEqual({
      ran: { ended: null, tampered: [] },
      sent: [
        { to: "nestedA", subject: "nested" },
        { to: "nestedB", subject: "nested" },
      ],
    });
  });

  it("calls each action of a connection by its own member, two that read alike without their group each by its whole name", async () => {
    const { source, sealed: withTable } = await generated([
      calling("grouped", "mail.readX"),
      calling("bare", "read-x"),
    ]);
    const runId = await waitingRun(sealed);
    const ran = await ranAs(runId, source, {
      engine: retryingEngine(),
      sealed: withTable,
    });
    const checked = await checkedCalls(runId);
    expect({
      ran,
      checked: checked.map(({ step, operation }) => ({ step, operation })),
    }).toStrictEqual({
      ran: { ended: null, tampered: [] },
      checked: [
        { step: "grouped:task", operation: "mail.readX" },
        { step: "bare:task", operation: "read-x" },
      ],
    });
  });

  it("replays a loop stopped after its first item's call: the same items, that call not made again, nothing refused", async () => {
    const { source, sealed: withTable } = await generated(
      [
        ...almostAllItems(),
        {
          id: "rows",
          type: "forEach",
          items: { $expr: "args.rows" },
          do: [
            {
              id: "notify",
              type: "call",
              connection: "mail",
              action: "mail.send",
              args: { to: { $expr: "item" }, subject: "replayed row" },
            },
          ],
          collect: { $expr: "item + ':' + typeof notify.messageId" },
        },
      ],
      {
        schema: { kind: "array", item: { kind: "string" } },
        value: { $expr: "rows" },
      },
      declared.bindings,
      declared.state,
      rowsOf({ kind: "string" })
    );
    const runId = await waitingRun(sealed);
    const rows = (run: HostedSealedRun) =>
      withTable({ ...run, input: { rows: ["a", "b"] } });
    const journal = new Map<string, Journaled>();
    const second = "notify:task@1";
    const first = await ranAs(runId, source, {
      engine: evictedBefore(journalingEngine(journal, []), second),
      sealed: rows,
    });
    const ranAgain: string[] = [];
    const replayed = await ranAs(runId, source, {
      engine: journalingEngine(journal, ranAgain),
      sealed: rows,
    });
    const { sent } = await sealed.mail.did();
    expect({
      first: first.tampered,
      replayed,
      ranAgain,
      sent: sent.filter(({ subject }) => subject === "replayed row"),
    }).toStrictEqual({
      first: [],
      replayed: { ended: ["a:string", "b:string"], tampered: [] },
      // Its items and its first item's call are the journal's.
      ranAgain: [second, "workflow:output"],
      sent: [
        { to: "a", subject: "replayed row" },
        { to: "b", subject: "replayed row" },
      ],
    });
  });

  it("passes over an item whose steps were all skipped by their `if`, and runs the item after it", async () => {
    const { source, sealed: withTable } = await generated(
      [
        {
          id: "rows",
          type: "forEach",
          items: { $expr: "args.rows" },
          do: [
            {
              id: "notify",
              type: "call",
              if: { $expr: 'item !== "skip"' },
              connection: "mail",
              action: "mail.send",
              args: { to: { $expr: "item" }, subject: "passed over" },
            },
            {
              id: "late",
              type: "wait",
              if: { $expr: 'item !== "skip"' },
              for: "1 second",
            },
          ],
        },
      ],
      undefined,
      declared.bindings,
      declared.state,
      rowsOf({ kind: "string" })
    );
    const runId = await waitingRun(sealed);
    const ran = await ranAs(runId, source, {
      engine: retryingEngine(),
      sealed: (run) => withTable({ ...run, input: { rows: ["skip", "a"] } }),
    });
    const { sent } = await sealed.mail.did();
    const checked = await checkedCalls(runId);
    expect({
      ran,
      sent: sent.filter(({ subject }) => subject === "passed over"),
      checked: checked.map(({ step }) => step),
    }).toStrictEqual({
      // Item 0 ran no step; item 1 starts past it, nothing refused.
      ran: { ended: null, tampered: [] },
      sent: [{ to: "a", subject: "passed over" }],
      // The first run of `notify`, in item 1.
      checked: ["notify:task"],
    });
  });

  it("catches a reduction that nests too deeply before sending the call to the host", async () => {
    const { source, sealed: withTable } = await generated(
      [
        {
          id: "guard",
          type: "try",
          try: [
            {
              id: "notify",
              type: "call",
              connection: "mail",
              action: "mail.send",
              args: {
                to: "ops",
                subject: {
                  $expr:
                    'args.rows.reduce((rest, item) => ({ item, rest }), JSON.parse("null"))',
                },
              },
            },
          ],
          catch: {
            do: [
              {
                id: "report",
                type: "call",
                connection: "mail",
                action: "mail.send",
                args: { to: "depth", subject: { $expr: "error.code" } },
              },
            ],
          },
        },
      ],
      undefined,
      declared.bindings,
      declared.state,
      rowsOf({ kind: "number" })
    );
    const runId = await waitingRun(sealed);
    const rows = Array.from({ length: valueDepth + 1 }, (_, i) => i);
    const ran = await ranAs(runId, source, {
      engine: retryingEngine(),
      sealed: (run) => withTable({ ...run, input: { rows } }),
    });
    const { sent } = await sealed.mail.did();
    const checked = await checkedCalls(runId);
    expect({
      ran,
      sent: sent.filter(({ to }) => to === "depth"),
      checked: checked.map(({ step }) => step),
    }).toStrictEqual({
      ran: { ended: null, tampered: [] },
      sent: [{ to: "depth", subject: "expression.failed" }],
      checked: ["report:task"],
    });
  });

  it("takes an `if` that throws in an item in the item's own catch, as its code's failure, refusing nothing", async () => {
    const { source, sealed: withTable } = await generated(
      [
        {
          id: "rows",
          type: "forEach",
          items: { $expr: "args.rows" },
          do: [
            {
              id: "guard",
              type: "try",
              try: [
                {
                  id: "notify",
                  type: "call",
                  // Item 0 is null: reading its `to` throws.
                  if: { $expr: 'item.to !== ""' },
                  connection: "mail",
                  action: "mail.send",
                  args: { to: { $expr: "item.to" }, subject: "throwing" },
                },
              ],
              catch: {
                do: [
                  {
                    id: "report",
                    type: "call",
                    connection: "mail",
                    action: "mail.send",
                    args: {
                      to: "ops",
                      subject: {
                        $expr: 'error.code + " | " + error.message',
                      },
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
      undefined,
      declared.bindings,
      declared.state,
      rowsOf({
        kind: "object",
        fields: { to: { kind: "string" } },
        nullable: true,
      })
    );
    const runId = await waitingRun(sealed);
    const ran = await ranAs(runId, source, {
      engine: retryingEngine(),
      sealed: (run) =>
        withTable({ ...run, input: { rows: [null, { to: "a" }] } }),
    });
    const { sent } = await sealed.mail.did();
    const checked = await checkedCalls(runId);
    expect({
      ran,
      sent: sent.filter(
        ({ to, subject }) => subject === "throwing" || to === "ops"
      ),
      checked: checked.map(({ step }) => step),
    }).toStrictEqual({
      ran: { ended: null, tampered: [] },
      // Item 0's `if` threw in its code, before any step: its catch takes
      // it as an expression's failure, in the platform's words; then item
      // 1's `notify` runs, its first.
      sent: [
        { to: "ops", subject: "expression.failed | The expression failed." },
        { to: "a", subject: "throwing" },
      ],
      checked: ["report:task", "notify:task"],
    });
  });

  it("records a list with a missing field as JSON, its item `null`, and runs its items", async () => {
    const { source, sealed: withTable } = await generated(
      [
        {
          id: "rows",
          type: "forEach",
          // `args.missing` isn't there: the list's item is `null`.
          items: { $expr: "[args.first, args.missing]" },
          do: [
            {
              id: "notify",
              type: "call",
              connection: "mail",
              action: "mail.send",
              args: {
                to: { $expr: 'item ?? "nobody"' },
                subject: "listed",
              },
            },
          ],
        },
      ],
      undefined,
      declared.bindings,
      declared.state,
      objectOf({
        first: { kind: "string" },
        missing: { kind: "string", optional: true },
      })
    );
    const runId = await waitingRun(sealed);
    const ran = await ranAs(runId, source, {
      engine: retryingEngine(),
      sealed: (run) => withTable({ ...run, input: { first: "a" } }),
    });
    const { sent } = await sealed.mail.did();
    expect({
      ran,
      sent: sent
        .filter(({ subject }) => subject === "listed")
        .map(({ to }) => to),
    }).toStrictEqual({
      ran: { ended: null, tampered: [] },
      sent: ["a", "nobody"],
    });
  });

  it("counts even a failing while guard and stops beyond the shared loop limit through a catch", async () => {
    const { source, sealed: withTable } = await generated([
      ...almostAllItems(),
      {
        id: "early",
        type: "forEach",
        items: { $expr: "[0, 1, 2]" },
        while: { $expr: "item > 0" },
        do: [],
      },
      {
        id: "attempt",
        type: "try",
        try: [
          { id: "last", type: "forEach", items: { $expr: "[0, 1]" }, do: [] },
        ],
        catch: {},
      },
    ]);
    const ran = await ranAs(await waitingRun(sealed), source, {
      engine: retryingEngine(),
      sealed: withTable,
    });
    expect(ran).toMatchObject({ ended: "workflow.loop_limit", tampered: [] });
  });

  it("ends a loop that reaches the run's step ceiling, saying to split the work", async () => {
    const { source, sealed: withTable } = await generated(
      [
        {
          id: "rows",
          type: "forEach",
          items: { $expr: "args.rows" },
          do: [
            {
              id: "notify",
              type: "call",
              connection: "mail",
              action: "mail.send",
              args: { to: { $expr: "item" }, subject: "ceiling" },
            },
          ],
        },
      ],
      undefined,
      declared.bindings,
      declared.state,
      rowsOf({ kind: "string" })
    );
    const engine = retryingEngine();
    const ran = await ranAs(await waitingRun(sealed), source, {
      // A ceiling of 3 steps in place of the platform's: three items'
      // mail fit, the fourth item's doesn't.
      engine,
      on: { ...serving, TEST_QUOTA_LIMITS: { workflowSteps: 3 } },
      sealed: (run) =>
        withTable({ ...run, input: { rows: ["a", "b", "c", "d"] } }),
    });
    const { sent } = await sealed.mail.did();
    expect({
      ran,
      sent: sent
        .filter(({ subject }) => subject === "ceiling")
        .map(({ to }) => to),
    }).toStrictEqual({
      ran: {
        ended: "workflow.too_many_steps",
        why: workflowErrors.create("workflow.too_many_steps").message,
        tampered: [],
      },
      sent: ["a", "b", "c"],
    });
  });

  it("raises its sealed error, which its catch takes, and skips a step whose `if` doesn't hold", async () => {
    const { source, sealed: withTable } = await generated(
      [
        {
          id: "skipped",
          type: "call",
          if: { $expr: 'args.who === "Bob"' },
          connection: "mail",
          action: "mail.send",
          args: { to: "bob", subject: "never" },
        },
        {
          id: "unraised",
          type: "raise",
          if: { $expr: 'args.who === "Bob"' },
          error: { code: "test.bob", message: "Failed." },
        },
        {
          id: "guarded",
          type: "try",
          try: [
            {
              id: "stop",
              type: "raise",
              error: { code: "test.stop", message: "Stopped." },
            },
          ],
          catch: {
            code: "test.stop",
            do: [
              {
                id: "notice",
                type: "call",
                connection: "mail",
                action: "mail.send",
                args: {
                  to: { $expr: "args.who" },
                  subject: { $expr: "error.code" },
                },
              },
            ],
          },
        },
      ],
      {
        schema: objectOf({ skipped: { kind: "boolean" } }),
        value: { skipped: { $expr: "skipped === null" } },
      }
    );
    const ran = await ranAs(await waitingRun(sealed), source, {
      engine: retryingEngine(),
      sealed: withTable,
    });
    const { sent } = await sealed.mail.did();
    expect({ ran, notice: sent.at(-1) }).toStrictEqual({
      ran: { ended: { skipped: true }, tampered: [] },
      notice: { to: "Ada", subject: "test.stop" },
    });
  });

  it("fails the run with a raise no catch takes, its error as long as a `KnownError`'s may be", async () => {
    // 250 emoji: the most code units a `KnownError`'s message holds.
    const message = "\u{1F600}".repeat(250);
    const { source, sealed: withTable } = await generated([
      {
        id: "stop",
        type: "raise",
        error: { code: "test.stop", message, details: { note: "x" } },
      },
    ]);
    const ran = await ranAs(await waitingRun(sealed), source, {
      engine: retryingEngine(),
      sealed: withTable,
    });
    expect(ran).toStrictEqual({
      ended: "test.stop",
      why: message,
      tampered: [],
    });
  });

  it("takes a deadline that fails to evaluate inside a retrying try as the expression's failure, not retried", async () => {
    const tries = new Map<string, number>();
    const { source, sealed: withTable } = await generated([
      {
        id: "guarded",
        type: "try",
        try: [
          // Reads past a key no run kept: it throws, in the code.
          { id: "pause", type: "wait", until: { $expr: "state.never.at" } },
        ],
        catch: {
          retry: {
            attempts: 2,
            delay: "1 second",
            backoff: "constant",
            when: { $expr: 'error.code !== ""' },
          },
        },
      },
    ]);
    const ran = await ranAs(await waitingRun(sealed), source, {
      engine: retryingEngine(tries),
      sealed: withTable,
    });
    const keys = [...tries.keys()];
    expect({
      ran,
      decided: keys.filter((key) => key.endsWith(":decide")).length,
      retried: keys.filter((key) => key.endsWith(":run")).length,
      paused: keys.some((key) => key.startsWith("key:pause:")),
    }).toStrictEqual({
      // Its deadline threw in its code, before its step: no step failed,
      // nothing is retried, and its catch takes it in the code.
      ran: { ended: null, tampered: [] },
      decided: 0,
      retried: 0,
      paused: false,
    });
  });
});

// A try's retry around a call that fails each time it is tried: its mail
// server is unavailable. The catch's and the retry's `when` decide on the
// run host, where the try is written.
describe("a workflow/1 workflow's retries on the run host", () => {
  let failing: Sealed;

  beforeAll(async () => {
    await connectModels(`test-model-key-${crypto.randomUUID()}`, [
      allowedModel,
    ]);
    failing = await sealedWorkflow();
    await unavailable(failing);
  });

  afterAll(endLiveResourceRuns);

  const ranWith = async (steps: unknown[]) => {
    const tries = new Map<string, number>();
    const { source, sealed: withTable } = await generated(steps);
    const ran = await ranAs(await waitingRun(failing), source, {
      engine: retryingEngine(tries),
      sealed: withTable,
    });
    return { ran, guarded: guardedRan(tries) };
  };

  it("decides a catch's and a retry's `when` as booleans where the try is written, retrying while the retry's holds", async () => {
    // Rounds 2 and 3 of its 3 attempts, each decided, then caught; the
    // last round's step tried three times by the engine, as every call
    // that may work when tried again.
    const retriedThenCaught = {
      ran: { ended: null, tampered: [] },
      guarded: {
        decided: 2,
        retried: 2,
        failed: 3,
        told: true,
      },
    };
    expect({
      // A number: the choice the host reads takes a boolean.
      booleans: await ranWith([
        guarded([fail], {
          catch: 'error.code !== ""',
          retry: "error.code.length",
        }),
      ]),
      retryReadsThePage: await ranWith([
        ...almostAllItems(),
        ...inPages({ catch: 'error.code !== ""', retry: "item.again" }),
      ]),
      catchReadsThePage: await ranWith(inPages({ catch: "item.again" })),
      // Its retry would hold, but its catch wouldn't take the failure: no
      // round is tried first, and the run fails with it.
      catchDeclines: await ranWith(inPages({ catch: "!item.again" })),
    }).toStrictEqual({
      booleans: retriedThenCaught,
      retryReadsThePage: retriedThenCaught,
      catchReadsThePage: retriedThenCaught,
      catchDeclines: {
        ran: failedWith("connect.server_unavailable"),
        // The engine's three tries of the step, never a round.
        guarded: { decided: 1, retried: 0, failed: 3, told: false },
      },
    });
  });

  it("takes a retry `when` that throws as not retrying, the failure recorded and caught", async () => {
    const tries = new Map<string, number>();
    const { source, sealed: withTable } = await generated([
      {
        id: "guarded",
        type: "try",
        try: [fail],
        catch: {
          retry: {
            attempts: 3,
            delay: "1 second",
            backoff: "constant",
            // Reads past details the host never gives: it throws.
            when: { $expr: "error.details.deeper === 1" },
          },
          do: [tell],
        },
      },
    ]);
    const ran = await ranAs(await waitingRun(failing), source, {
      engine: retryingEngine(tries),
      sealed: withTable,
    });
    expect({ ran, guarded: guardedRan(tries) }).toStrictEqual({
      ran: { ended: null, tampered: [] },
      // Its decision failed: no round runs, and the failure is the
      // step's own, which the catch takes.
      guarded: {
        decided: 1,
        retried: 0,
        failed: 3,
        told: true,
      },
    });
  });
});

// A decision's generated code on the run host (#1923): the deciders its
// enter step records, `from` exactly the first of them, the run's own
// person never answering, a timeout answering `{ timedOut: true }`, and
// a decision in each item of a loop under that item's keys.
describe("a workflow/1 decision's generated code on the run host", () => {
  let reviewed: Reviewed;

  beforeAll(async () => {
    reviewed = await decisionWorkflow();
  });

  afterAll(endLiveResourceRuns);

  it("asks whom its enter step recorded, never takes the answer of the run's own person, and answers a decider's", async () => {
    const { by, reviewer } = reviewed;
    const { source, sealed: withTable } = await generated(
      [review()],
      decided,
      approval,
      declared.state,
      reviewing
    );
    const runId = await reviewRun(reviewed, `person:${reviewer.userId}`);
    let starter: unknown;
    const ran = await ranAs(runId, source, {
      sealed: withTable,
      engine: decidingEngine(runId, async (decision) => {
        // The run's person holds the role it asks: still never.
        starter = await codeOf(async () => {
          await answerAs(by, decision, { approved: true });
        });
        await answerAs(reviewer, decision, {
          approved: true,
          payload: { comment: "Fine" },
        });
      }),
    });
    const decisions = await decisionsOf(runId);
    expect({
      ran,
      starter,
      decisions: decisions.map(({ step, description, status }) => ({
        step,
        description,
        status,
      })),
    }).toStrictEqual({
      ran: {
        ended: {
          timedOut: false,
          approved: true,
          by: reviewer.userId,
          comment: "Fine",
        },
        tampered: [],
      },
      starter: "decision.forbidden",
      // The recorded prompt, whatever the code described it as.
      decisions: [
        {
          step: "review:task",
          description: "Approve the invoice",
          status: "approved",
        },
      ],
    });
  });

  it("answers `{ timedOut: true }` once its timeout passes, and fails a bare user ID where its enter step records it", async () => {
    const { reviewer } = reviewed;
    const { source, sealed: withTable } = await generated(
      [review()],
      decided,
      approval,
      declared.state,
      reviewing
    );
    const lapsed = await reviewRun(reviewed, `person:${reviewer.userId}`);
    const timedOut = await ranAs(lapsed, source, {
      sealed: withTable,
      engine: decidingEngine(lapsed, deadlinePasses),
    });
    const bare = await reviewRun(reviewed, reviewer.userId);
    const bareId = await ranAs(bare, source, {
      sealed: withTable,
      engine: retryingEngine(),
    });
    expect({
      timedOut,
      bareId: { tampered: bareId.tampered, failed: "why" in bareId },
      opened: await decisionsOf(bare),
    }).toStrictEqual({
      timedOut: {
        ended: { timedOut: true, approved: false, by: "", comment: "" },
        tampered: [],
      },
      // Its code's own failure, not the host's refusal: nothing opened.
      bareId: { tampered: [], failed: true },
      opened: [],
    });
  });

  it("asks a prompt as long as its checker takes one, and with no timeout waits until the run's own deadline", async () => {
    const { reviewer } = reviewed;
    // 300 characters, each two UTF-16 units: within the 500 a prompt
    // takes, as the checker counts them and the host does.
    const prompt = "😀".repeat(300);
    const { source, sealed: withTable } = await generated(
      [
        {
          id: "review",
          type: "decide",
          decision: "approval",
          recipients: [{ $expr: "args.reviewer" }],
          prompt,
          input: { invoice: { $expr: "args.invoice" } },
        },
      ],
      decided,
      approval,
      declared.state,
      reviewing
    );
    const runId = await reviewRun(reviewed, `person:${reviewer.userId}`);
    const day = 86_400_000;
    // A run started a day before its age runs out: a day left to wait.
    const late = (run: HostedSealedRun) =>
      withTable({
        ...run,
        createdAt: Date.now() - platformLimits.workflowAgeMs + day,
      });
    const ran = await ranAs(runId, source, {
      sealed: late,
      engine: decidingEngine(runId, deadlinePasses),
    });
    const [opened] = await decisionsOf(runId);
    const expiry = await env.DB.prepare(
      "SELECT expires_at AS expiresAt FROM workflow_decisions WHERE resource_run_id = ?"
    )
      .bind(runId)
      .first<{ expiresAt: number }>();
    expect({
      ran,
      asked: opened?.description,
      withinADay: (expiry?.expiresAt ?? Infinity) <= Date.now() + day,
    }).toStrictEqual({
      ran: {
        ended: { timedOut: true, approved: false, by: "", comment: "" },
        tampered: [],
      },
      asked: prompt,
      withinADay: true,
    });
  });

  it("replays a decision as it ran: asked once, its answer the journal's", async () => {
    const { reviewer } = reviewed;
    const { source, sealed: withTable } = await generated(
      [review()],
      decided,
      approval,
      declared.state,
      reviewing
    );
    const runId = await reviewRun(reviewed, `person:${reviewer.userId}`);
    const journal = new Map<string, Journaled>();
    const first = await ranAs(runId, source, {
      sealed: withTable,
      engine: decidingEngine(
        runId,
        async (decision) => {
          await answerAs(reviewer, decision, { approved: true });
        },
        journalingEngine(journal, [])
      ),
    });
    const ranAgain: string[] = [];
    const replayed = await ranAs(runId, source, {
      sealed: withTable,
      // Nobody answers again: what it answered is the journal's.
      engine: decidingEngine(
        runId,
        deadlinePasses,
        journalingEngine(journal, ranAgain)
      ),
    });
    const answered = {
      timedOut: false,
      approved: true,
      by: reviewer.userId,
      comment: "",
    };
    const decisions = await decisionsOf(runId);
    expect({
      first,
      replayed,
      ranAgain,
      decisions: decisions.map(({ step, status }) => ({ step, status })),
    }).toStrictEqual({
      first: { ended: answered, tampered: [] },
      replayed: { ended: answered, tampered: [] },
      ranAgain: [],
      decisions: [{ step: "review:task", status: "approved" }],
    });
  });

  it("asks a decision in each item of a loop, under that item's keys", async () => {
    const { reviewer } = reviewed;
    const { source, sealed: withTable } = await generated(
      [
        {
          id: "batch",
          type: "forEach",
          items: { $expr: '["INV-1", "INV-2"]' },
          do: [
            review({
              id: "sign",
              prompt: "Approve this one",
              input: { invoice: { $expr: "item" } },
            }),
          ],
        },
      ],
      undefined,
      approval,
      declared.state,
      reviewing
    );
    const runId = await reviewRun(reviewed, `person:${reviewer.userId}`);
    const ran = await ranAs(runId, source, {
      sealed: withTable,
      engine: decidingEngine(runId, async () => {
        // Each item's own decision, the latest opened.
        const opened = await decisionsOf(runId);
        await answerAs(reviewer, opened.at(-1)?.id ?? "", { approved: true });
      }),
    });
    const decisions = await decisionsOf(runId);
    expect({
      ran,
      decisions: decisions.map(({ step, input, status }) => ({
        step,
        input,
        status,
      })),
    }).toStrictEqual({
      ran: { ended: null, tampered: [] },
      decisions: [
        {
          step: "sign:task",
          input: JSON.stringify({ invoice: "INV-1" }),
          status: "approved",
        },
        {
          step: "sign:task@1",
          input: JSON.stringify({ invoice: "INV-2" }),
          status: "approved",
        },
      ],
    });
  });
});
