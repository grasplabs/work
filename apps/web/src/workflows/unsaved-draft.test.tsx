// @vitest-environment happy-dom
import { draftErrors } from "@grasp-os/shared/drafts";
import type { DraftCheck, DraftRead, DraftTold } from "@grasp-os/shared/drafts";
import { isRecord } from "@grasp-os/shared/json";
import type { Identity } from "@grasp-os/shared/rpc";
import type { Subject } from "@grasp-os/shared/subject";
import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import type { WorkflowDraft } from "@grasp-os/shared/workflow-resources";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { GlobalChatProvider } from "../chat/global-chat.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { useCore } from "../core/use-core.ts";
import { ShareWithTeam } from "../drafts/share-with-team.tsx";
import { noChatWork, useDraft } from "../drafts/use-draft.ts";
import { LeaveConfirmDialog } from "../pages/leave-confirm-dialog.tsx";
import { documentOf, stepRecordAt } from "./draft-document.ts";
import { loadExpressionParser } from "./expression-reads.ts";
import { TestControl, useTestLink } from "./run-control.tsx";
import { useLeaveUnsaved } from "./use-leave-unsaved.ts";
import { useCanvasDraft } from "./use-workflow-draft.ts";
import { DraftFlow } from "./workflow-flow.tsx";

// A builder changes a step and goes straight on to Publish or Test, on a
// workflow's bar and canvas put together as its page has them, against
// core's drafts as the page reaches them over RPC, faked: core keeps one
// draft, and publishes and tests only what it holds. What would go wrong: a
// check of the draft from before the change, asked for as Publish was
// pointed at, lets that one be published; what couldn't be saved is left
// out without a word; a change made while another is on its way goes with
// its panel; the canvas shows an earlier draft than the one published; and
// Publish stays shut once all of it is put right.

const subject = { kind: "workflow", id: "workflow-1" } as const;

const ada: Identity = {
  userId: "ada",
  email: "ada@acme.test",
  name: "Ada",
  role: "builder",
  teams: [],
  staff: false,
  expiresAt: "2026-12-31T09:00:00.000Z",
};

/** A step that asks AI, its answer in one field. */
const summarize = {
  id: "summarize",
  type: "generate",
  instructions: "Summarise the request",
  input: {},
  returns: { kind: "object", fields: { brief: { kind: "string" } } },
};

/** A step that asks for approval, and one that runs after it whatever the answer. */
const approval = [
  {
    id: "approve",
    type: "decide",
    decision: "approval",
    prompt: "Send it?",
    timeout: "1 day",
  },
  { id: "log", type: "wait", for: "1 minute" },
];

/** The steps of `list` at `at` as core draws them, those of a branch in it. */
const drawnOf = (list: unknown, at = "/steps"): DiagramTask[] =>
  (Array.isArray(list) ? list : []).filter(isRecord).map((step, index) => {
    const pointer = `${at}/${String(index)}`;
    return {
      id: String(step.id),
      pointer,
      kind: String(step.type),
      label: null,
      detail: null,
      guarded: false,
      app: null,
      scopes:
        step.type === "if"
          ? (["then", "else"] as const).map((kind) => ({
              kind,
              name:
                kind === "then" && typeof step.case === "string"
                  ? step.case
                  : null,
              guarded: false,
              tasks: drawnOf(step[kind], `${pointer}/${kind}`),
            }))
          : [],
    };
  });

let root: Root | undefined;

/** Takes the page opened last down, its address with it. */
let closed = (): void => {
  // None opened yet.
};

/** Lets every reply already on its way arrive. */
const settled = async (): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  setTimeout(() => {
    resolve(true);
  }, 10);
  await promise;
};

/** What the page was last put through (`turned`), and whether its test is over. */
let turn = Promise.resolve();
let ended = false;

/**
 * Puts the page through `run`. A test that ran out of time still goes on by
 * itself, and React draws nothing any more once two of these overlap: so
 * such a test stops at its next one, and `afterEach` waits for its last.
 */
const turned = async (run: () => Promise<void>): Promise<void> => {
  if (ended) {
    throw new Error("The test this belongs to has ended");
  }
  // A promise of its own: what React gives may be waited for only once.
  turn = (async () => {
    await act(run);
  })();
  await turn;
};

const act$ = async (run: () => void): Promise<void> => {
  await turned(async () => {
    run();
    await settled();
  });
};

/** Core's one draft of the workflow, at revision 4, and what was asked of it. */
const fakeCore = (
  steps: readonly unknown[] = [summarize],
  /** What the workflow returns, and End's result, where it does. */
  top: Readonly<Record<string, unknown>> = {}
) => {
  let revision = 4;
  let source = JSON.stringify({
    $schema: "https://joingrasp.app/schemas/workflow.v1.json",
    args: { kind: "object", fields: { total: { kind: "number" } } },
    ...top,
    steps,
  });
  /** The revision each save the page asked for was over. */
  const asked: number[] = [];
  let tell: ((told: DraftTold) => void) | undefined;
  let held: PromiseWithResolvers<boolean> | undefined;
  let refusing: "saves" | "reads" | undefined;
  let refusal: unknown;
  let passes = true;
  const checks: number[] = [];
  const published: number[] = [];
  const tested: number[] = [];
  const canvasReads: number[] = [];
  const drawn = (): WorkflowDraft => ({
    revision,
    source,
    problems: passes
      ? []
      : [
          {
            code: "workflow.unknown_reference",
            message: "It reads a step that isn't there.",
            pointer: "/result",
            remedy: "Read a step that is there.",
          },
        ],
    diagram: passes ? { tasks: drawnOf(documentOf(source).steps) } : null,
  });
  const session = {
    drafts: {
      get: async (): Promise<DraftRead> =>
        await Promise.resolve({
          subject,
          base: null,
          changed: [],
          deleted: [],
          definitionChanged: !published.includes(revision),
          revision,
          updatedAt: "2026-12-01T09:00:00.000Z",
          updatedBy: "ada",
          liveOutdated: false,
        }),
      watch: async (_subject: Subject, onTold: (told: DraftTold) => void) => {
        tell = onTold;
        return await Promise.resolve({
          release: async () => {
            await Promise.resolve();
          },
          [Symbol.dispose]: () => {},
        });
      },
      check: async (): Promise<DraftCheck> => {
        checks.push(revision);
        return await Promise.resolve({ revision, passed: true, problems: [] });
      },
      publish: async (_subject: Subject, at: number) => {
        await Promise.resolve();
        if (at !== revision) {
          throw draftErrors.create("draft.conflict");
        }
        published.push(at);
        return { version: 1 };
      },
    },
    workflowResources: {
      draft: async (): Promise<WorkflowDraft> => {
        await Promise.resolve();
        canvasReads.push(revision);
        if (refusing === "reads") {
          throw refusal;
        }
        return drawn();
      },
      edit: async (
        _workflow: string,
        input: { revision: number; source: string }
      ) => {
        asked.push(input.revision);
        await held?.promise;
        if (refusing === "saves") {
          throw refusal;
        }
        if (input.revision !== revision) {
          throw draftErrors.create("draft.conflict");
        }
        revision += 1;
        ({ source } = input);
        return drawn();
      },
      startCandidateRun: async (
        _workflow: string,
        input: { revision: number }
      ) => {
        tested.push(input.revision);
        return await Promise.resolve({ runId: "test-1" });
      },
    },
  };
  return {
    core: {
      // Never told of a new connection: what is read again, the page asks for.
      connected: false,
      onConnected: () => () => {},
      withSession: async <T,>(
        run: (reached: typeof session) => Promise<T>
      ): Promise<T> => await run(session),
    },
    checks,
    published,
    tested,
    canvasReads,
    asked,
    /** The draft as core holds it, and its first step. */
    drawn,
    step: () => stepRecordAt(source, "/steps/0"),
    /** The workflow as core holds it. */
    workflow: () => documentOf(source),
    /** Its steps by ID, those under a branch's Yes in it. */
    order: () =>
      drawnOf(documentOf(source).steps).map(({ id, scopes }) => [
        id,
        ...(scopes[0]?.tasks ?? []).map((each) => each.id),
      ]),
    /** Holds saves on their way until `letGo`. */
    hold: () => {
      held = Promise.withResolvers<boolean>();
    },
    letGo: async () => {
      await act$(() => {
        held?.resolve(true);
        held = undefined;
      });
    },
    /** Refuses the page's saves or its canvas's reads with `why`, until `allow`. */
    refuse: (what: "saves" | "reads", why: unknown) => {
      refusing = what;
      refusal = why;
    },
    allow: () => {
      refusing = undefined;
    },
    /** Someone else writes the draft, with `steps` where they changed them, and the page's watch is told, unless that is lost (`told`). */
    write: (changed?: readonly unknown[], passing = true, told = true) => {
      revision += 1;
      passes = passing;
      if (changed !== undefined) {
        source = JSON.stringify({ ...documentOf(source), steps: changed });
      }
      if (told) {
        tell?.({ revision });
      }
    },
  };
};

