import { setTimeout } from "node:timers/promises";

// @vitest-environment happy-dom
import { isRecord } from "@grasp-os/shared/json";
import { sampleRunFileId } from "@grasp-os/shared/run-files";
import type {
  DiagramTask,
  WorkflowCandidateTrace,
} from "@grasp-os/shared/workflow-diagrams";
import type {
  WorkflowCandidateRun,
  WorkflowDraft,
  WorkflowItemTest,
} from "@grasp-os/shared/workflow-resources";
import type { WorkflowTrigger } from "@grasp-os/shared/workflow-triggers";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import type { Unsaved } from "../drafts/unsaved-note.tsx";
import { catalogOf } from "./canvas/step-app.tsx";
import { WorkflowCanvas } from "./canvas/workflow-canvas.tsx";
import { loadExpressionParser } from "./expression-reads.ts";
import { TestControl, useTestLink } from "./run-control.tsx";
import { TestDraft } from "./test-draft.tsx";
import { ActionsProvider } from "./workflow-actions.ts";
import type { ActionSource } from "./workflow-actions.ts";

// A draft tested from its canvas, against core's workflowResources as the
// page reaches them over RPC, faked: it runs at a press, at the draft's own
// revision, on examples nobody had to type and with an answer for each
// step; what is typed is what is sent, and stays as the draft is edited; a
// result says what came back or where it stopped, and that it is of an
// earlier draft; a test on recent runs sends no input of its own.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every reply already on its way arrive. */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await setTimeout(0);
  }
};

const task = (id: string, kind: string, index: number): DiagramTask => ({
  id,
  pointer: `/steps/${String(index)}`,
  kind,
  label: null,
  detail: null,
  guarded: false,
  app: null,
  scopes: [],
});
const tasks = [
  task("triage", "generate", 0),
  task("approval", "decide", 1),
  { ...task("declined", "raise", 2), detail: "reply.declined" },
  { ...task("late", "raise", 3), detail: "run.stopped" },
  { ...task("full", "raise", 4), detail: "run.stopped" },
  { ...task("closed", "raise", 5), detail: "run.stopped" },
];

const raise = (id: string, code: string, message: string) => ({
  type: "raise",
  id,
  error: { code, message },
});

/** The draft at `revision`, its AI step answering in `fields`. */
const draftOf = (revision: number, fields: string[]): WorkflowDraft => ({
  revision,
  source: JSON.stringify({
    args: { kind: "object", fields: { message: { kind: "string" } } },
    steps: [
      {
        type: "generate",
        id: "triage",
        returns: {
          kind: "object",
          fields: Object.fromEntries(
            fields.map((name) => [name, { kind: "string" }])
          ),
        },
      },
      { type: "decide", id: "approval", decision: "review" },
      raise("declined", "reply.declined", "The reply was declined."),
      raise("late", "run.stopped", "It came too late."),
      raise("full", "run.stopped", "Nothing more fits."),
      raise("closed", "run.stopped", "Nothing more fits."),
    ],
  }),
  problems: [],
  diagram: { tasks },
});

/** A draft whose runs start with a person. */
const personDraft: WorkflowDraft = {
  revision: 4,
  source: JSON.stringify({
    args: { kind: "object", fields: { owner: { kind: "person" } } },
    steps: [],
  }),
  problems: [],
  diagram: { tasks: [] },
};

/** A draft at `revision` whose runs start with `fields`. */
const startDraft = (
  revision: number,
  fields: Record<string, { kind: string } & Record<string, unknown>>
): WorkflowDraft => ({
  ...personDraft,
  revision,
  source: JSON.stringify({ args: { kind: "object", fields }, steps: [] }),
});

const candidate = (
  id: string,
  change: Partial<WorkflowCandidateRun>
): WorkflowCandidateRun => ({
  id,
  workflowId: "workflow-1",
  draftRevision: 4,
  buildHash: "build",
  principal: "ada",
  status: "completed",
  createdAt: "2026-10-28T09:00:00.000Z",
  endedAt: "2026-10-28T09:00:03.000Z",
  ...change,
});

/** An email trigger called `name`, waiting for approval, that fills in `fields`. */
const emailTrigger = (
  name: string,
  fields: Record<string, string>
): WorkflowTrigger => ({
  id: name,
  kind: "email",
  config: { name, input: { fields, defaults: {} } },
  owner: "ada",
  workflowId: "workflow-1",
  principal: "ada",
  enabled: true,
  createdAt: "2026-10-28T09:00:00.000Z",
  nextAt: null,
  address: "t-1",
  source: null,
  stopped: false,
  start: "requested",
  events: null,
  eventAction: null,
  eventDescription: null,
  eventChanged: false,
});

/**
 * Test opened on draft 4, core ending each test run as `end` says and
 * its AI step failed by code `failed`, if any: what
 * core was asked to start, and `edit`, which gives the page another draft.
 */
