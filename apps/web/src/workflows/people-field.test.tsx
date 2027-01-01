// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import { loadExpressionParser } from "./expression-reads.ts";
import type { ShownData } from "./insert-data.tsx";
import { askedIn, PeopleField } from "./people-field.tsx";
import { stepDataAt } from "./step-data.ts";

// Who decides a step while their names can't be read: whoever is chosen
// stays chosen and roles can still be picked, and Try again brings the names.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const act$ = async (run: () => void): Promise<void> => {
  await act(async () => {
    run();
    for (let turn = 0; turn < 20; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one turn after another
      await Promise.resolve();
    }
  });
};

const press = async (name: string): Promise<void> => {
  const button = [...document.querySelectorAll("button")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent) === name
  );
  if (button === undefined) {
    throw new Error(`No button ${name}`);
  }
  await act$(() => {
    button.focus();
    if (button.getAttribute("aria-haspopup") === "menu") {
      button.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
      );
    } else {
      button.click();
    }
  });
};

const pick = async (name: string): Promise<void> => {
  const option = [
    ...document.querySelectorAll<HTMLElement>(
      "[role='option'], [role='menuitem']"
    ),
  ].find((each) => each.textContent.trim() === name);
  if (option === undefined) {
    throw new Error(`No choice ${name}`);
  }
  await act$(() => {
    option.click();
  });
};

/** Those the field shows as chosen, in order. */
/** What the info mark beside who decides says of who may answer, as a screen reader hears it. */
const whoMay = (): string => {
  const mark = document.querySelector(
    "button[aria-label='More about Who decides']"
  );
  const ids = mark?.getAttribute("aria-describedby")?.split(" ") ?? [];
  return ids
    .map((id) => document.querySelector(`[id="${id}"]`)?.textContent ?? "")
    .join(" ");
};

const chosen = (): string[] =>
  [...document.querySelectorAll("ul[aria-label='Who decides'] > li")].map(
    (each) => each.textContent.trim()
  );

/** What a step may read of a run that starts with two people, one of whom may be left out. */
const startData = stepDataAt(
  JSON.stringify({
    args: {
      kind: "object",
      fields: {
        approver: { kind: "person" },
        backup: { kind: "person", optional: true },
        reviewer: { kind: "string" },
      },
    },
    steps: [{ id: "approve", type: "decide" }],
  }),
  "approve"
);

/** Who `expression`, the whole of a step's recipients, asks. */
const listed = (expression: string) =>
  askedIn({ $expr: expression }, startData);

const failed = "Grasp couldn't read people's names just now.";

/** The field with `first` chosen, on a core whose first `failures` reads of the names fail. */
const opened = async (
  first: readonly unknown[],
  failures: number,
  data: readonly ShownData[] = []
) => {
  const saved: (readonly unknown[])[] = [];
  const reads: string[] = [];
  const session = {
    workflowResources: {
      members: {
        candidates: async (workflow: string) => {
          reads.push(workflow);
          return reads.length <= failures
            ? await Promise.reject(new Error("Not just now."))
            : await Promise.resolve({
                people: [{ id: "u_eva", name: "Eva Jansen" }],
                teams: [{ id: "t_fin", name: "Finance" }],
              });
        },
      },
    },
  };
  const Page = () => {
    const [asked, setAsked] = useState(first);
    return (
      <PeopleField
        asked={asked}
        data={data}
        label="Who decides"
        locked={false}
        onAsked={(next) => {
          saved.push(next);
          setAsked(next);
        }}
        workflow="wf_1"
      />
    );
  };
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: Page }),
    context: {
      core: {
        withSession: async (action: (given: unknown) => Promise<unknown>) =>
          await action(session),
      },
    },
  });
  await act$(() => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
  });
  return { saved, reads };
};