type Fake = ReturnType<typeof fakeCore>;

/** The bar and the canvas as the workflow's page has them, its draft as the page loaded it (`loaded`). */
const Page = ({ loaded }: { loaded: Loaded<WorkflowDraft> }) => {
  const core = useCore();
  const test = useTestLink();
  const { draft, unread, reread, wrote } = useDraft(subject, noChatWork);
  const canvas = useCanvasDraft(subject.id, loaded, draft?.revision, () => {
    // The canvas shows already.
  });
  const leave = useLeaveUnsaved(canvas.worked.unsaved);
  const take = (next: WorkflowDraft): WorkflowDraft => {
    canvas.hold(next);
    wrote(next.revision);
    return next;
  };
  return (
    <>
      <TestControl
        blocked={undefined}
        link={test}
        live={null}
        name="Invoices"
        onTest={() => {
          test.toggle.current?.();
        }}
        paused={false}
        shown
        workflow={subject.id}
      />
      <ShareWithTeam
        draft={draft}
        unread={unread}
        members={{ state: "ready", data: [] }}
        onShared={() => {
          reread();
          canvas.readLatest();
        }}
        running={false}
        shared={{
          subject,
          name: "Invoices",
          owner: "ada",
          live: null,
          liveLabel: null,
        }}
        worked={canvas.worked}
      />
      <DraftFlow
        catalog={new Map()}
        latest={canvas.latest}
        loaded={loaded}
        onUnsaved={canvas.handleUnsaved}
        store={{
          edit: async (input) =>
            take(
              await core.withSession(
                async (session) =>
                  await session.workflowResources.edit(subject.id, input)
              )
            ),
          read: async () =>
            take(
              await core.withSession(
                async (session) =>
                  await session.workflowResources.draft(subject.id)
              )
            ),
        }}
        test={test}
        trigger={null}
        workflow={subject.id}
      />
      <LeaveConfirmDialog {...leave} />
    </>
  );
};

const opened = async (fake: Fake, read?: Loaded<WorkflowDraft>) => {
  const loaded = read ?? ({ state: "ready", data: fake.drawn() } as const);
  const rootRoute = createRootRoute({ component: Outlet });
  const shell = createRoute({
    getParentRoute: () => rootRoute,
    id: "_shell",
    beforeLoad: () => ({ identity: ada }),
    component: () => (
      <SidebarProvider>
        <GlobalChatProvider>
          <Outlet />
        </GlobalChatProvider>
      </SidebarProvider>
    ),
  });
  const page = createRoute({
    getParentRoute: () => shell,
    path: "/",
    component: () => <Page loaded={loaded} />,
  });
  const home = createRoute({
    getParentRoute: () => shell,
    path: "/home",
    component: () => "Home",
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([shell.addChildren([page, home])]),
    history: createBrowserHistory(),
    context: { core: fake.core },
  });
  closed = () => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    router.history.destroy();
    document.body.replaceChildren();
    window.history.replaceState(null, "", "/");
  };
  await turned(async () => {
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
    /** Follows a link to `href`, as the sidebar's do; what had focus is left first. */
    go: async (href: string) => {
      await act$(() => {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        router.history.push(href);
      });
    },
    at: () => router.history.location.href,
  };
};

/** Whether the browser asks before the tab is reloaded or closed. */
const asksToUnload = (): boolean => {
  const event = new Event("beforeunload", { cancelable: true });
  dispatchEvent(event);
  return event.defaultPrevented;
};

/** Whether the page asks before it is left. */
const asks = (): boolean =>
  document
    .querySelector('[role="alertdialog"]')
    ?.textContent.includes("Leave this page?") === true;

/** The button called `name`, the one on top: never one of a panel out of sight. */
const button = (name: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].findLast(
    (each) =>
      each.closest("[hidden]") === null &&
      (each.getAttribute("aria-label") ?? each.textContent.trim()) === name
  );
  if (found === undefined) {
    throw new Error(`No button ${name}`);
  }
  return found;
};

/** Presses `name` as a pointer does: what had focus is left first, with no time in between. */
const press = async (name: string): Promise<void> => {
  const pressed = button(name);
  await act$(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    pressed.click();
  });
};

const isDrawn = (name: string): boolean =>
  document.querySelector(`li[aria-label='${name}']`) !== null;

const openStep = async (name = "Summarize"): Promise<void> => {
  await act$(() => {
    document
      .querySelector<HTMLElement>(
        `li[aria-label='${name}'] > [data-slot='workflow-canvas-step']`
      )
      ?.click();
  });
};

