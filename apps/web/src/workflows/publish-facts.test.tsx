// @vitest-environment happy-dom
import { teammateIdSchema } from "@grasp-os/shared/teammates";
import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import type { WorkflowDraft } from "@grasp-os/shared/workflow-resources";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import { loadExpressionParser } from "./expression-reads.ts";
import {
  PublishAnswers,
  PublishFacts,
  PublishNotes,
  PublishUses,
  useUnfilled,
  waitsForApproval,
} from "./publish-facts.tsx";
import type { PublishedWorkflow } from "./publish-facts.tsx";

// What Publish says of a workflow before it goes live: what starts it and
// what it uses, each opening its settings; what an admin still approves;
// and the fields its steps need, by the names on the canvas rather than
// where the draft's check places them.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const task = (change: Partial<DiagramTask>): DiagramTask => ({
  id: "step",
  pointer: "/steps/0",
  kind: "call",
  label: null,
  detail: null,
  guarded: false,
  app: null,
  scopes: [],
  ...change,
});

const draft: WorkflowDraft = {
  revision: 2,
  source: JSON.stringify({
    bindings: { connectors: { mail: {} }, apps: { orders: {} } },
  }),
  problems: [
    {
      code: "call.missing_input",
      message: "`sendReply` needs `to`.",
      pointer: "/steps/1/then/0/args/reply~1to/address",
      remedy: "Give it a value, or one from an earlier step.",
    },
    {
      code: "call.invalid_address",
      message: "`note` writes to something that is no email address.",
      pointer: "/steps/1/then/1/args/to",
      remedy: "",
    },
    {
      code: "end.missing_result",
      message: "`finish` needs `totalPaid`.",
      pointer: "/steps/1/then/2/result/totalPaid",
      remedy: "Give it a value, or one from an earlier step.",
    },
    {
      code: "end.missing_result",
      message: "`finish` needs `result`.",
      pointer: "/steps/1/then/2/result",
      remedy: "Give it a value, or one from an earlier step.",
    },
    {
      code: "workflow.teammate_unavailable",
      message: "`reply` asks a Soul that is paused or no longer there.",
      pointer: "/steps/1/then/3/teammate",
      remedy: "",
    },
    {
      code: "definition.other",
      message: "Something else.",
      pointer: "/steps/0",
      remedy: "",
    },
  ],
  diagram: {
    tasks: [
      task({ id: "read", kind: "generate", label: "Read it" }),
      task({
        id: "urgent",
        kind: "if",
        pointer: "/steps/1",
        scopes: [
          {
            kind: "then",
            name: null,
            guarded: true,
            tasks: [
              task({ id: "sendReply", pointer: "/steps/1/then/0" }),
              task({
                id: "note",
                pointer: "/steps/1/then/1",
                app: { kind: "app", title: "Orders" },
              }),
              task({ id: "finish", kind: "end", pointer: "/steps/1/then/2" }),
              task({ id: "reply", pointer: "/steps/1/then/3" }),
            ],
          },
        ],
      }),
    ],
  },
};

/** A draft of `steps`, each but the choice a person asked or the payment, that gives back `result`. */
const asking = (
  steps: { id: string }[],
  result: unknown = null
): WorkflowDraft => ({
  revision: 2,
  source: JSON.stringify({ steps, result }),
  problems: [],
  diagram: {
    tasks: steps
      .filter(({ id }) => id !== "ifYes")
      .map(({ id }) =>
        task({ id, label: id, kind: id === "pay" ? "call" : "decide" })
      ),
  },
});

/** The whole notice where only `step`'s answer is unused. */
const unusedAnswer = (step: string): string =>
  `An answer won’t change what happensThis workflow doesn’t use the answer from ${step}.Open this step`;

const Page = ({
  live,
  given,
  onOpen,
}: {
  live: number | null;
  given: WorkflowDraft;
  /** Hears the section or the step opened. */
  onOpen: (opened: string) => void;
}) => {
  const fields = useUnfilled(given);
  const workflow: PublishedWorkflow = {
    id: "workflow-1",
    draft: given,
    triggers: { state: "ready", data: [] },
    startsWith: { inbox: "in@acme.test", args: null },
    catalog: new Map(),
    renderPart: () => null,
    onOpen,
    onPartLeft: () => {
      // No part is left here.
    },
    onFill: () => {
      // Goes to the canvas.
    },
    onStep: onOpen,
  };
  return (
    <>
      <PublishFacts workflow={workflow} />
      <PublishAnswers workflow={workflow} />
      <PublishNotes live={live} workflow={workflow} />
      <output>{JSON.stringify([...fields])}</output>
    </>
  );
};

