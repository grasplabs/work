// @vitest-environment happy-dom
import type { AdminSnapshot } from "@grasp-os/shared/admin-snapshot";
import {
  defaultFlow,
  flowPresets,
  onboardingFlowSchema,
} from "@grasp-os/shared/onboarding-flow";
import { describe, expect, it } from "vite-plus/test";

import { readySnapshot } from "../../../deployer/test/snapshots.ts";
import {
  act,
  answeredAdmin,
  gridRow,
  openAdmin,
  sectionReads,
  settle,
  until,
} from "../../test/app.tsx";

// How much onboarding a company goes through, in its Steps' Flow tab: a
// preset is a draft until saved, a flow that can't work says why and
// can't be saved, a step moved from the keyboard keeps whether it is on,
// and saving gives the company's Grasp one command, which it then keeps;
// taking it back gives it none. A flow its Grasp can't read is said to be
// so, and none stands in for it until staff pick one and save it. What
// the command does there is in core's
// tests, apps/core/test/admin-command.test.ts; the stages it leaves the
// admin in test/flow-stages.node.test.ts.

const acme = gridRow({ id: "acme", name: "Acme" });

/** What `data` holds under `key`, as the page sent it. */
const fieldOf = (data: unknown, key: string): unknown =>
  typeof data === "object" && data !== null
    ? Reflect.get(data, key)
    : undefined;

/** The flow a command gave, if it gave one. */
const flowGiven = (command: unknown) =>
  onboardingFlowSchema.safeParse(fieldOf(fieldOf(command, "payload"), "flow"));

/** Acme's Flow, kept as `start` at first, its Grasp keeping what each command gave it. */
const openFlow = async (start?: NonNullable<AdminSnapshot["flow"]>) => {
  let kept: NonNullable<AdminSnapshot["flow"]> = start ?? {
    flow: defaultFlow,
    changed: false,
  };
  const given: unknown[] = [];
  const page = await openAdmin("/organizations/acme/steps?tab=flow", {
    fetchClientGrid: [acme],
    fetchClientAdmin: () =>
      answeredAdmin({
        client: acme,
        snapshot: { ...readySnapshot("Acme"), flow: kept },
      }),
    ...sectionReads,
    commandFn: (data: unknown) => {
      const command = fieldOf(data, "command");
      given.push(command);
      const sent = flowGiven(command);
      kept = sent.success
        ? { flow: sent.data, changed: true }
        : { flow: defaultFlow, changed: false };
      return { refused: null, issuedAt: "2026-12-05T09:00:00.000Z" };
    },
  });
  return { ...page, given };
};

/** The Flow's part of the page. */
const main = (): Element => document.querySelector("main") ?? document.body;

/** The control named `name` (its `aria-label`, or else its words) of `role`. */
const named = (role: string, name: string): HTMLElement | undefined =>
  [...main().querySelectorAll<HTMLElement>(`[role="${role}"], ${role}`)].find(
    (each) =>
      (each.getAttribute("aria-label") ?? each.textContent?.trim()) === name
  );

/** The step switched by the switch labelled `name`: whether it is on, and whether it can be changed. */
const step = (name: string) => {
  const label = [...main().querySelectorAll("label")].find(
    (each) => each.textContent?.trim() === name
  );
  const control = document.querySelector<HTMLElement>(
    `[id="${label?.htmlFor ?? ""}"]`
  );
  return {
    on: control?.getAttribute("aria-checked") === "true",
    disabled:
      control?.hasAttribute("disabled") === true ||
      control?.getAttribute("aria-disabled") === "true",
    control,
  };
};

const press = async (element: HTMLElement | null | undefined) => {
  await act(() => {
    element?.click();
  });
  await settle();
};

/** Presses `pressed` where the focus is, as the keyboard does. */
const key = async (pressed: string) => {
  await act(() => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key: pressed, bubbles: true })
    );
  });
  await settle();
};

/** The admin's steps in their order, by their handles' names. */
const order = (): string[] =>
  [...main().querySelectorAll("button")]
    .map((each) => each.getAttribute("aria-label") ?? "")
    .filter((name) => name.startsWith("Move "));

/** Whether `control` can't be pressed now. */
const outOfUse = (control: HTMLElement | undefined): boolean =>
  control?.hasAttribute("disabled") === true ||
  control?.dataset.disabled !== undefined;

const says = (words: string): boolean => main().textContent?.includes(words);