/** Types `text` into `field`, which keeps focus. */
const typeInto = async (
  field: HTMLInputElement | HTMLTextAreaElement | null,
  text: string
): Promise<void> => {
  await act$(() => {
    if (field === null) {
      throw new Error("No such field");
    }
    field.focus();
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(field),
      "value"
    )?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const instructions = (): HTMLTextAreaElement | null =>
  document.querySelector("textarea[aria-label='Instructions']");

/** What is kept of what was typed in a step that is gone. */
const keptText = (): string | undefined =>
  document.querySelector<HTMLTextAreaElement>("textarea[readonly]")?.value;

const log = { id: "log", type: "wait", for: "1 minute" };
const threeBullets = "Summarise it in three short bullets, the deadline first";

/** A step's instructions being typed as someone else leaves only `steps`, a draft that is `passing` or not. */
const takenOut = async (steps: readonly unknown[] = [log], passing = true) => {
  const fake = fakeCore([summarize, log]);
  const page = await opened(fake);
  await openStep();
  await typeInto(instructions(), threeBullets);
  await act$(() => {
    fake.write(steps, passing);
  });
  return {
    fake,
    page,
    came: {
      kept: keptText(),
      named: document.body.textContent.includes("“Summarize” was removed"),
      order: fake.order(),
      drawn: isDrawn("Summarize"),
      asked: fake.asked,
    },
  };
};

/** A branch at more than `over`, a number of the run's own. */
const limit = (over: number) => ({
  id: "limit",
  type: "if",
  condition: { $expr: `args.total > ${String(over)}` },
  // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
  then: [],
  else: [],
});

/** The number the branch's rule compares with. */
const over = (): HTMLInputElement | null =>
  document.querySelector("[aria-label='Compare Total with']");

/** Chooses `item` from the menu the button `menu` opens. */
const chooseIn = async (menu: string, item: string): Promise<void> => {
  await act$(() => {
    button(menu).dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
    );
  });
  await act$(() => {
    [...document.querySelectorAll<HTMLElement>("[role='menuitem']")]
      .find(({ textContent }) => textContent === item)
      ?.click();
  });
};

/** What becomes of a number still being typed over 500 as someone else makes that 900, once `then` is done. */
const typedOver900 = async (then: () => Promise<void>) => {
  const fake = fakeCore([limit(500)]);
  await opened(fake);
  await openStep("Limit");
  await typeInto(over(), "750");
  await act$(() => {
    fake.write([limit(900)]);
  });
  const offered = document.body.textContent.includes("You typed “750”.");
  const shown = over()?.value;
  await then();
  const came = {
    offered,
    shown,
    after: over()?.value,
    held: fake.step()?.condition,
    saves: fake.asked.length,
    stillOffered: document.body.textContent.includes("Use what I typed"),
  };
  closed();
  return came;
};

/** The branch deleted by its own builder from `menu`, with a number in it that is none. */
const deletedWithTyped = async (menu: string, refused = false) => {
  const fake = fakeCore([limit(500), log]);
  const page = await opened(fake);
  await openStep("Limit");
  await typeInto(over(), "1,5");
  await act$(() => {
    over()?.blur();
  });
  if (refused) {
    fake.refuse("saves", draftErrors.create("draft.invalid"));
  }
  await chooseIn(menu, "Delete");
  const typed = over()?.value;
  const told = document.body.textContent.includes("was removed");
  await page.go("/home");
  const came = { order: fake.order(), told, typed, asked: asks() };
  closed();
  return came;
};

/** A step that sends an email, the run's total among its words. */
const email = {
  id: "send",
  type: "call",
  connection: "mail",
  action: "mail.send",
  args: {
    subject: "Your order",
    body: { $expr: `\`We received \${args.total}.\`` },
    copies: 3,
  },
};

/** One of the details the email is given. */
const detail = (name: string): HTMLInputElement | HTMLTextAreaElement | null =>
  document.querySelector(
    `input[aria-label='${name}'], textarea[aria-label='${name}']`
  );

const newBody = "Good news: we received {Total}, and your order ships today.";

/** What is offered to copy, of each step someone else took out. */
const leftToCopy = (): string[] =>
  [...document.querySelectorAll("textarea[readonly]")].map((each) =>
    each instanceof HTMLTextAreaElement ? each.value : ""
  );

/** What is said of each field someone else changed under what was typed. */
const overtaken = (): string[] =>
  [...document.querySelectorAll("[data-slot='alert']")]
    .filter((each) => each.textContent.includes("while you were typing"))
    .map((each) =>
      ["title", "description"]
        .map(
          (part) =>
            each.querySelector(`[data-slot='alert-${part}']`)?.textContent
        )
        .join(" | ")
    );

/** Nothing done meanwhile. */
const noChange = async (): Promise<void> => {
  await Promise.resolve();
};

/** The number entered and left again, as it is. */
const visited = async (): Promise<void> => {
  await act$(() => {
    over()?.focus();
  });
  await act$(() => {
    over()?.blur();
  });
};

/** 750 on its way over 500 as someone else saves 900, so it is refused: `meanwhile` before core says so, `then` after. */
const refusedOver900 = async (
  meanwhile: () => Promise<void>,
  then: () => Promise<void>
) => {
  const fake = fakeCore([limit(500), log]);
  await opened(fake);
  await openStep("Limit");
  await typeInto(over(), "750");
  fake.hold();
  await act$(() => {
    over()?.blur();
  });
  await act$(() => {
    fake.write([limit(900), log]);
  });
  await meanwhile();
  await fake.letGo();
  const refused = { offered: overtaken().length, shown: over()?.value };
  await then();
  const came = {
    refused,
    shown: over()?.value,
    held: fake.step()?.condition,
    // The first is the refused one.
    saves: fake.asked.length,
    offered: overtaken().length,
    // The panel's, or the canvas's, which would make the refused one again.
    retry: document.body.textContent.includes("Try again"),
  };
  closed();
  return came;
};

const newest = "It shows the newest version. What you typed is still here.";

/** What is said of one field of `step` where `typed` into it meets someone else's `theirs`. */
const saidOver = async (
  step: Record<string, unknown>,
  name: string,
  typing: () => Promise<void>,
  theirs: Record<string, unknown>
) => {
  const fake = fakeCore([step]);
  await opened(fake);
  await openStep(name);
  await typing();
  await act$(() => {
    fake.write([{ ...step, ...theirs }]);
  });
  const said = overtaken();
  closed();
  return said;
};

/** Someone else takes the email out, which the page never hears, and its builder deletes it. */
const goneUntold = async (fake: Fake) => {
  fake.write([log], true, false);
  await chooseIn("More actions", "Delete");
};

const fieldName = (): HTMLInputElement | null =>
  document.querySelector("input[aria-label='Field name']");

/** What Publish's popover, or Test's window, says of the draft open, and whether what it does can be pressed. */
const says = (does: string) => {
  const text =
    document.querySelector(
      '[data-slot="popover-content"], [data-slot="test-window"]'
    )?.textContent ?? "";
  return {
    words: [
      "Saving…",
      "Checking it…",
      "Checks passed",
      "Not saved yet",
      "Grasp couldn't finish checking your changes.",
    ].filter((words) => text.includes(words)),
    can: !button(does).disabled,
  };
};

const passed = { words: ["Checks passed"], can: true };
const notSaved = { words: ["Not saved yet"], can: false };

/**
 * Changes the approval's question and asks for what follows it to run only
 * after a yes, with no time between, then `leave`s, all while the question
 * is still being saved: what Publish says meanwhile, and what comes of it.
 */
const askedOnTheWay = async (leave: () => Promise<void>) => {
  const fake = fakeCore(approval);
  await opened(fake);
  await openStep("Approve");
  await typeInto(
    document.querySelector<HTMLTextAreaElement>("[aria-label='Step'] textarea"),
    "Can we send it?"
  );
  fake.hold();
  await press("Run only after a yes");
  await leave();
  await press("Publish");
  const onItsWay = says("Publish");
  await fake.letGo();
  const came = {
    onItsWay,
    prompt: fake.step()?.prompt,
    order: fake.order(),
    after: says("Publish"),
    checks: fake.checks,
  };
  closed();
  return came;
};

/** An answer in one field, `name`. */
const answerIn = (name: string) => ({
  kind: "object",
  fields: { [name]: { kind: "string" } },
});

/** Leaves the page right after a field is typed in, its save on its way and then through, or `refused`. */
const leftOnTheWay = async (refused: boolean) => {
  const fake = fakeCore();
  const page = await opened(fake);
  await openStep();
  await typeInto(fieldName(), "summary");
  if (refused) {
    fake.refuse("saves", draftErrors.create("draft.invalid"));
  }
  fake.hold();
  await page.go("/home");
  const waits = { asked: asks(), at: page.at() };
  await fake.letGo();
  const came = {
    waits,
    asked: asks(),
    at: page.at(),
    returns: fake.step()?.returns,
  };
  closed();
  return came;
};

/** End's card on the canvas, if it is drawn. */
const endCard = (): HTMLElement | undefined =>
  [
    ...document.querySelectorAll<HTMLElement>(
      "[data-slot='workflow-canvas-step']"
    ),
  ].find(({ textContent }) => textContent.startsWith("End"));

/** What End returns as a formula, in its open panel. */
const formula = (): HTMLTextAreaElement | null =>
  document.querySelector("[aria-label='End'] textarea");

/** A Finish step and End giving back a `reason` each, the workflow returning it. */
const finishing = (end = "Late", finish = "Too late") =>
  fakeCore([{ id: "finish", type: "end", result: { reason: finish } }], {
    returns: answerIn("reason"),
    result: { reason: end },
  });

/** What End and the Finish step give back, and what the workflow returns. */
const givenBack = (fake: Fake) => ({
  returns: fake.workflow().returns,
  end: fake.workflow().result,
  finish: fake.step()?.result,
});

/** Leaves `field`, as a pointer pressing elsewhere does. */
const leftField = async (field: HTMLElement | null): Promise<void> => {
  await act$(() => {
    field?.blur();
  });
};

/** Presses Enter in `field`, which keeps focus. */
const entered = async (field: HTMLElement | null): Promise<void> => {
  await act$(() => {
    field?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    );
  });
};