const shown = (live: number | null, given = draft) => {
  const opened: string[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <Page
          given={given}
          live={live}
          onOpen={(section) => {
            opened.push(section);
          }}
        />
      </I18nProvider>
    );
  });
  return opened;
};

/** The words of its note, under any warning. */
const notes = (): string | undefined =>
  [...document.querySelectorAll('[data-slot="alert-description"]')].at(-1)
    ?.textContent;

const leave = (): void => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
};

/** What its What it may use says of the version `given`, over the live version `live`. */
const usedBy = (given: WorkflowDraft, live: number | null = 3): string => {
  const host = document.createElement("div");
  const used = createRoot(host);
  act(() => {
    used.render(
      <I18nProvider i18n={i18n}>
        <PublishUses
          live={live}
          workflow={{
            id: "workflow-1",
            draft: given,
            triggers: undefined,
            startsWith: { inbox: null, args: null },
            catalog: new Map(),
            renderPart: (part) => <p>{`Live ${part}`}</p>,
            onOpen: () => {},
            onPartLeft: () => {},
            onFill: () => {},
            onStep: () => {},
          }}
        />
      </I18nProvider>
    );
  });
  const said = host.textContent;
  act(() => {
    used.unmount();
  });
  return said;
};

describe("what Publish says of a workflow", () => {
  beforeAll(async () => {
    await loadExpressionParser();
  });
  afterEach(leave);

  it("says what starts it and what it uses, each opening its settings", () => {
    const opened = shown(null);
    const text = document.body.textContent;
    act(() => {
      for (const button of document.querySelectorAll("button")) {
        button.click();
      }
    });

    expect(text).toContain("When it runsBy hand");
    expect(text).toContain("What it may useAI, connected apps, and Orders");
    expect(opened).toStrictEqual(["triggers", "files"]);
  });

  it("says in What it may use what the version about to be published works with over what the live one may use, and before a first version only what shows once there is one", () => {
    const inside = { ...draft, diagram: { tasks: [] } };

    expect([
      usedBy(draft),
      usedBy(inside),
      usedBy(draft, null),
      usedBy(inside, null),
    ]).toStrictEqual([
      "Used by this versionAI, connected apps, and OrdersLive files",
      "Live files",
      "Used by this versionAI, connected apps, and OrdersPermissions, apps, and run files show once published.",
      "Permissions, apps, and run files show once published.",
    ]);
  });

  it("names the files, the Brain and the events it uses as what an admin approves of them", () => {
    const bindings = { decisions: {}, files: {}, brain: {}, events: {} };
    shown(null, {
      ...draft,
      source: JSON.stringify({
        bindings: Object.fromEntries(
          Object.keys(bindings).map((kind) => [kind, { one: {} }])
        ),
      }),
      diagram: {
        tasks: [
          task({ id: "ask", kind: "decide" }),
          task({ id: "hear", kind: "waitForEvent" }),
          task({ id: "write", builtin: "files" }),
          task({ id: "recall", builtin: "brain" }),
          // Any colleague may give a Soul work: no admin approves it.
          task({
            id: "write",
            builtin: "teammate",
            app: {
              kind: "teammate",
              teammateId: teammateIdSchema.parse(
                "tm_00000000-0000-4000-8000-000000000001"
              ),
              name: "Ada",
              hue: "leaf",
              shape: "oval",
              variant: null,
            },
          }),
          task({ id: "unnamed", builtin: "teammate" }),
        ],
      },
    });
    const uses =
      "people’s decisions, events it waits for, files, and the Brain";

    expect(document.body.textContent).toContain(
      "What it may usePeople’s decisions, events it waits for, files, the Brain, Ada, and a Soul"
    );
    expect(notes()).toBe(
      `Using ${uses} requires admin approval after you publish.`
    );
  });

  it("says what needs approval before it can run, and of a later version only what is known to", () => {
    const access = "Only people with access to its connections can start it.";
    const app =
      "What it does in Orders needs admin approval once; Grasp in the chat can ask for that. It works for people who can open Orders.";
    const using = (bindings: Record<string, unknown>): WorkflowDraft => ({
      ...draft,
      source: JSON.stringify({ bindings }),
    });
    const inside = using({
      model: { contract: "ai/default" },
      decisions: { review: {} },
      connectors: {},
    });
    const cases: [number | null, WorkflowDraft][] = [
      [null, draft],
      [3, draft],
      [null, inside],
      [3, inside],
      [null, using({ files: { made: {} } })],
      [null, using({ apps: { orders: {} } })],
      [null, using({})],
    ];
    const said = cases.map(([live, given]) => {
      shown(live, given);
      const text = notes();
      leave();
      return [waitsForApproval(live, given), text];
    });

    expect(said).toStrictEqual([
      [
        true,
        `Using connections requires admin approval after you publish.${access}${app}`,
      ],
      [
        true,
        `Once you publish, new runs can’t start until its connections have admin approval for this version.${access}${app}`,
      ],
      [
        true,
        "Using AI and people’s decisions requires admin approval after you publish.",
      ],
      [false, "Anything new it uses needs admin approval before it can run."],
      [true, "Using files requires admin approval after you publish."],
      [false, app],
      [false, undefined],
    ]);
  });

  it("warns of each person asked whose answer nothing reads, and opens the first of them, but of none a step or the result reads", () => {
    const review = { id: "review", type: "decide" };
    const second = { id: "second", type: "decide" };
    const pay = { id: "pay", type: "call" };
    const onYes = {
      id: "ifYes",
      type: "if",
      condition: { $expr: "review.approved" },
      // oxlint-disable-next-line unicorn/no-thenable -- the format's own name
      then: [pay],
    };
    const said = [
      asking([review, pay]),
      asking([review, second]),
      asking([review, second, onYes]),
      asking([review, onYes]),
    ].map((given) => {
      const opened = shown(null, given);
      const alert = document.querySelector('[data-slot="alert"]');
      const text = alert?.textContent;
      act(() => {
        alert?.querySelector("button")?.click();
      });
      leave();
      return [text, ...opened];
    });

    expect(said).toStrictEqual([
      [unusedAnswer("review"), "review"],
      [
        "2 answers won’t change what happensThis workflow doesn’t use the answers from review and second.Open the first step",
        "review",
      ],
      [unusedAnswer("second"), "second"],
      [undefined],
    ]);
  });

  it("warns of the actions an answer that is used doesn't hold back, and opens the approval, but not where it only asks for details", () => {
    const review = { id: "review", type: "decide" };
    const pay = { id: "pay", type: "call" };
    const yes = { $expr: "review.timedOut === false && review.approved" };
    const onYes = {
      id: "ifYes",
      type: "if",
      condition: yes,
      // oxlint-disable-next-line unicorn/no-thenable -- the format's own name
      then: [pay],
    };
    const second = { id: "second", type: "decide" };
    const both = { first: yes, second: { $expr: "second.approved" } };
    const said = [
      asking([review, pay], { ok: yes }),
      asking([review, second, pay], both),
      asking([review, onYes], { ok: yes }),
      asking([review], { ok: yes }),
      asking([review, pay], { details: { $expr: "review.payload" } }),
    ].map((given) => {
      const opened = shown(null, given);
      const alerts = [...document.querySelectorAll('[data-slot="alert"]')];
      const texts = alerts.map(({ textContent }) => textContent);
      act(() => {
        alerts[0]?.querySelector("button")?.click();
      });
      leave();
      return [...texts, ...opened];
    });

    expect(said).toStrictEqual([
      [
        "An action may run without a yesWithout a yes to “review”, the following may still run: pay.Open the approval",
        "review",
      ],
      [
        "An action may run without a yesWithout a yes to “review”, the following may still run: pay.Without a yes to “second”, the following may still run: pay.Open the first approval",
        "review",
      ],
      [],
      [],
      [],
    ]);
  });

  it("names each field still to fill in by its step and its own name, a step whose Soul takes no work, and nothing else the check found", () => {
    shown(null);

    expect(
      JSON.parse(document.querySelector("output")?.textContent ?? "")
    ).toStrictEqual([
      [
        "/steps/1/then/0/args/reply~1to/address",
        "Fill in “Reply/to › Address” in “Send reply”",
      ],
      ["/steps/1/then/1/args/to", "Give “To” in “Note” a whole email address"],
      ["/steps/1/then/2/result/totalPaid", "Fill in “Total paid” in “Finish”"],
      ["/steps/1/then/2/result", "Choose what “Finish” gives back"],
      ["/steps/1/then/3/teammate", "Choose another Soul in “Reply”"],
    ]);
  });
});