describe("a company's Flow", () => {
  it("starts from a preset as a draft, says why a flow can't work, saves the steps as moved from the keyboard as one command, and takes it back", async () => {
    const page = await openFlow();
    await until(() => named("button", "Save flow") !== undefined);
    const atFirst = {
      saveOff: named("button", "Save flow")?.hasAttribute("disabled"),
      full: named("button", "Full")?.getAttribute("aria-pressed"),
      opens: says(
        "Grasp opens when the organization’s admin finishes the last step"
      ),
    };

    await press(named("button", "No onboarding"));
    const none = {
      opens: says("Grasp opens immediately"),
      held: step("Welcome").disabled,
    };

    await press(named("button", "Setup only"));
    const setupOnly = {
      held: step("Welcome").disabled,
      howThisWorks: step("How Grasp works").on,
      draft: says("Not saved yet"),
    };

    await press(step("Team leads").control);
    await press(step("Who’s who").control);
    const cantWork = {
      said: says("Team leads and Interviews depend on the staff list"),
      saveOff: named("button", "Save flow")?.hasAttribute("disabled"),
    };
    await press(step("Who’s who").control);

    // Team leads, picked up by its handle, one place up, put down.
    const before = order();
    const handle = named("button", "Move Team leads");
    await act(() => {
      handle?.focus();
    });
    await key(" ");
    await key("ArrowUp");
    const focusWhileUp = document.activeElement?.getAttribute("aria-label");
    await key(" ");
    const moved = order();
    const focusOnceDown = document.activeElement?.getAttribute("aria-label");

    await press(named("button", "Save flow"));
    const saved = {
      keeps: says("Saved in the organization’s Grasp."),
      leads: step("Team leads").on,
      order: order(),
    };
    await press(named("button", "Reset to default flow"));

    const at = before.indexOf("Move Team leads");
    expect({
      atFirst,
      none,
      setupOnly,
      cantWork,
      moved,
      focus: [focusWhileUp, focusOnceDown],
      saved,
      given: page.given.map((command) => ({
        type: fieldOf(command, "type"),
        steps: flowGiven(command).data?.steps.map(
          ({ id, on }) => `${id}${on ? "" : " (off)"}`
        ),
      })),
      back: {
        interviews: step("Interviews").on,
        saveOff: named("button", "Save flow")?.hasAttribute("disabled"),
      },
    }).toStrictEqual({
      atFirst: { saveOff: true, full: "true", opens: true },
      none: { opens: true, held: true },
      setupOnly: { held: false, howThisWorks: false, draft: true },
      cantWork: { said: true, saveOff: true },
      moved: before.toSpliced(at, 1).toSpliced(at - 1, 0, "Move Team leads"),
      // The handle keeps the focus through the move.
      focus: ["Move Team leads", "Move Team leads"],
      saved: { keeps: true, leads: true, order: moved },
      given: [
        {
          type: "onboarding.flow",
          steps: [
            "welcome",
            "ai",
            "company",
            "sources",
            "leads",
            "documents",
            "interviews (off)",
            "about (off)",
          ],
        },
        { type: "onboarding.flow", steps: undefined },
      ],
      back: { interviews: true, saveOff: true },
    });
  });

  it("sets that its Grasp opens only on Grasp's go, keeps that through a preset, and saves it in the one command", async () => {
    const page = await openFlow();
    await until(() => named("button", "When Grasp approves") !== undefined);
    await press(named("button", "When Grasp approves"));
    const chosen = {
      go: named("button", "When Grasp approves")?.getAttribute("aria-pressed"),
      says: says("Grasp opens only when Grasp staff approve it."),
      // Still the whole onboarding, however it opens.
      full: named("button", "Full")?.getAttribute("aria-pressed"),
    };
    await press(named("button", "Short"));
    const short = {
      go: named("button", "When Grasp approves")?.getAttribute("aria-pressed"),
      short: named("button", "Short")?.getAttribute("aria-pressed"),
    };
    await press(named("button", "Save flow"));
    await press(named("button", "No onboarding"));
    const none = {
      off: outOfUse(named("button", "When Grasp approves")),
      says: says("Grasp opens immediately"),
    };

    expect({
      chosen,
      short,
      given: page.given.map((command) => flowGiven(command).data?.opens),
      none,
    }).toStrictEqual({
      chosen: { go: "true", says: true, full: "true" },
      short: { go: "true", short: "true" },
      given: ["go"],
      none: { off: true, says: true },
    });
  });

  it("says so where its Grasp can't read the flow it keeps, fills in none, and saves the preset staff pick as one command", async () => {
    const page = await openFlow({ flow: null, changed: true });
    await until(() => named("button", "Short") !== undefined);
    const unreadable = "can’t be read, so its interviews stay closed";
    const atFirst = {
      said: says(unreadable),
      picked: named("button", "Full")?.getAttribute("aria-pressed") === "true",
      save: named("button", "Save flow") !== undefined,
      steps: step("Welcome").control !== null,
    };
    await press(named("button", "Short"));
    const drafted = {
      said: says(unreadable),
      short: named("button", "Short")?.getAttribute("aria-pressed"),
      saveOff: outOfUse(named("button", "Save flow")),
    };
    await press(named("button", "Save flow"));
    expect({
      atFirst,
      drafted,
      given: page.given.map((command) => flowGiven(command).data ?? null),
      saved: {
        said: says(unreadable),
        keeps: says("Saved in the organization’s Grasp."),
      },
    }).toStrictEqual({
      atFirst: { said: true, picked: false, save: false, steps: false },
      drafted: { said: true, short: "true", saveOff: false },
      given: [flowPresets.short],
      saved: { said: false, keeps: true },
    });
  });

  it("leaves nothing to choose of how its Grasp opens where none of the admin's steps is on, and says it opens at once", async () => {
    await openFlow();
    await until(() => named("button", "When Grasp approves") !== undefined);
    const before = outOfUse(named("button", "When Grasp approves"));
    for (const name of [
      "Interviews",
      "Team leads",
      "How Grasp works",
      "Documents",
      "Document sources",
      "Who’s who",
      "AI setup",
      "Welcome",
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each switch waits for the one before
      await press(step(name).control);
    }

    expect({
      before,
      off: outOfUse(named("button", "When Grasp approves")),
      says: says(
        "No admin steps are enabled: everyone signs in directly to the platform."
      ),
      atOnce: says("Grasp opens immediately"),
    }).toStrictEqual({ before: false, off: true, says: true, atOnce: true });
  });
});