const opened = async (
  end: Partial<WorkflowCandidateRun>,
  {
    failed,
    truncated = false,
    wentOn = false,
    first = draftOf(4, ["reply"]),
    testRun,
    actions,
    failing = () => false,
    runner = "ada",
    triggers = [],
    unsaved,
    refused,
    canvasWidth = 1280,
  }: {
    /** How wide the canvas is: from `720`, its window docks beside the frame. */
    canvasWidth?: number;
    failed?: string;
    truncated?: boolean;
    /** Whether another step ran after its AI step. */
    wentOn?: boolean;
    /** The draft the page opens on. */
    first?: WorkflowDraft;
    /** Whether the nth read of whom a sample may name fails, from 1. */
    failing?: (read: number) => boolean;
    /** A real run the page asks to test on. */
    testRun?: string;
    /** What the draft's steps may call. */
    actions?: ActionSource;
    /** Whom the workflow's one real run acted for. */
    runner?: string;
    /** What starts the workflow on its own. */
    triggers?: WorkflowTrigger[];
    /** What was typed that isn't in the draft yet. */
    unsaved?: Unsaved;
    /** Why core refuses to start a test, with the reference it gives. */
    refused?: { message: string; requestId: string };
  } = {}
) => {
  // The page laid out, as happy-dom doesn't.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ width: canvasWidth, height: 800 })
  );
  const started: { on: "example" | "runs"; input: unknown }[] = [];
  const traces: (WorkflowCandidateTrace | undefined)[] = [];
  const asked: string[] = [];
  const workflowResources = {
    members: {
      candidates: async (workflow: string) => {
        await Promise.resolve();
        asked.push(workflow);
        if (failing(asked.length)) {
          throw new Error("Not read");
        }
        return {
          people: [{ id: "bo", name: "Bo Jansen" }],
          teams: [{ id: "finance", name: "Finance" }],
        };
      },
    },
    runs: async () => await Promise.resolve([{ principal: runner }]),
    triggers: { list: async () => await Promise.resolve(triggers) },
    startCandidateRun: async (_workflow: string, input: unknown) => {
      if (refused !== undefined) {
        throw Object.assign(new Error(refused.message), {
          details: { requestId: refused.requestId },
        });
      }
      started.push({ on: "example", input });
      return await Promise.resolve({ runId: `test-${String(started.length)}` });
    },
    startItemTest: async (
      _workflow: string,
      input: unknown
    ): Promise<WorkflowItemTest> => {
      started.push({ on: "runs", input });
      return await Promise.resolve({
        id: "items-1",
        workflowId: "workflow-1",
        draftRevision: 4,
        principal: "ada",
        createdAt: "2026-10-28T09:00:00.000Z",
        items: [
          {
            sourceRunId: "real-1",
            sourceVersion: 1,
            sourceStatus: "completed",
            sourceCreatedAt: "2026-10-27T09:00:00.000Z",
            run: candidate(`item-${String(started.length)}`, end),
            refusal: null,
          },
        ],
      });
    },
    // Followed, and told nothing: nothing changes while a test here goes on.
    watchCandidateRun: async () =>
      await Promise.resolve({
        [Symbol.dispose]: () => {
          // Nothing held.
        },
      }),
    candidateRun: async (_workflow: string, id: string) =>
      await Promise.resolve(candidate(id, end)),
    candidateRunTrace: async (
      _workflow: string,
      runId: string
    ): Promise<WorkflowCandidateTrace> =>
      await Promise.resolve({
        runId,
        draftRevision: 4,
        status: end.status ?? "completed",
        truncated,
        steps: [
          {
            ordinal: 0,
            task: "triage",
            item: null,
            state: failed === undefined ? "reached" : "failed",
            attempts: 1,
            startedAt: "2026-10-28T09:00:00.000Z",
            endedAt: "2026-10-28T09:00:01.000Z",
            errorCode: failed ?? null,
          },
          ...(wentOn
            ? [
                {
                  ordinal: 1,
                  task: "approval",
                  item: null,
                  state: "reached" as const,
                  attempts: 1,
                  startedAt: "2026-10-28T09:00:02.000Z",
                  endedAt: "2026-10-28T09:00:02.500Z",
                  errorCode: null,
                },
              ]
            : []),
        ],
      }),
  };
  const core = {
    withSession: async <T,>(
      action: (session: {
        workflowResources: typeof workflowResources;
      }) => Promise<T>
    ): Promise<T> => await action({ workflowResources }),
  };
  let give: ((draft: WorkflowDraft) => void) | undefined;
  const onTrace = (trace?: WorkflowCandidateTrace): void => {
    traces.push(trace);
  };
  // On the canvas, whose open step's place its window docks in.
  const Page = () => {
    const link = useTestLink();
    const [draft, setDraft] = useState(first);
    const [chosen, setChosen] = useState<string | null>(null);
    useEffect(() => {
      give = setDraft;
    }, []);
    const steps = draft.diagram?.tasks ?? tasks;
    return (
      <ActionsProvider value={actions}>
        <TestControl
          blocked={undefined}
          link={link}
          live={null}
          name="Invoices"
          paused={false}
          onTest={() => {
            link.toggle.current?.();
          }}
          shown
          workflow="workflow-1"
        />
        <WorkflowCanvas
          catalog={catalogOf([])}
          chosen={chosen}
          diagram={{ tasks: steps }}
          label="Diagram"
          onStep={(_task, id) => {
            setChosen(id);
          }}
          panel={
            chosen === null
              ? undefined
              : {
                  content: <aside aria-label="Its fields" />,
                  onClose: () => {
                    setChosen(null);
                  },
                }
          }
          toolWindow={
            <TestDraft
              draft={draft}
              link={link}
              locked={false}
              onOpen={() => {
                setChosen(null);
              }}
              onTrace={onTrace}
              tasks={steps}
              testRun={testRun}
              unsaved={unsaved}
              workflow="workflow-1"
            />
          }
        />
      </ActionsProvider>
    );
  };
  const rootRoute = createRootRoute();
  // The signed-in pages, whose context says who reads them.
  const shell = createRoute({
    getParentRoute: () => rootRoute,
    id: "_shell",
    beforeLoad: () => ({ identity: { userId: "ada", role: "member" } }),
  });
  const page = createRoute({
    getParentRoute: () => shell,
    path: "/",
    component: Page,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([shell.addChildren([page])]),
    history: createMemoryHistory(),
    context: { core },
  });
  await act(async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
    await settled();
  });
  return {
    started,
    traces,
    asked,
    edit: async (draft: WorkflowDraft) => {
      await act(async () => {
        give?.(draft);
        await settled();
      });
    },
  };
};

/** What stands in the open step's place by the canvas, and whether focus is in Test's window. */
const docked = () => ({
  panel: document.querySelector('[aria-label="Its fields"]') !== null,
  test: document.querySelector('[data-slot="test-window"]') !== null,
  focus: document.activeElement?.closest('[data-slot="test-window"]') !== null,
});

/** Opens step `name` from its card, as a press on it does. */
const openStep = async (name: string) => {
  await act(async () => {
    [
      ...document.querySelectorAll<HTMLButtonElement>(
        "[data-slot='workflow-canvas-step']"
      ),
    ]
      .find((card) => card.textContent.startsWith(name))
      ?.click();
    await settled();
  });
};