describe("who decides a step", () => {
  beforeAll(async () => {
    await loadExpressionParser();
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("keeps everyone chosen and offers roles while names can't be read, and names them once Try again brings them", async () => {
    const { saved, reads } = await opened(
      ["person:u_eva", "team:t_fin", "person:u_gone"],
      2
    );
    const unnamed = chosen();
    await press("Try again");
    const still = document.body.textContent.includes(failed);
    await press("Add someone");
    await pick("Everyone with the Admin role");
    await press("Try again");

    expect(unnamed).toStrictEqual([
      "Someone whose name isn't shown here",
      "A team whose name isn't shown here",
      "Someone whose name isn't shown here",
    ]);
    expect(chosen()).toStrictEqual([
      "Eva Jansen",
      "Finance",
      "Someone whose name isn't shown here",
      "Everyone with the Admin role",
    ]);
    // Only the pick changed who is asked, never a read.
    expect({ saved, reads }).toStrictEqual({
      saved: [["person:u_eva", "team:t_fin", "person:u_gone", "role:admin"]],
      reads: ["wf_1", "wf_1", "wf_1"],
    });
    // Try again went with the last of them: focus stays in the field.
    expect({
      still,
      now: document.body.textContent.includes(failed),
      focused: document.activeElement
        ?.querySelector("ul")
        ?.getAttribute("aria-label"),
    }).toStrictEqual({ still: true, now: false, focused: "Who decides" });
  });

  it("leaves focus alone as it opens, and offers no Try again where the names came", async () => {
    const { reads } = await opened(["person:u_eva"], 0);

    expect(chosen()).toStrictEqual(["Eva Jansen"]);
    expect(document.activeElement).toBe(document.body);
    expect(document.body.textContent).not.toContain("Try again");
    expect(reads).toStrictEqual(["wf_1"]);
  });

  it("takes an expression that only lists people for the list it is, and leaves any other to be shown as the formula it is", () => {
    const approver = { $expr: "args.approver" };
    const asked = [approver, "team:t_fin"];

    expect([
      askedIn(asked, startData),
      askedIn(undefined, startData),
      listed("[args.approver]"),
      listed("[ (args.approver), 'role:admin' /* or an admin */ ]"),
    ]).toStrictEqual([asked, [], [approver], [approver, "role:admin"]]);
    expect([
      listed("[]"),
      listed("args.approver"),
      listed('["person:" + args.reviewer]'),
      listed("[args.approver, args.reviewer]"),
      listed("[args.approver, 'ada@acme.test']"),
      listed("[args.approver, ...args.others]"),
      listed("args.urgent ? [args.approver] : ['role:admin']"),
      listed("[args.approver,"),
    ]).toStrictEqual(Array.from({ length: 8 }));
  });

  it("names a person the run starts with, keeps them as others are added, and offers only one who is always there", async () => {
    const data = startData.map((each): ShownData => ({
      ...each,
      label: each.name === "approver" ? "Approver" : "Backup",
      from: "Starting information",
      group: "Starting information",
      token: each.expression,
    }));
    const { saved } = await opened([], 0, data);
    await press("From the run");
    const offered = document.body.textContent;
    await pick("Approver");
    const alone = [
      whoMay(),
      document.body.textContent.includes("From the run"),
    ];
    const before = chosen();
    await press("Add someone");
    await pick("Finance");

    expect(offered).not.toContain("Backup");
    expect(before).toStrictEqual(["Approver · Starting information"]);
    // The only one asked may be the one who can't answer, and is offered once;
    // of several, nobody waits for all of them: said beside who decides.
    expect([
      alone,
      [whoMay(), document.body.textContent.includes("From the run")],
    ]).toStrictEqual([
      ["They can't answer their own request.", false],
      [
        "The first answer counts. People can't answer their own request.",
        false,
      ],
    ]);
    expect(saved).toStrictEqual([
      [{ $expr: "args.approver" }],
      [{ $expr: "args.approver" }, "team:t_fin"],
    ]);
  });
});