/** Whether the page says anything of a save that went wrong. */
const saidWrong = (): boolean =>
  ["Not saved yet", "Try again", "changed while you were typing"].some(
    (words) => document.body.textContent.includes(words)
  );

describe("a step changed on the way to Publish or Test", () => {
  beforeAll(async () => {
    await loadExpressionParser();
  });

  afterEach(async () => {
    ended = true;
    await Promise.allSettled([turn]);
    vi.useRealTimers();
    vi.restoreAllMocks();
    await settled();
    closed();
    ended = false;
  });

  it("asks before the page is left with a field that can't be saved, keeps it on Stay, and never asks between the page's own views", async () => {
    const page = await opened(fakeCore());
    const calm = asksToUnload();
    await openStep();
    await typeInto(fieldName(), "");
    await page.go("/?view=settings");
    const between = { asked: asks(), at: page.at() };
    await page.go("/home");
    const leaving = { asked: asks(), at: page.at(), unload: asksToUnload() };
    await press("Stay");
    const stayed = { asked: asks(), typed: fieldName()?.value };
    await page.go("/home");
    await press("Leave");
    const left = { at: page.at(), unload: asksToUnload() };

    expect({ calm, between, leaving, stayed, left }).toStrictEqual({
      calm: false,
      between: { asked: false, at: "/?view=settings" },
      leaving: { asked: true, at: "/?view=settings", unload: true },
      stayed: { asked: false, typed: "" },
      left: { at: "/home", unload: false },
    });
  });

  it("leaves without a question once the change of the field left by that press is saved, and asks where it wasn't", async () => {
    const waits = { asked: false, at: "/" };
    expect({
      saved: await leftOnTheWay(false),
      refused: await leftOnTheWay(true),
    }).toStrictEqual({
      saved: { waits, asked: false, at: "/home", returns: answerIn("summary") },
      refused: { waits, asked: true, at: "/", returns: answerIn("brief") },
    });
  });

  it("asks before the page is left while a save doesn't come through in a moment", async () => {
    const fake = fakeCore();
    const page = await opened(fake);
    await openStep();
    await typeInto(fieldName(), "summary");
    fake.hold();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await page.go("/home");
    const before = asks();
    await turned(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    const after = asks();
    await fake.letGo();
    await press("Stay");

    expect({ before, after, at: page.at() }).toStrictEqual({
      before: false,
      after: true,
      at: "/",
    });
  });

  it("keeps what was typed in a step someone else took out, to copy until it is dismissed, and never puts it in the draft or in a new step of its name", async () => {
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue();
    const { fake, page, came } = await takenOut();
    await press("Copy");
    await press("Publish");
    const publish = says("Publish");
    await page.go("/home");
    const leaving = { asked: asks(), at: page.at() };
    await press("Stay");
    await act$(() => {
      fake.write([summarize, log]);
    });
    await openStep();
    const anew = { instructions: instructions()?.value, kept: keptText() };
    await press("Dismiss");
    const dismissed = keptText();
    await page.go("/home");

    expect({
      came,
      copied: writeText.mock.calls,
      publish,
      leaving,
      anew,
      dismissed,
      left: { asked: asks(), at: page.at() },
    }).toStrictEqual({
      came: {
        kept: threeBullets,
        named: true,
        order: [["log"]],
        drawn: false,
        // Closed with its step, the panel asks core for nothing.
        asked: [],
      },
      copied: [[threeBullets]],
      publish: passed,
      leaving: { asked: true, at: "/" },
      anew: { instructions: summarize.instructions, kept: threeBullets },
      dismissed: undefined,
      left: { asked: false, at: "/home" },
    });
  });

  it("keeps it too where a step of another kind took its place, which it leaves alone", async () => {
    const another = { id: "summarize", type: "wait", for: "2 minutes" };
    const { fake, came } = await takenOut([another, log]);

    expect({ kept: came.kept, step: fake.step() }).toStrictEqual({
      kept: threeBullets,
      step: another,
    });
  });

  it("keeps it too where the draft without the step doesn't pass, its steps still drawn as they last passed", async () => {
    const { fake, came } = await takenOut([log], false);
    const panel = document.querySelector("[aria-label='Step']");
    const readOnly = panel?.textContent.includes("Read only");
    await press("Close");
    await openStep();
    await press("Dismiss");

    expect({
      came,
      readOnly,
      dismissed: keptText(),
      order: fake.order(),
    }).toStrictEqual({
      came: {
        kept: threeBullets,
        named: true,
        order: [["log"]],
        drawn: true,
        asked: [],
      },
      readOnly: true,
      dismissed: undefined,
      order: [["log"]],
    });
  });

  it("says nothing of a step its own builder deletes with something in it that can't be saved, and keeps that where the delete doesn't go through", async () => {
    const gone = {
      order: [["log"]],
      told: false,
      typed: undefined,
      asked: false,
    };

    expect({
      panel: await deletedWithTyped("More actions"),
      card: await deletedWithTyped("More for Limit"),
      refused: await deletedWithTyped("More actions", true),
    }).toStrictEqual({
      panel: gone,
      card: gone,
      refused: {
        order: [["limit"], ["log"]],
        told: false,
        typed: "1,5",
        asked: true,
      },
    });
  });

  it("offers only the words typed in a step someone else took out, never how the workflow holds a rule or a list of fields", async () => {
    const fake = fakeCore([limit(500), summarize, log]);
    const page = await opened(fake);
    await openStep("Limit");
    await typeInto(over(), "1,5");
    await openStep();
    await typeInto(fieldName(), "");
    await typeInto(instructions(), threeBullets);
    await act$(() => {
      fake.write([log]);
    });
    const kept = leftToCopy();
    await press("Dismiss");
    await page.go("/home");

    expect({ kept, asked: asks(), at: page.at() }).toStrictEqual({
      kept: [threeBullets],
      asked: false,
      at: "/home",
    });
  });

  it("offers the words typed among a step's details as their field showed them, without the rest of those, and nothing once its own builder deletes it", async () => {
    const typed = async () => {
      const fake = fakeCore([email, log]);
      const page = await opened(fake);
      await openStep("Send");
      // No number, so nothing of the details saves as each is left.
      await typeInto(detail("Copies"), "1,5");
      await typeInto(detail("Subject"), "");
      await typeInto(detail("Body"), newBody);
      return { fake, page };
    };
    const theirs = await typed();
    await act$(() => {
      theirs.fake.write([log]);
    });
    const kept = leftToCopy();
    closed();
    const own = await typed();
    await chooseIn("More actions", "Delete");
    const ownKept = leftToCopy();
    await own.page.go("/home");

    expect({
      kept,
      saves: theirs.fake.asked,
      own: { kept: ownKept, order: own.fake.order(), asked: asks() },
    }).toStrictEqual({
      kept: [newBody],
      saves: [],
      own: { kept: [], order: [["log"]], asked: false },
    });
  });

  it.each([
    {
      how: "left as it is",
      afterwards: async () => {
        await act$(() => {
          over()?.blur();
        });
      },
      came: { after: "900", held: 900, saves: 0, stillOffered: true },
    },
    {
      how: "the newest kept",
      afterwards: async () => {
        await press("Keep the newest");
      },
      came: { after: "900", held: 900, saves: 0, stillOffered: false },
    },
    {
      how: "their own used",
      afterwards: async () => {
        await press("Use what I typed");
      },
      came: { after: "750", held: 750, saves: 1, stillOffered: false },
    },
    {
      // Written anew over theirs: that is the choice, and 750 is no more.
      how: "written anew",
      afterwards: async () => {
        await typeInto(over(), "800");
        await act$(() => {
          over()?.blur();
        });
      },
      came: { after: "800", held: 800, saves: 1, stillOffered: false },
    },
  ])(
    "shows the number someone else saved over one still being typed, and puts neither in the draft before its builder says which: $how",
    async ({ afterwards, came }) => {
      await expect(typedOver900(afterwards)).resolves.toStrictEqual({
        offered: true,
        shown: "900",
        ...came,
        held: { $expr: `args.total > ${String(came.held)}` },
      });
    }
  );

  it("offers back what was typed over a number someone else put back to what was saved here before, and goes on with what is typed while its own save comes through", async () => {
    const leaves = async () => {
      await act$(() => {
        over()?.blur();
      });
    };
    const putBack = fakeCore([limit(500)]);
    await opened(putBack);
    await openStep("Limit");
    await typeInto(over(), "750");
    await leaves();
    await act$(() => {
      putBack.write([limit(900)]);
    });
    await typeInto(over(), "800");
    await act$(() => {
      putBack.write([limit(750)]);
    });
    const said = overtaken();
    await leaves();
    const theirs = { said, shown: over()?.value, held: putBack.step() };
    closed();

    const typedOn = fakeCore([limit(500)]);
    await opened(typedOn);
    await openStep("Limit");
    await typeInto(over(), "750");
    typedOn.hold();
    await leaves();
    await typeInto(over(), "800");
    await typedOn.letGo();
    const saidOwn = overtaken();
    const saved = typedOn.step();
    await leaves();

    expect({
      theirs,
      own: { said: saidOwn, saved, held: typedOn.step() },
    }).toStrictEqual({
      theirs: {
        said: [
          "“Takes the Yes path when” changed while you were typing | You typed “800”.",
        ],
        shown: "750",
        held: limit(750),
      },
      own: { said: [], saved: limit(750), held: limit(800) },
    });
  });

  it("takes what someone else saved for theirs, though this panel tried to save the very same and it was refused or waited for a yes", async () => {
    const leaves = async (field: () => HTMLInputElement | null) => {
      await act$(() => {
        field()?.blur();
      });
    };
    const refused = fakeCore([limit(500)]);
    await opened(refused);
    await openStep("Limit");
    refused.refuse("saves", draftErrors.create("draft.invalid"));
    await typeInto(over(), "750");
    await leaves(over);
    refused.allow();
    await typeInto(over(), "800");
    await act$(() => {
      refused.write([limit(750)]);
    });
    const saidRefused = overtaken();
    await leaves(over);
    const afterRefused = { said: saidRefused, held: refused.step() };
    closed();

    // Renaming a field another step reads waits for a yes.
    const answering = (name: string) => ({
      ...summarize,
      returns: { kind: "object", fields: { [name]: { kind: "string" } } },
    });
    const reader = {
      ...limit(500),
      condition: { $expr: 'summarize.brief != ""' },
    };
    const asked = fakeCore([summarize, reader]);
    await opened(asked);
    await openStep();
    await typeInto(fieldName(), "outline");
    await leaves(fieldName);
    const waited = document.body.textContent.includes("Save anyway");
    await typeInto(fieldName(), "digest");
    await act$(() => {
      asked.write([answering("outline"), reader]);
    });
    const saidAsked = overtaken().length;
    await leaves(fieldName);

    expect({
      afterRefused,
      afterAsked: { waited, said: saidAsked, held: asked.step() },
      saves: asked.asked,
    }).toStrictEqual({
      afterRefused: {
        said: [
          "“Takes the Yes path when” changed while you were typing | You typed “800”.",
        ],
        held: limit(750),
      },
      afterAsked: { waited: true, said: 1, held: answering("outline") },
      saves: [],
    });
  });

  it.each([
    {
      when: "kept once core said so",
      meanwhile: noChange,
      afterwards: async () => {
        await press("Keep the newest");
        await visited();
      },
      refused: { offered: 1, shown: "900" },
      came: { number: "900", saves: 1 },
    },
    {
      when: "kept before core said so",
      meanwhile: async () => {
        await press("Keep the newest");
      },
      afterwards: visited,
      refused: { offered: 0, shown: "900" },
      came: { number: "900", saves: 1 },
    },
    {
      when: "changed again later, which is that alone",
      meanwhile: noChange,
      afterwards: async () => {
        await press("Keep the newest");
        await typeInto(over(), "950");
        await visited();
      },
      refused: { offered: 1, shown: "900" },
      came: { number: "950", saves: 2 },
    },
    {
      when: "their own used",
      meanwhile: noChange,
      afterwards: async () => {
        await press("Use what I typed");
      },
      refused: { offered: 1, shown: "900" },
      came: { number: "750", saves: 2 },
    },
    {
      // Typed over the newest on the way: it was never refused, so it is
      // saved as it is left, before core said so or after, or as it closes.
      when: "typed anew, left once core said so",
      meanwhile: async () => {
        await typeInto(over(), "800");
      },
      afterwards: visited,
      refused: { offered: 0, shown: "800" },
      came: { number: "800", saves: 2 },
    },
    {
      when: "typed anew, left before core said so",
      meanwhile: async () => {
        await typeInto(over(), "800");
        await visited();
      },
      afterwards: noChange,
      refused: { offered: 0, shown: "800" },
      came: { number: "800", saves: 2 },
    },
    {
      when: "typed anew, its panel closed",
      meanwhile: async () => {
        await typeInto(over(), "800");
        await openStep("Log");
      },
      afterwards: async () => {
        await openStep("Limit");
      },
      refused: { offered: 0, shown: undefined },
      came: { number: "800", saves: 2 },
    },
    {
      when: "kept once its panel closed and opened again",
      meanwhile: async () => {
        await openStep("Log");
      },
      afterwards: async () => {
        await openStep("Limit");
        await press("Keep the newest");
        await visited();
      },
      refused: { offered: 0, shown: undefined },
      came: { number: "900", saves: 1 },
    },
  ])(
    "keeps the newest for good over a save it refused, and loses nothing else typed: $when",
    async ({ meanwhile, afterwards, refused, came }) => {
      await expect(
        refusedOver900(meanwhile, afterwards)
      ).resolves.toStrictEqual({
        refused,
        shown: came.number,
        held: { $expr: `args.total > ${came.number}` },
        saves: came.saves,
        offered: 0,
        retry: false,
      });
    }
  );

  it("takes a choice made in a field someone else changed for what was typed there before", async () => {
    const fake = fakeCore([log]);
    await opened(fake);
    await openStep("Log");
    await typeInto(
      document.querySelector<HTMLInputElement>("input[aria-label='How many']"),
      "5"
    );
    await act$(() => {
      fake.write([{ ...log, for: "2 hours" }]);
    });
    const offered = document.body.textContent.includes("Use what I typed");
    await act$(() => {
      const unit = document.querySelector<HTMLSelectElement>(
        "select[aria-label='Unit']"
      );
      if (unit !== null) {
        unit.value = "day";
        unit.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });

    expect({
      offered,
      held: fake.step()?.for,
      stillOffered: document.body.textContent.includes("Use what I typed"),
    }).toStrictEqual({ offered: true, held: "2 days", stillOffered: false });
  });

  it("still offers what was typed in the other fields someone else changed, once one of them is written anew", async () => {
    const theirs = (own: Record<string, unknown>) => ({
      ...summarize,
      instructions: "Say who asked",
      ...own,
    });
    const fake = fakeCore([summarize]);
    await opened(fake);
    await openStep();
    await typeInto(instructions(), "Summarise it in one line");
    await act$(() => {
      fake.write([theirs({})]);
    });
    await typeInto(fieldName(), "headline");
    await act$(() => {
      fake.write([theirs({ returns: answerIn("digest") })]);
    });
    const both = overtaken().map((each) => each.split(" | ")[0]);
    await typeInto(instructions(), threeBullets);
    await act$(() => {
      instructions()?.blur();
    });
    const saved = fake.step();
    const offered = overtaken();
    await press("Use what I typed");

    expect({ both, saved, offered, held: fake.step() }).toStrictEqual({
      both: [
        "“What it answers” changed while you were typing",
        "“Instructions” changed while you were typing",
      ],
      saved: {
        ...theirs({ returns: answerIn("digest") }),
        instructions: threeBullets,
      },
      // How the workflow holds a list of fields is no preview of one.
      offered: [`“What it answers” changed while you were typing | ${newest}`],
      held: {
        ...theirs({ returns: answerIn("headline") }),
        instructions: threeBullets,
      },
    });
  });

  it.each([
    {
      field: "a number",
      step: limit(500),
      name: "Limit",
      typing: async () => {
        await typeInto(over(), "1750");
      },
      theirs: limit(900),
      said: "“Takes the Yes path when” changed while you were typing | You typed “1,750”.",
    },
    {
      field: "no number",
      step: limit(500),
      name: "Limit",
      typing: async () => {
        await typeInto(over(), "1,5");
      },
      theirs: limit(900),
      said: "“Takes the Yes path when” changed while you were typing | You typed “1,5”.",
    },
    {
      field: "another rule",
      step: limit(500),
      name: "Limit",
      typing: async () => {
        await typeInto(over(), "750");
      },
      theirs: { condition: { $expr: "args.total < 900" } },
      said: `“Takes the Yes path when” changed while you were typing | ${newest}`,
    },
    {
      field: "words",
      step: summarize,
      name: "Summarize",
      typing: async () => {
        await typeInto(instructions(), threeBullets);
      },
      theirs: { instructions: "Say who asked" },
      said: `“Instructions” changed while you were typing | You typed “${threeBullets}”.`,
    },
    {
      field: "a time",
      step: log,
      name: "Log",
      typing: async () => {
        await typeInto(
          document.querySelector<HTMLInputElement>(
            "input[aria-label='How many']"
          ),
          "5"
        );
      },
      theirs: { for: "2 hours" },
      said: "“Waits for” changed while you were typing | You typed “5 minutes”.",
    },
    {
      field: "a detail",
      step: email,
      name: "Send",
      typing: async () => {
        await typeInto(detail("Body"), newBody);
      },
      theirs: { args: { ...email.args, body: "Thanks" } },
      said: `“What it's given” changed while you were typing | You typed “${newBody}”.`,
    },
    {
      field: "two details",
      step: email,
      name: "Send",
      typing: async () => {
        await typeInto(detail("Body"), newBody);
      },
      theirs: { args: { ...email.args, subject: "Hi" } },
      said: `“What it's given” changed while you were typing | ${newest}`,
    },
  ])(
    "shows what was typed beside the newest, as its field would, where that is one text, number or time, and nothing else for more: $field",
    async ({ step, name, typing, theirs, said }) => {
      await expect(saidOver(step, name, typing, theirs)).resolves.toStrictEqual(
        [said]
      );
    }
  );

  it("says nothing of a step its builder deletes on Try again, and still offers what was typed where that is refused too and someone else takes it out", async () => {
    const triedAgain = async (refusedToo: boolean) => {
      const fake = fakeCore([email, log]);
      await opened(fake);
      await openStep("Send");
      await typeInto(detail("Copies"), "1,5");
      await typeInto(detail("Body"), newBody);
      fake.refuse("saves", draftErrors.create("draft.conflict"));
      await chooseIn("More actions", "Delete");
      if (!refusedToo) {
        fake.allow();
      }
      await press("Try again");
      const own = { order: fake.order(), offered: leftToCopy() };
      await act$(() => {
        fake.write([log]);
      });
      const theirs = leftToCopy();
      closed();
      return { own, theirs };
    };

    expect({
      through: await triedAgain(false),
      refused: await triedAgain(true),
    }).toStrictEqual({
      through: { own: { order: [["log"]], offered: [] }, theirs: [] },
      refused: {
        own: { order: [["send"], ["log"]], offered: [] },
        theirs: [newBody],
      },
    });
  });

  it.each([
    {
      how: "tried again",
      run: async (fake: Fake) => {
        await goneUntold(fake);
        await press("Try again");
      },
      left: { offered: [], failed: false, open: false, asked: false },
    },
    {
      // Refused, and heard of as someone else's before anything is tried.
      how: "heard of first",
      run: async (fake: Fake) => {
        await goneUntold(fake);
        await act$(() => {
          fake.write([log]);
        });
      },
      left: { offered: [newBody], failed: true, open: false, asked: true },
    },
    {
      how: "heard of, then tried again",
      run: async (fake: Fake) => {
        await goneUntold(fake);
        await act$(() => {
          fake.write([log]);
        });
        await press("Try again");
      },
      left: { offered: [newBody], failed: false, open: false, asked: true },
    },
    {
      // Theirs is another step now than the one its builder said yes to.
      how: "changed instead",
      run: async (fake: Fake) => {
        fake.write([{ ...email, connection: "post" }, log], true, false);
        await chooseIn("More actions", "Delete");
        await press("Try again");
      },
      left: { offered: [], failed: true, open: true, asked: true },
    },
  ])(
    "takes a step someone else took out first for deleted once its builder tries that again, and offers what was typed where they never do: $how",
    async ({ run, left }) => {
      const fake = fakeCore([email, log]);
      const page = await opened(fake);
      await openStep("Send");
      await typeInto(detail("Copies"), "1,5");
      await typeInto(detail("Body"), newBody);
      await run(fake);
      const came = {
        offered: leftToCopy(),
        failed: document.body.textContent.includes("changed meanwhile"),
        open: detail("Body") !== null,
        saves: fake.asked.length,
      };
      await page.go("/home");

      expect({ ...came, asked: asks() }).toStrictEqual({ ...left, saves: 1 });
    }
  );

  it("publishes the change of a field left by the press on Publish, never what was checked before it", async () => {
    const fake = fakeCore();
    await opened(fake);
    // Pointed at: the draft as it is now is checked.
    await act$(() => {
      button("Publish").dispatchEvent(
        new PointerEvent("pointerover", { bubbles: true })
      );
    });
    await openStep();
    await typeInto(fieldName(), "summary");
    fake.hold();
    await press("Publish");
    const onItsWay = says("Publish");
    await press("Publish");
    const early = [...fake.published];
    await fake.letGo();
    const after = says("Publish");
    await press("Publish");

    expect({
      onItsWay,
      early,
      after,
      checks: fake.checks,
      published: fake.published,
      returns: fake.step()?.returns,
    }).toStrictEqual({
      onItsWay: { words: ["Saving…"], can: false },
      early: [],
      after: passed,
      checks: [4, 5],
      published: [5],
      returns: { kind: "object", fields: { summary: { kind: "string" } } },
    });
  });

  it("keeps a rule of a choice's first path that wasn't saved, leads back to it from the whole choice's Duplicate, and neither duplicates nor moves it before it is", async () => {
    const small = { ...limit(100), id: "small", case: "Small" };
    const fake = fakeCore([{ ...limit(500), case: "Large", else: [small] }]);
    await opened(fake);
    await press("Large");
    await typeInto(over(), "750");
    fake.refuse("saves", new Error("Not now"));
    await act$(() => {
      over()?.blur();
    });
    await press("Close");
    await openStep("Limit");
    const inWhole = over() !== null;
    fake.allow();
    await chooseIn("More for Limit", "Duplicate the whole branch");
    const whole = over()?.value;
    await press("Close");
    await chooseIn("More for Large", "Move down");
    const back = {
      typed: over()?.value,
      order: fake.order().length,
      first: fake.step()?.case,
    };
    await press("Try again");
    await chooseIn("More for Large", "Move down");

    expect({
      inWhole,
      whole,
      back,
      open: over() !== null,
      first: fake.step()?.case,
      later: documentOf(fake.drawn().source).steps,
    }).toMatchObject({
      inWhole: false,
      whole: "750",
      back: { typed: "750", order: 1, first: "Large" },
      open: false,
      first: "Small",
      later: [
        {
          id: "limit",
          else: [{ id: "small", condition: { $expr: "args.total > 750" } }],
        },
      ],
    });
  });

  it("throws away a rule that wasn't saved with the first path it was typed in, never putting it on the path that takes its place", async () => {
    const small = { ...limit(100), id: "small", case: "Small" };
    const fake = fakeCore([{ ...limit(500), case: "Large", else: [small] }]);
    await opened(fake);
    await press("Large");
    await typeInto(over(), "750");
    fake.refuse("saves", new Error("Not now"));
    await act$(() => {
      over()?.blur();
    });
    fake.allow();
    await chooseIn("More actions", "Delete this path");
    const isClosed = over() === null;
    await press("Small");

    expect({
      isClosed,
      typed: over()?.value,
      asks: asksToUnload(),
      steps: documentOf(fake.drawn().source).steps,
    }).toStrictEqual({
      isClosed: true,
      typed: "100",
      asks: false,
      steps: [{ ...limit(100), case: "Small" }],
    });
  });

  it("adds a path to a branch once what is typed in it is saved, and opens it for its rule", async () => {
    const fake = fakeCore([limit(500)]);
    await opened(fake);
    await openStep("Limit");
    await typeInto(over(), "750");
    await press("Add a path to Limit");
    const isInactive = document
      .querySelector("[aria-label='Step']")
      ?.textContent.includes("No rule yet, so no run takes this path.");
    await press("Add rule");
    await act$(() => {
      document
        .querySelector<HTMLElement>("[role='option'], [role='menuitem']")
        ?.click();
    });

    expect({
      isInactive,
      rule: over() !== null,
      step: fake.step(),
    }).toMatchObject({
      isInactive: true,
      rule: true,
      step: {
        case: "Yes",
        condition: { $expr: "args.total > 750" },
        else: [{ case: "Path 2" }],
      },
    });
  });

  it("keeps a path's new name that wasn't saved, asks before the page is left and saves it on Try again, its panel closed", async () => {
    const fake = fakeCore([{ ...limit(500), case: "Large" }]);
    await opened(fake);
    await press("Large");
    await act$(() => {
      document
        .querySelector<HTMLElement>("[aria-label='Step'] h2 button")
        ?.click();
    });
    fake.refuse("saves", new Error("Not now"));
    const name = document.querySelector<HTMLInputElement>(
      "input[aria-label='Name of this path']"
    );
    await typeInto(name, "Over the limit");
    await act$(() => {
      name?.blur();
    });
    await press("Close");
    const closedWith = { asks: asksToUnload(), held: fake.step()?.case };
    fake.allow();
    await press("Try again");

    expect({
      closedWith,
      held: fake.step()?.case,
      asks: asksToUnload(),
    }).toStrictEqual({
      closedWith: { asks: true, held: "Large" },
      held: "Over the limit",
      asks: false,
    });
  });

  it("publishes and tests nothing while a field can't be saved as it is, leads back to it from a closed panel, and does once it is put right", async () => {
    // Laid out wide, as happy-dom doesn't: Test docks beside the canvas's frame.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      DOMRect.fromRect({ width: 1280, height: 800 })
    );
    const fake = fakeCore();
    await opened(fake);
    await openStep();
    await typeInto(fieldName(), "");
    await press("Close");
    await press("Test");
    const test = says("Run test");
    await press("Show me");
    const inline = document
      .querySelector("[aria-label='Step']")
      ?.textContent.includes("Give each field a name.");
    await press("Publish");
    const publish = says("Publish");
    await press("Show me");
    await typeInto(fieldName(), "summary");
    await press("Publish");
    const after = says("Publish");
    await press("Close");
    await press("Test");
    await press("Run test");

    expect({
      test,
      inline,
      publish,
      after,
      tested: fake.tested,
    }).toStrictEqual({
      test: notSaved,
      inline: true,
      publish: notSaved,
      after: passed,
      tested: [5],
    });
  });

  it("publishes nothing while a save was refused, and the draft as it was once that is discarded", async () => {
    const fake = fakeCore();
    await opened(fake);
    await openStep();
    await typeInto(fieldName(), "summary");
    fake.refuse("saves", draftErrors.create("draft.invalid"));
    await press("Publish");
    const refused = says("Publish");
    await press("Show me");
    await press("Discard");
    await press("Publish");

    expect({
      refused,
      after: says("Publish"),
      name: fieldName()?.value,
      checks: fake.checks,
    }).toStrictEqual({
      refused: notSaved,
      after: passed,
      name: "Brief",
      checks: [4],
    });
  });

  it("saves a choice made while the save before it is on its way, though its panel closed meanwhile", async () => {
    const fake = fakeCore();
    await opened(fake);
    await openStep();
    await typeInto(fieldName(), "complete");
    fake.hold();
    await act$(() => {
      fieldName()?.blur();
    });
    await act$(() => {
      const kind = document.querySelector<HTMLSelectElement>(
        "select[aria-label='Kind of Complete']"
      );
      if (kind === null) {
        throw new Error("No kind to pick");
      }
      kind.value = "boolean";
      kind.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await press("Close");
    await fake.letGo();
    const returns = fake.step()?.returns;
    await press("Publish");
    const publish = says("Publish");
    await openStep();

    expect({
      returns,
      publish,
      again: fieldName()?.value,
      quiet: !document.body.textContent.includes("Not saved yet"),
      panels: document.querySelectorAll("[aria-label='Step']").length,
    }).toStrictEqual({
      returns: { kind: "object", fields: { complete: { kind: "boolean" } } },
      publish: passed,
      again: "Complete",
      quiet: true,
      panels: 1,
    });
  });

  it("puts what follows an approval under its yes though its question is still being saved, its panel left for another or not", async () => {
    const came = {
      onItsWay: { words: ["Saving…"], can: false },
      prompt: "Can we send it?",
      order: [["approve"], ["approved", "log"]],
      after: passed,
      checks: [6],
    };

    expect({
      stayed: await askedOnTheWay(async () => {
        await Promise.resolve();
      }),
      switched: await askedOnTheWay(async () => {
        await openStep("Log");
      }),
    }).toStrictEqual({ stayed: came, switched: came });
  });

  it("keeps a move under yes asked for as its question's save is refused, and makes it once that is tried again", async () => {
    const fake = fakeCore(approval);
    await opened(fake);
    await openStep("Approve");
    await typeInto(
      document.querySelector<HTMLTextAreaElement>(
        "[aria-label='Step'] textarea"
      ),
      "Can we send it?"
    );
    fake.refuse("saves", draftErrors.create("draft.invalid"));
    await press("Run only after a yes");
    await press("Publish");
    const refused = { ...says("Publish"), order: fake.order() };
    fake.allow();
    await press("Show me");
    // The one of what isn't saved: the people it asks have one too.
    await act$(() => {
      [...document.querySelectorAll("[aria-label='Step'] [role='alert']")]
        .find((each) => each.textContent.includes("Not saved yet"))
        ?.querySelector("button")
        ?.click();
    });

    expect({
      refused,
      prompt: fake.step()?.prompt,
      order: fake.order(),
    }).toStrictEqual({
      refused: { ...notSaved, order: [["approve"], ["log"]] },
      prompt: "Can we send it?",
      order: [["approve"], ["approved", "log"]],
    });
  });

  it("saves a Finish step's value that didn't go through with a field added to what it returns, in one change of the draft", async () => {
    const fake = finishing();
    await opened(fake);
    await openStep("Finish");
    await typeInto(detail("Reason"), "Much too late");
    fake.refuse("saves", draftErrors.create("draft.invalid"));
    await leftField(detail("Reason"));
    const refused = document.body.textContent.includes("Not saved yet");
    fake.allow();
    await press("Edit fields");
    await press("Add field");

    expect({
      refused,
      asked: fake.asked,
      ...givenBack(fake),
      wrong: saidWrong(),
    }).toStrictEqual({
      refused: true,
      // The refused one, then both in one.
      asked: [4, 4],
      returns: {
        kind: "object",
        fields: { reason: { kind: "string" }, field: { kind: "string" } },
      },
      end: { reason: "Late", field: "" },
      finish: { reason: "Much too late", field: "" },
      wrong: false,
    });
  });

  it("renames a field on from the name just saved while that is on its way, keeping what End and a Finish step give back", async () => {
    const fake = finishing();
    await opened(fake);
    await openStep("Finish");
    await press("Edit fields");
    await typeInto(fieldName(), "why");
    fake.hold();
    await entered(fieldName());
    await typeInto(fieldName(), "whyever");
    await fake.letGo();
    await leftField(fieldName());

    expect({
      asked: fake.asked,
      ...givenBack(fake),
      wrong: saidWrong(),
    }).toStrictEqual({
      asked: [4, 5],
      returns: answerIn("whyever"),
      end: { whyever: "Late" },
      finish: { whyever: "Too late" },
      wrong: false,
    });
  });

  it("returns nothing from fields that can't be saved as they are, and closes them", async () => {
    const fake = finishing();
    await opened(fake);
    await openStep("Finish");
    await press("Edit fields");
    await typeInto(fieldName(), "");
    await leftField(fieldName());
    const named = document.body.textContent.includes("Give each field a name.");
    await press("Return nothing");

    expect({
      named,
      ...givenBack(fake),
      editing: fieldName() !== null,
      calm: document.body.textContent.includes(
        "This step finishes the workflow without returning data."
      ),
      wrong: saidWrong(),
    }).toStrictEqual({
      named: true,
      returns: undefined,
      end: undefined,
      finish: undefined,
      editing: false,
      calm: true,
      wrong: false,
    });
  });

  it("returns nothing from End's menu through what is typed in its panel, though what it returns as typed isn't JSON", async () => {
    const fake = fakeCore([log], {
      returns: { kind: "string" },
      result: "Done",
    });
    await opened(fake);
    await act$(() => {
      endCard()?.click();
    });
    await chooseIn("More actions", "Edit “What it returns” as a formula");
    await typeInto(formula(), '"Done');
    await leftField(formula());
    const invalid = document.body.textContent.includes(
      "This isn't valid JSON."
    );
    await chooseIn("More actions", "Return nothing");

    expect({
      invalid,
      asked: fake.asked,
      returns: fake.workflow().returns,
      result: fake.workflow().result,
      calm: document.body.textContent.includes(
        "The workflow finishes here without returning data."
      ),
      wrong: saidWrong(),
    }).toStrictEqual({
      invalid: true,
      asked: [4],
      returns: undefined,
      result: undefined,
      calm: true,
      wrong: false,
    });
  });

  it("leads back to what couldn't be saved in End once someone else's Finish step hides it, and publishes once that is discarded", async () => {
    const fake = fakeCore([log], {
      returns: { kind: "string" },
      result: "Done",
    });
    await opened(fake);
    await act$(() => {
      endCard()?.click();
    });
    await chooseIn("More actions", "Edit “What it returns” as a formula");
    await typeInto(formula(), '"Done');
    await leftField(formula());
    await press("Close");
    await act$(() => {
      fake.write([log, { id: "finish", type: "end", result: "Early" }]);
    });
    const hidden = { card: endCard() !== undefined, panel: formula() !== null };
    await press("Publish");
    const refused = says("Publish");
    await press("Show me");
    const shown = document.querySelector("[aria-label='End']")?.textContent;
    await press("Discard");
    const discarded = document.querySelector("[aria-label='End']") !== null;
    await press("Publish");

    expect({
      hidden,
      refused,
      shown: shown?.includes("This isn't valid JSON."),
      discarded,
      after: says("Publish"),
      result: fake.workflow().result,
    }).toStrictEqual({
      hidden: { card: false, panel: false },
      refused: notSaved,
      shown: true,
      discarded: false,
      after: passed,
      result: "Done",
    });
  });

  it("publishes nothing while the canvas has no draft to show, and shows the one it reads since", async () => {
    const fake = fakeCore();
    fake.refuse("reads", draftErrors.create("draft.invalid"));
    await opened(fake, { state: "offline" });
    await press("Publish");
    const unknown = says("Publish");
    const before = isDrawn("Summarize");
    fake.allow();
    await press("Try again");

    expect({
      unknown,
      before,
      after: says("Publish"),
      drawn: isDrawn("Summarize"),
    }).toStrictEqual({
      unknown: {
        words: ["Grasp couldn't finish checking your changes."],
        can: false,
      },
      before: false,
      after: passed,
      drawn: true,
    });
  });

  it("publishes no draft the canvas couldn't read, and offers to read it again", async () => {
    const fake = fakeCore();
    await opened(fake);
    fake.refuse("reads", draftErrors.create("draft.invalid"));
    await act$(() => {
      fake.write();
    });
    await press("Publish");
    const behind = says("Publish");
    fake.allow();
    await press("Try again");

    expect({ behind, after: says("Publish") }).toStrictEqual({
      behind: {
        words: ["Grasp couldn't finish checking your changes."],
        can: false,
      },
      after: passed,
    });
  });

  it("reads the canvas's draft again by itself after a read that dropped", async () => {
    const fake = fakeCore();
    await opened(fake);
    vi.useFakeTimers();
    fake.refuse("reads", new Error("Dropped"));
    await turned(async () => {
      fake.write();
      await vi.advanceTimersByTimeAsync(10);
    });
    fake.allow();
    await turned(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    vi.useRealTimers();
    await press("Publish");

    expect({ after: says("Publish"), reads: fake.canvasReads }).toStrictEqual({
      after: passed,
      reads: [5, 5],
    });
  });
});