/** Presses the first button whose words hold `text`: the test window's first, then the canvas's, whose steps' cards are buttons too. */
const press = async (text: string): Promise<void> => {
  const found = [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[data-slot="test-window"] button, [role="dialog"] button'
    ),
    ...document.querySelectorAll("button"),
  ].find((each) =>
    (each.getAttribute("aria-label") ?? each.textContent).includes(text)
  );
  if (found === undefined) {
    throw new Error(`No button ${text} in: ${document.body.textContent}`);
  }
  await act(async () => {
    found.click();
    await settled();
  });
};

/** Closes the docked test window by its Close: the canvas beside it shows the steps, so it has no way of its own to them. */
const closeDocked = async (): Promise<void> => {
  await act(async () => {
    document
      .querySelector<HTMLElement>(
        '[data-slot="test-window"] button[aria-label="Close"]'
      )
      ?.click();
    await settled();
  });
};

/** The field called `label`. */
const fieldOf = (label: string): HTMLInputElement | HTMLTextAreaElement => {
  const named = [...document.querySelectorAll("label")].find((each) =>
    each.textContent.startsWith(label)
  );
  const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `#${CSS.escape(named?.htmlFor ?? "")}`
  );
  if (field === null) {
    throw new Error(`No field ${label}`);
  }
  return field;
};

/** Types `value` into the field called `label`. */
const type = async (label: string, value: string): Promise<void> => {
  const field = fieldOf(label);
  await act(async () => {
    Reflect.getOwnPropertyDescriptor(
      Reflect.getPrototypeOf(field) ?? {},
      "value"
    )?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await settled();
  });
};

/** Picks `name` in the first field that takes a person. */
const choose = async (name: string): Promise<void> => {
  const show = document.querySelector<HTMLElement>(
    '[data-slot="combobox"] button[aria-label="Show the choices"]'
  );
  // Open already where the field took focus, as it couldn't be sent.
  if (document.querySelector('[role="option"]') === null) {
    await act(async () => {
      show?.click();
      await settled();
    });
  }
  const option = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((each) => each.textContent.trim() === name);
  if (option === undefined) {
    throw new Error(`No choice ${name}`);
  }
  await act(async () => {
    option.click();
    await settled();
  });
};

/** The first field that takes a person. */
const personInput = (): HTMLInputElement | null =>
  document.querySelector('[data-slot="combobox"] input');

/** Whom the first field that takes a person shows. */
const picked = (): string | undefined => personInput()?.value;

/** Empties that field, as a person deletes its words, and leaves it. */
const emptyPerson = async (): Promise<void> => {
  const input = personInput();
  await act(async () => {
    Reflect.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(input, "");
    input?.dispatchEvent(new Event("input", { bubbles: true }));
    await settled();
    input?.blur();
    await settled();
  });
};

/** What no test here reads. */
const never = async () => await Promise.reject(new Error("Not asked"));

/** What a message and a reply hold until someone types their own. */
const hello = "Hello, could you help me with this today? Thank you.";
const thanks = "Thank you for your message. We'll get back to you today.";

/** The line of the sample answers, and whether it is open. */
const answersLine = () => {
  const button = [...document.querySelectorAll("button")].find((each) =>
    each.textContent.startsWith("Sample answers")
  );
  return [button?.textContent, button?.getAttribute("aria-expanded")];
};

const said = (): string => document.body.textContent;

/** What the control in focus is called. */
const focusedName = (): string | null | undefined =>
  document.activeElement?.getAttribute("aria-label");

/** What the bar's Test is called: how the last test went is in its name, its word on the bar stays. */
const testName = (): string | null | undefined =>
  document
    .querySelector('button[aria-label^="Test"]')
    ?.getAttribute("aria-label");

/** Makes the window as narrow as a phone; `widen` makes it wide again. */
const phoneWidth = () => {
  const narrow = Object.assign(new EventTarget(), {
    matches: true,
    media: "(width < 40rem)",
    onchange: null,
    addListener: vi.fn<() => void>(),
    removeListener: vi.fn<() => void>(),
  });
  const media = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query) =>
    query === narrow.media ? narrow : media(query)
  );
  return {
    widen: async () => {
      await act(async () => {
        narrow.matches = false;
        narrow.dispatchEvent(new Event("change"));
        await settled();
      });
    },
  };
};

/** The sheet along a phone's bottom, and what it is called. */
const sheet = () => {
  const panel = document.querySelector<HTMLElement>('[role="dialog"]');
  return {
    panel,
    modal: panel?.getAttribute("aria-modal"),
    title: panel?.querySelector("h2")?.textContent,
    beside: document.querySelector('[data-slot="test-window"]') !== null,
    footer: panel?.querySelector('[data-slot="dialog-footer"]')?.textContent,
  };
};

/** What a test says of the stop that ended it with `message`, and the last step the canvas is shown. */
const stopped = async (message: string) => {
  const { traces } = await opened({
    status: "failed",
    error: { code: "run.stopped", message },
  });
  await press("Test");
  await press("Run test");
  const seen = {
    said: ["It stopped at Late", "It reached a step that stops the run"].filter(
      (words) => said().includes(words)
    ),
    stop: traces.at(-1)?.steps.at(-1)?.task,
  };
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
  return seen;
};

/** What a test that core ends as `end` says of its result. */
const outcome = async (end: Partial<WorkflowCandidateRun>) => {
  await opened(end);
  await press("Test");
  await press("Run test");
  const words = said();
  const name = testName();
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
  return {
    worked: words.includes("The draft ran to its end"),
    nothing: words.includes("Nothing, as the draft says"),
    unseen: words.includes("What came of it can't be shown"),
    withheld: words.includes("You can't see its result"),
    button: name,
  };
};

/** What a test that core ends as `end`, by the error a stop gives, says ended it, and the steps the canvas is shown. */
const endedBy = async (
  end: Partial<WorkflowCandidateRun>,
  trace?: Parameters<typeof opened>[1]
) => {
  const { traces } = await opened(
    {
      error: { code: "reply.declined", message: "The reply was declined." },
      ...end,
    },
    trace
  );
  await press("Test");
  await press("Run test");
  const words = said();
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
  return {
    stopped: words.includes("The draft stopped this run"),
    named: /It stopped at (?:Triage|Declined)/u.exec(words)?.[0],
    path: traces.at(-1)?.steps.map((step) => step.task),
  };
};

describe("testing a draft from its canvas", () => {
  // As the page does before it offers a test.
  beforeAll(async () => {
    await loadExpressionParser();
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it("takes the open step's place beside the canvas, and gives it back as a step opens", async () => {
    await opened({ result: null });
    await openStep("Triage");
    const stepFirst = docked();
    await press("Test");
    const testing = docked();
    await openStep("Approval");
    expect({ stepFirst, testing, stepAgain: docked() }).toStrictEqual({
      stepFirst: { panel: true, test: false, focus: false },
      testing: { panel: false, test: true, focus: true },
      stepAgain: { panel: true, test: false, focus: false },
    });
  });

  it("is a sheet where the canvas has no rail beside its frame, on a wide window too, with its way back to the steps", async () => {
    // A laptop's window with the chat docked beside the page: the canvas 640px across.
    await opened({ result: { replySent: true } }, { canvasWidth: 640 });
    await press("Test");
    const setup = sheet();
    await press("Run test");
    const back = said().includes("See the steps on the canvas");

    expect({ setup, back }).toMatchObject({
      setup: { modal: "true", title: "Test this draft", beside: false },
      back: true,
    });
  });

  it("says why a test didn't start in its plain sentence, with core's reference to copy rather than in the words", async () => {
    await opened(
      { result: null },
      {
        refused: {
          message: "Grasp couldn't start the test.",
          requestId: "req-1",
        },
      }
    );
    await press("Test");
    await press("Run test");
    const alert = document.querySelector(
      '[data-slot="test-window"] [role="alert"]'
    );
    expect({
      said: alert?.querySelector('[data-slot="alert-description"]')
        ?.textContent,
      reference: alert?.textContent.includes("req-1"),
      copy: alert?.querySelector("button")?.textContent,
    }).toStrictEqual({
      said: "Grasp couldn't start the test.",
      reference: false,
      copy: "Copy reference",
    });
  });

  it("runs at a press on examples, then on what was typed and picked, and shows what came back in words", async () => {
    const { started, traces } = await opened({ result: { replySent: true } });
    await press("Test");
    await press("Run test");
    expect(started).toStrictEqual([
      {
        on: "example",
        input: {
          revision: 4,
          simulateWaits: true,
          args: { message: hello },
          params: {},
          fixtures: {
            "ai/triage": { result: { reply: thanks } },
            "review/approval": {
              result: {
                answered: true,
                approved: true,
                by: "test",
                value: null,
              },
            },
          },
        },
      },
    ]);
    expect(said()).toContain("The draft ran to its end");
    expect(said()).toContain("Reply sentYes");
    await press("Change example");
    await type("Message", "Please help today.");
    await press("Sample answers");
    await press("Approval");
    await press("Decline");
    await press("Run test");
    expect(started[1]?.input).toMatchObject({
      args: { message: "Please help today." },
      fixtures: { "review/approval": { result: { approved: false } } },
    });
    expect(traces.map((trace) => trace?.runId)).toStrictEqual([
      undefined,
      "test-1",
      undefined,
      "test-2",
    ]);
  });

  it("starts on a sample email as its email trigger fills it in, not before it gives all the draft needs", async () => {
    const { started, edit } = await opened(
      { result: null },
      {
        first: startDraft(4, {
          vraag: { kind: "string" },
          bijlage: { kind: "file" },
        }),
        triggers: [
          emailTrigger("Orders", {
            vraag: "/text",
            bijlage: "/attachments/0/file",
          }),
        ],
      }
    );
    await press("Test");
    await press("Try a sample email");
    await type("Message text", "Waar blijft mijn order?");
    const attachment = document.querySelector<HTMLElement>('[role="checkbox"]');
    const tick = async (): Promise<void> => {
      await act(async () => {
        attachment?.click();
        await settled();
      });
    };
    await tick();
    await press("Test this email");
    const refused = { starts: started.length, said: said() };
    await tick();
    await press("Test this email");
    // Edited since: it needs what the email doesn't bring.
    await edit(
      startDraft(5, {
        vraag: { kind: "string" },
        bijlage: { kind: "file" },
        klant: { kind: "string" },
      })
    );
    await press("Test again");

    expect(refused.starts).toBe(0);
    expect(refused.said).toContain("The workflow needs Bijlage");
    expect(started).toMatchObject([
      {
        on: "example",
        input: {
          revision: 4,
          args: {
            vraag: "Waar blijft mijn order?",
            bijlage: { id: sampleRunFileId },
          },
        },
      },
    ]);
    expect(said()).toContain("The workflow needs Klant");
  });

  it("gives a file its stand-in with no ID to type, in a list and one left out until added too", async () => {
    const file = { kind: "file" };
    const { started } = await opened(
      { result: null },
      {
        first: startDraft(4, {
          invoice: file,
          pages: { kind: "array", item: file },
          note: { ...file, optional: true },
          order: { kind: "object", fields: { id: { kind: "string" } } },
        }),
      }
    );
    const hint = "Sample file. The step that reads it supplies its text.";
    const files = (): number => said().split(hint).length - 1;
    await press("Test");
    const shown = [files()];
    // The only ID to type is the one of the workflow's own object.
    const typed = [...document.querySelectorAll("textarea, input")].length;
    await press("Note");
    await press("Add item");
    shown.push(files());
    await press("Run test");
    await press("Change example");
    await act(async () => {
      document
        .querySelector<HTMLElement>('button[aria-label="Remove Note"]')
        ?.click();
      await settled();
    });
    shown.push(files());
    await press("Run test");

    const sample = { id: sampleRunFileId };
    expect({ shown, typed }).toStrictEqual({ shown: [2, 4, 3], typed: 1 });
    expect(
      started.map(({ input }) => (isRecord(input) ? input.args : undefined))
    ).toStrictEqual([
      {
        invoice: sample,
        pages: [sample, sample],
        note: sample,
        order: { id: "Sample ID" },
      },
      {
        invoice: sample,
        pages: [sample, sample],
        order: { id: "Sample ID" },
      },
    ]);
  });

  it("offers no sample email where no email starts the workflow", async () => {
    await opened({ result: null });
    await press("Test");

    expect(said()).toContain("Use recent inputs");
    expect(said()).not.toContain("Try a sample email");
  });

  it("keeps the samples as the draft is edited, says the result is of an earlier draft, and tests the new one", async () => {
    const { started, edit } = await opened({ result: null });
    await press("Test");
    await type("Message", "Typed once");
    await press("Run test");
    await edit(draftOf(5, ["reply", "reason"]));
    const stale = said().includes(
      "The draft has changed since this test started."
    );
    await press("Test again");
    expect({ stale, second: started[1]?.input }).toMatchObject({
      stale: true,
      second: {
        revision: 5,
        args: { message: "Typed once" },
        fixtures: {
          "ai/triage": {
            result: {
              reply: thanks,
              reason: "Sample Reason",
            },
          },
        },
      },
    });
  });

  it("reads the draft again once it is edited, and not for what is typed in its samples", async () => {
    const { edit } = await opened({ result: null });
    await press("Test");
    const parsed = vi.spyOn(JSON, "parse");
    /** How often the draft's text was read since last asked. */
    const reads = (source: string): number => {
      const times = parsed.mock.calls.filter(([text]) => text === source);
      parsed.mockClear();
      return times.length;
    };
    await type("Message", "Is it there yet?");
    const typed = reads(draftOf(4, ["reply"]).source);
    const next = draftOf(5, ["reply", "language"]);
    await edit(next);

    expect({ typed, edited: reads(next.source) > 0 }).toStrictEqual({
      typed: 0,
      edited: true,
    });
  });

  it("keeps a number as it is typed, says beside it what is wrong as the test starts, and starts afresh only once it is no number any more", async () => {
    const { started, edit } = await opened(
      { result: null },
      { first: startDraft(4, { amount: { kind: "number" } }) }
    );
    await press("Test");
    const kept: string[] = [];
    for (const typed of ["-", "12a", "12,50", "1,234.50"]) {
      // oxlint-disable-next-line no-await-in-loop -- typed one after another
      await type("Amount", typed);
      kept.push(fieldOf("Amount").value);
    }
    await type("Amount", "-");
    await press("Run test");
    const refused = { starts: started.length, said: said() };
    await type("Amount", "1,234.50");
    await edit(
      startDraft(5, { amount: { kind: "number" }, paid: { kind: "boolean" } })
    );
    kept.push(fieldOf("Amount").value);
    await press("Run test");
    await press("Change example");
    await edit(startDraft(6, { amount: { kind: "string" } }));

    expect(kept).toStrictEqual(["-", "12a", "12,50", "1,234.50", "1,234.50"]);
    expect(refused.starts).toBe(0);
    expect(refused.said).toContain("Type a number.");
    expect(started).toMatchObject([
      { input: { args: { amount: 1234.5, paid: true } } },
    ]);
    expect(fieldOf("Amount").value).toBe("Sample Amount");
  });

  it("says at a glance what a step gives back in the page's own numbers, an amount of money whole", async () => {
    await opened(
      { result: null },
      {
        first: {
          ...draftOf(4, []),
          source: JSON.stringify({
            steps: [
              {
                type: "generate",
                id: "triage",
                returns: {
                  kind: "object",
                  fields: {
                    total: { kind: "money" },
                    weight: { kind: "number", min: 1234.5 },
                  },
                },
              },
            ],
          }),
        },
      }
    );
    await press("Test");

    expect(said()).toContain("Total: 100.00 EUR · Weight: 1,234.5");
  });

  it("closes with what was typed kept, tucks away to show the canvas, says how the test went on its button, and comes back with the result and the samples", async () => {
    await opened({ result: { replySent: true } });
    await press("Test");
    await type("Message", "Typed once");
    await act(async () => {
      document
        .querySelector<HTMLElement>('form button[aria-label="Close"]')
        ?.click();
      await settled();
    });
    const closed = document.querySelector("form") === null;
    await press("Test");
    await press("Run test");
    await closeDocked();
    const away = { name: testName(), said: said() };
    await press("Test · Done");
    const back = said();
    await press("Change example");
    const samples = [...document.querySelectorAll("textarea")].map(
      ({ value }) => value
    );

    expect({
      closed,
      away: [away.name, away.said.includes("Reply sent")],
      back: back.includes("Reply sentYes"),
      samples,
    }).toMatchObject({
      closed: true,
      away: ["Test · Done", false],
      back: true,
      samples: ["Typed once", thanks],
    });
  });

  it("is a sheet on a phone, with what was typed kept through its result, its way back, Escape and another width", async () => {
    const width = phoneWidth();
    const { started } = await opened({ result: { replySent: true } });
    await press("Test");
    const setup = sheet();
    await type("Message", "Typed once");
    await press("Run test");
    const result = sheet();
    await press("See the steps on the canvas");
    const away = [sheet().panel, focusedName()];
    await press("Test · Done");
    await press("Change example");
    await act(async () => {
      sheet().panel?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        })
      );
      await settled();
    });
    const escaped = [sheet().panel, focusedName()];
    await press("Test · Done");
    const kept = fieldOf("Message").value;
    await width.widen();
    const wide = [sheet().beside, fieldOf("Message").value];

    expect(setup).toMatchObject({
      modal: "true",
      title: "Test this draft",
      beside: false,
      footer: "Run test",
    });
    expect(result).toMatchObject({
      title: "The draft ran to its end",
      footer: "Change exampleTest again",
    });
    expect([away, escaped]).toStrictEqual([
      [null, "Test · Done"],
      [null, "Test · Done"],
    ]);
    expect([kept, ...wide]).toStrictEqual(["Typed once", true, "Typed once"]);
    expect(started).toHaveLength(1);
  });

  it("leads from a phone's sheet to a change that isn't in the draft yet", async () => {
    phoneWidth();
    const onShow = vi.fn<() => void>();
    await opened(
      { result: null },
      {
        unsaved: { state: "stuck", onShow },
      }
    );
    await press("Test");
    const words = sheet().panel?.textContent;
    await press("Show me");

    expect(words).toContain("Not saved yet");
    expect(onShow).toHaveBeenCalledOnce();
    expect(sheet().panel).toBeNull();
  });

  it("tells a result of nothing from one it can't show, and calls neither one kept from the reader nor a refusal a success", async () => {
    const none = {
      worked: false,
      nothing: false,
      unseen: false,
      withheld: false,
    };
    await expect(outcome({ result: null })).resolves.toStrictEqual({
      ...none,
      worked: true,
      nothing: true,
      button: "Test · Done",
    });
    await expect(outcome({})).resolves.toStrictEqual({
      ...none,
      unseen: true,
      button: "Test · Ended",
    });
    await expect(outcome({ status: "failed" })).resolves.toStrictEqual({
      ...none,
      unseen: true,
      button: "Test · Failed",
    });
    await expect(
      outcome({ error: { code: "brain.revoked", message: "Withheld." } })
    ).resolves.toStrictEqual({
      ...none,
      withheld: true,
      button: "Test · Ended",
    });
  });

  it("says the draft changed while a test of the earlier one still runs", async () => {
    const { edit } = await opened({ status: "running", endedAt: null });
    await press("Test");
    await press("Run test");
    const before = said().includes("The draft has changed since");
    await edit(draftOf(5, ["reply"]));
    expect({
      before,
      after: said().includes("The draft has changed since this test started."),
      going: said().includes("Testing the draft"),
    }).toStrictEqual({ before: false, after: true, going: true });
  });

  it("takes a stop for the end of a failed test alone, also past a failure it recovered from, and names nothing where a step's own failure or a cut-off trace may tell otherwise", async () => {
    const failed = { status: "failed" } as const;
    const planned = {
      stopped: true,
      named: "It stopped at Declined",
      path: ["triage", "declined"],
    };
    const unsure = { stopped: false, named: undefined, path: ["triage"] };
    expect({
      planned: await endedBy(failed),
      recovered: await endedBy(failed, { failed: "workflow.call_invalid" }),
      same: await endedBy(failed, { failed: "reply.declined" }),
      hidden: await endedBy(failed, { failed: "workflow.step_failed" }),
      went: await endedBy(failed, {
        failed: "workflow.step_failed",
        wentOn: true,
      }),
      cut: await endedBy(failed, { truncated: true }),
      completed: await endedBy({ status: "completed" }),
      cancelled: await endedBy({ status: "cancelled" }),
    }).toStrictEqual({
      planned,
      recovered: planned,
      same: unsure,
      hidden: unsure,
      went: { ...planned, path: ["triage", "approval", "declined"] },
      cut: unsure,
      completed: unsure,
      cancelled: unsure,
    });
  });

  it("lets any builder pick a person or a team for a sample, as core names them for the workflow, and reads nobody where none is asked for", async () => {
    const { started, asked } = await opened(
      { result: null },
      { first: personDraft }
    );
    await press("Test");
    await choose("Bo Jansen");
    await press("Run test");
    // Tucked away and back, whoever is picked is still there, by name.
    await closeDocked();
    await press("Test · Done");
    await press("Change example");
    const kept = picked();
    await choose("Finance");
    await press("Run test");
    const args = started.map(({ input }) =>
      isRecord(input) ? input.args : undefined
    );
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    const plain = await opened({ result: null });
    await press("Test");

    expect({
      args,
      kept,
      asked: new Set(asked),
      plain: plain.asked,
    }).toStrictEqual({
      kept: "Bo Jansen",
      args: [{ owner: "person:bo" }, { owner: "team:finance" }],
      asked: new Set(["workflow-1"]),
      plain: [],
    });
  });

  it("shows whom a result names by name, nested ones too, and leaves a text of nobody known as it is", async () => {
    await opened({
      result: {
        owner: "person:bo",
        reviewers: ["team:finance", { backup: "role:admin" }],
        label: "team:unknown",
      },
    });
    await press("Test");
    await press("Run test");
    const words = said();

    expect(words).toContain("OwnerBo Jansen");
    expect(words).toContain("Finance");
    expect(words).toContain("BackupEveryone with the Admin role");
    expect(words).toContain("Labelteam:unknown");
    expect(words).not.toMatch(/person:bo|team:finance|role:admin/u);
  });

  it("shows a result whose names couldn't be read as it came, and names them once read again", async () => {
    await opened(
      { result: { owner: "person:bo" } },
      { failing: (read) => read === 1 }
    );
    await press("Test");
    await press("Run test");
    const before = said();
    await press("Try again");
    const after = said();

    expect(before).toContain("Grasp couldn't read people's names just now.");
    expect(before).toContain("person:bo");
    expect(after).toContain("OwnerBo Jansen");
    expect(after).not.toContain("couldn't read people's names");
  });

  it("starts on a role, picks nobody once emptied, and asks for someone before it starts", async () => {
    const errors = vi.spyOn(console, "error");
    const { started } = await opened({ result: null }, { first: personDraft });
    await press("Test");
    const first = picked();
    await emptyPerson();
    const emptied = picked();
    await press("Run test");
    const refused = { starts: started.length, said: said() };
    await choose("Bo Jansen");
    await press("Run test");
    const complaints = errors.mock.calls.filter(([words]) =>
      String(words).includes("is not one of its items")
    );
    errors.mockRestore();

    expect({ first, emptied, starts: refused.starts }).toStrictEqual({
      first: "Everyone with the Admin role",
      emptied: "",
      starts: 0,
    });
    expect(refused.said).toContain("Choose a person or team.");
    expect(started).toMatchObject([
      { input: { args: { owner: "person:bo" } } },
    ]);
    expect(complaints).toStrictEqual([]);
  });

  it("keeps whoever is picked while their name can't be read, says so in the field, and names them once it can", async () => {
    const { started, asked } = await opened(
      { result: null },
      { first: personDraft, failing: (read) => read === 2 }
    );
    await press("Test");
    await choose("Bo Jansen");
    await press("Run test");
    await closeDocked();
    await press("Test · Done");
    await press("Change example");
    const unnamed = [picked(), personInput()?.placeholder];
    // Passed through by Tab, nothing is changed.
    await act(async () => {
      personInput()?.focus();
      await settled();
      personInput()?.blur();
      await settled();
    });
    await press("Try again");
    await press("Run test");
    await press("Change example");

    expect(asked).toHaveLength(3);
    expect(unnamed).toStrictEqual(["", "Someone whose name isn't shown here"]);
    expect(picked()).toBe("Bo Jansen");
    expect(started.at(-1)).toMatchObject({
      input: { args: { owner: "person:bo" } },
    });
  });

  it("says people couldn't be read, still tests with a role, and offers them once read again, keeping focus in the window", async () => {
    const { started } = await opened(
      { result: null },
      { first: personDraft, failing: (read) => read === 1 }
    );
    await press("Test");
    const failed = document.querySelector('[role="alert"]')?.textContent;
    const again = [...document.querySelectorAll("button")].find((each) =>
      each.textContent.includes("Try again")
    );
    again?.focus();
    await press("Try again");
    const read = {
      starts: started.length,
      failed: said().includes("Grasp couldn't read people's names"),
      inside:
        document.activeElement?.closest('[data-slot="test-window"]') !== null,
    };
    await choose("Bo Jansen");
    await press("Run test");

    expect(failed).toBe(
      "Grasp couldn't read people's names just now. You can still choose a role."
    );
    expect(read).toStrictEqual({ starts: 0, failed: false, inside: true });
    expect(started).toMatchObject([
      { input: { args: { owner: "person:bo" } } },
    ]);
  });

  it("says how many kept values a test started without", async () => {
    await opened({ result: null, stateWithheld: 2 });
    await press("Test");
    await press("Run test");
    expect(said()).toContain("started without 2 kept values");
  });

  it("names the step a test stopped at and says why in plain words", async () => {
    await opened(
      {
        status: "failed",
        error: { code: null, message: "The answer had no reply." },
      },
      { failed: "workflow.step_failed" }
    );
    await press("Test");
    await press("Run test");
    expect(said()).toContain("It stopped at Triage");
    expect(said()).toContain("The answer had no reply.");
  });

  it("says the draft stopped itself, not that the test went wrong, where a stop step did", async () => {
    const { started } = await opened({
      status: "failed",
      error: { code: "reply.declined", message: "The reply was declined." },
    });
    await press("Test");
    await press("Sample answers");
    await press("Approval");
    await press("No answer in time");
    await press("Run test");
    expect(started[0]?.input).toMatchObject({
      fixtures: { "review/approval": { result: { answered: false } } },
    });
    expect(testName()).toBe("Test · Stopped");
    expect(said()).toContain("The draft stopped this run");
    expect(said()).toContain("It stopped at Declined");
    expect(said()).toContain("The reply was declined.");
  });

  it("names the stop among several of one code only where its words tell it apart, and shows the canvas that one alone", async () => {
    await expect(stopped("It came too late.")).resolves.toStrictEqual({
      said: ["It stopped at Late"],
      stop: "late",
    });
    await expect(stopped("Nothing more fits.")).resolves.toStrictEqual({
      said: ["It reached a step that stops the run"],
      stop: "triage",
    });
  });

  it("tests on recent runs with the answers alone, and opens one to its result and its steps", async () => {
    const { started, traces } = await opened({ result: { total: 3 } });
    await press("Test");
    await press("Use recent inputs");
    await press("Test recent inputs");
    expect(started).toMatchObject([
      { on: "runs", input: { revision: 4, params: {} } },
    ]);
    expect(started[0]?.input).not.toHaveProperty("args");
    await press("With the input of");
    expect(said()).toContain("Total3");
    expect(traces.at(-1)?.runId).toBe("item-1");
    await press("All tests");
    expect(said()).toContain("Tested on recent runs");
  });

  it("tests one recent input again alone, and all of them again from their list", async () => {
    const { started, traces } = await opened({ result: { total: 3 } });
    await press("Test");
    await press("Use recent inputs");
    await press("Test recent inputs");
    await press("With the input of");
    await press("Retest this input");
    const shown = traces.at(-1)?.runId;
    await press("All tests");
    await press("Test recent inputs again");

    expect(shown).toBe("item-2");
    expect(
      started.map(({ on, input }) => [
        on,
        isRecord(input) ? input.source : undefined,
      ])
    ).toStrictEqual([
      ["runs", undefined],
      ["runs", "real-1"],
      ["runs", undefined],
    ]);
  });

  it("starts nothing while a step lacks something it needs, says which, and does once it is filled in", async () => {
    const lacking = {
      ...draftOf(4, ["reply"]),
      problems: [
        {
          code: "call.missing_input",
          message: "`approval` needs `note`.",
          pointer: "/steps/1/args/note",
          remedy: "Give it a value, or one from an earlier step.",
        },
      ],
    };
    const { started, edit } = await opened(
      { result: null },
      { first: lacking }
    );
    await press("Test");
    await press("Run test");
    const refused = [started.length, said().includes("Not ready to test")];
    expect(said()).toContain("finish them first: Approval.");
    await edit(draftOf(5, ["reply"]));
    await press("Run test");

    expect(refused).toStrictEqual([0, true]);
    expect(started).toHaveLength(1);
    expect(said()).not.toContain("Not ready to test");
  });

  it("starts on the way that has steps, says which way the sample sends the branch, and changes it where it stands without starting a test", async () => {
    const triage = task("triage", "generate", 0);
    const { started } = await opened(
      { result: null },
      {
        first: {
          ...draftOf(4, []),
          source: JSON.stringify({
            args: { kind: "object", fields: { invoice: { kind: "string" } } },
            steps: [
              {
                type: "generate",
                id: "triage",
                returns: {
                  kind: "object",
                  fields: { total: { kind: "number" } },
                },
              },
              {
                type: "if",
                id: "large",
                title: "Over €500?",
                condition: { $expr: "triage.total > 500" },
                // oxlint-disable-next-line unicorn/no-thenable -- the workflow's Yes branch
                then: [{ type: "wait", id: "pause", duration: "1 day" }],
                else: [],
              },
            ],
          }),
          diagram: {
            tasks: [
              triage,
              { ...task("large", "if", 1), label: "Over €500?" },
              { ...task("pause", "wait", 2), pointer: "/steps/1/then/0" },
            ],
          },
        },
      }
    );
    await press("Test");
    const first = said();
    await press("Change Total to 500");
    const turned = { starts: started.length, said: said() };
    await type("Total", "12");
    await press("Run test");
    await press("Try Total above 500");

    expect(first).toContain("Total is 501, so “Over €500?” goes to Yes.");
    expect(first).toContain(
      "This is a fixed sample answer from “Triage”. Changing what the test starts with won’t change it."
    );
    expect(turned.starts).toBe(0);
    expect(turned.said).toMatch(
      /Total is 500, so “Over €500\?” goes to No\..*Change Total to 501/u
    );
    expect(started).toMatchObject([
      { input: { fixtures: { "ai/triage": { result: { total: 12 } } } } },
      { input: { fixtures: { "ai/triage": { result: { total: 501 } } } } },
    ]);
  });

  it("opens on the one real run its page asks to test, starts nothing until it is pressed, then tests on that run alone", async () => {
    const { started } = await opened(
      { result: { total: 3 } },
      { testRun: "real-7" }
    );
    const before = started.length;
    await press("Retest this input");

    expect(before).toBe(0);
    expect(started).toMatchObject([
      { on: "runs", input: { source: "real-7" } },
    ]);
  });

  it("answers an app's action in the shape core takes, says what a live run would give it, and says a decline on its button", async () => {
    const send = {
      type: "call",
      id: "send",
      connection: "mail",
      action: "send",
      args: {
        to: "ada@example.com",
        subject: { $expr: '"Re: " + args.message' },
        copies: { $expr: "[1].map((n) => n)" },
      },
    };
    const calls = [
      task("approval", "decide", 0),
      { ...task("triage", "call", 1), pointer: "/steps/1" },
    ];
    const first: WorkflowDraft = {
      ...draftOf(4, []),
      source: JSON.stringify({
        args: { kind: "object", fields: { message: { kind: "string" } } },
        bindings: { connectors: { mail: { contract: "action/mail/1" } } },
        steps: [
          { type: "decide", id: "approval", decision: "review" },
          { ...send, id: "triage" },
        ],
      }),
      diagram: { tasks: calls },
    };
    const { started } = await opened(
      { result: null },
      {
        first,
        wentOn: true,
        actions: {
          seen: () => null,
          soulsSeen: () => null,
          souls: async () => await Promise.resolve([]),
          list: never,
          functions: never,
          prepare: never,
          input: async () =>
            await Promise.resolve({
              input: {},
              output: {
                type: "object",
                properties: { id: { type: "string" }, note: {} },
                required: ["id"],
              },
              readOnly: false,
            }),
        },
      }
    );
    await press("Test");
    await press("Run test");
    const words = said();
    await press("Try a decline");

    expect(started[0]?.input).toMatchObject({
      fixtures: { "mail/triage": { result: { id: "Sample ID" } } },
    });
    expect(words).toContain(`Re: ${hello}`);
    expect(words).toContain("ada@example.com");
    expect(words).toContain("Worked out as it runs");
    expect(testName()).toBe("Test · Declined");
  });

  it("offers recent inputs only where core would take one: never another person's", async () => {
    await opened({ result: null }, { runner: "bo" });
    await press("Test");
    expect(said()).not.toContain("Use recent inputs");
    expect(said()).toContain("Run test");
  });

  it("keeps the sample answers to one line that claims only what every test uses, and opens at the one that can't be sent", async () => {
    const { started } = await opened(
      { result: null },
      {
        first: {
          ...draftOf(4, []),
          source: JSON.stringify({
            steps: [
              {
                type: "generate",
                id: "triage",
                returns: {
                  kind: "object",
                  fields: { total: { kind: "number" } },
                },
              },
            ],
          }),
        },
      }
    );
    await press("Test");
    const folded = answersLine();
    await type("Total", "none");
    const wrong = answersLine();
    await press("Run test");
    const refused = answersLine();

    expect({ folded, wrong, refused, starts: started.length }).toStrictEqual({
      folded: ["Sample answersTotal: 1", "false"],
      wrong: ["Sample answersNeeds a look", "false"],
      refused: ["Sample answers", "true"],
      starts: 0,
    });
    expect(said()).toContain("Type a number.");
  });

  it("says what was simulated on the way, opens one to change it, and tries the approval's other answers at a press", async () => {
    const { started } = await opened(
      { result: { replySent: true } },
      { failed: "workflow.call_invalid", wentOn: true }
    );
    await press("Test");
    await press("Run test");
    const first = document.querySelector(
      '[aria-label="What was simulated"]'
    )?.textContent;
    await press("Try a decline");
    const second = document.querySelector(
      '[aria-label="What was simulated"]'
    )?.textContent;
    await press("Try no answer");
    await press("Change");
    const opens = [
      ...document.querySelectorAll('form button[aria-expanded="true"]'),
    ].map((each) => each.textContent);

    expect(first).toContain(`Reply: ${thanks}`);
    expect(first).toMatch(/Triage.*Approval.*Approved/u);
    expect(second).toContain("Declined");
    expect(
      started.map(({ input }) =>
        isRecord(input) && isRecord(input.fixtures)
          ? input.fixtures["review/approval"]
          : undefined
      )
    ).toMatchObject([
      { result: { approved: true } },
      { result: { approved: false } },
      { result: { answered: false } },
    ]);
    expect(opens).toStrictEqual(["Sample answers", "Triage"]);
  });
});
