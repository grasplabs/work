// @vitest-environment happy-dom
import {
  companyToolClasses,
  defaultToolClassAudiences,
} from "@grasp-os/shared/connect";
import type {
  CompanyToolClass,
  ToolClassAudience,
  ToolClassSetting,
} from "@grasp-os/shared/connect";
import { roleErrors } from "@grasp-os/shared/roles";
import type {
  PlaceAudience,
  StephenReach,
} from "@grasp-os/shared/stephen-reach";
import type { StephenWeek } from "@grasp-os/shared/stephen-requests";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { Route } from "../routes/_shell.settings.stephen.tsx";

// Settings › Stephen against core's connections API as the page reaches it
// over RPC (the boundary from the web app), faked: it keeps what an admin
// changes and answers the page's next read with it, so what the page shows
// after a change is what core holds.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const sales = { teamId: "team-sales", name: "Sales" };
const support = { teamId: "team-support", name: "Support" };

/** Core's settings, kept as an admin changes them, and each change asked. */
const fakeConnections = () => {
  const asked: unknown[][] = [];
  let reach: StephenReach = {
    on: true,
    audience: { who: "everyone" },
    changedBy: null,
    changedAt: null,
    places: [
      {
        place: "teams",
        audience: { who: "asStephen" },
        acts: true,
        changedBy: null,
        changedAt: null,
      },
    ],
    apps: [{ app: "microsoft" }],
    teams: [sales, support],
  };
  const classes = new Map<CompanyToolClass, ToolClassAudience>(
    companyToolClasses.map((toolClass) => [
      toolClass,
      defaultToolClassAudiences[toolClass],
    ])
  );
  const connections = {
    stephenReach: async (): Promise<StephenReach> => {
      await Promise.resolve();
      return reach;
    },
    toolClasses: async (): Promise<ToolClassSetting[]> => {
      await Promise.resolve();
      return [...classes].map(([toolClass, audience]) => ({
        toolClass,
        audience,
        changedBy: null,
        changedAt: null,
      }));
    },
    setStephenReach: async (on: boolean, audience: ToolClassAudience) => {
      await Promise.resolve();
      asked.push(["reach", on, audience]);
      reach = { ...reach, on, audience };
    },
    setStephenPlace: async (
      place: string,
      audience: PlaceAudience,
      acts: boolean
    ) => {
      await Promise.resolve();
      asked.push(["place", place, audience, acts]);
      reach = {
        ...reach,
        places: reach.places.map((one) =>
          one.place === place ? { ...one, audience, acts } : one
        ),
      };
    },
    setToolClass: async (
      toolClass: CompanyToolClass,
      audience: ToolClassAudience
    ) => {
      await Promise.resolve();
      asked.push(["class", toolClass, audience]);
      classes.set(toolClass, audience);
    },
  };
  return { connections, asked };
};

let root: Root | undefined;

/** Read through the admin route. Either optional read can fail on its own. */
const shown = async (
  connections: ReturnType<typeof fakeConnections>["connections"],
  week: StephenWeek | null = null,
  workflows: { id: string; name: string }[] | null = []
): Promise<void> => {
  const session = {
    connections,
    stephenRequests: {
      week: async () => {
        await Promise.resolve();
        if (week === null) {
          throw new Error("Usage unavailable.");
        }
        return week;
      },
    },
    workflowResources: {
      askableWorkflows: async () => {
        await Promise.resolve();
        if (workflows === null) {
          throw new Error("Workflows unavailable.");
        }
        return workflows;
      },
    },
  };
  const core = {
    withSession: async <T,>(
      action: (api: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  const top = createRootRoute();
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: { role: "admin" } }),
  });
  const pageAt = {
    id: "/settings/stephen",
    path: "/settings/stephen",
    getParentRoute: () => shell,
  };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const page = Route.update(pageAt as Parameters<typeof Route.update>[0]);
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([page])]),
    history: createMemoryHistory({ initialEntries: ["/settings/stephen"] }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
};

/** Lets every pending promise and render settle. */
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

const press = async (element: HTMLElement) => {
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
};

/** What an element says, without what is hidden from a screen reader. */
const wordsOf = (element: Element): string => {
  const copy = element.cloneNode(true);
  if (!(copy instanceof Element)) {
    return "";
  }
  for (const hidden of copy.querySelectorAll("[aria-hidden='true']")) {
    hidden.remove();
  }
  return copy.textContent.trim();
};

/** The choice labelled `label`: the control that opens its list. */
const choice = (label: string): HTMLElement => {
  const found = document.querySelector(
    `[role="combobox"][aria-label="${label}"]`
  );
  if (!(found instanceof HTMLElement)) {
    throw new TypeError(`No choice ${label}`);
  }
  return found;
};

/** Chooses the option named `name` in `control`, as a person does: opens its list, presses it. */
const choose = async (control: HTMLElement, name: string) => {
  await press(control);
  const list = document.querySelector(
    `[id="${control.getAttribute("aria-controls") ?? ""}"]`
  );
  const option = [
    ...(list ?? document).querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((each) => wordsOf(each) === name);
  if (option === undefined) {
    throw new TypeError(`No option ${name}`);
  }
  await press(option);
};

/** Ticks the team named `team` among those for `label`. */
const tick = async (label: string, team: string) => {
  const list = document.querySelector(`ul[aria-label="Teams for ${label}"]`);
  const box = [...(list?.querySelectorAll("li") ?? [])]
    .find((each) => wordsOf(each) === team)
    ?.querySelector('[role="checkbox"]');
  if (!(box instanceof HTMLElement)) {
    throw new TypeError(`No team ${team} for ${label}`);
  }
  await press(box);
};

/** An element's name: its label, the words that label it, or the label around it. */
const nameOf = (element: Element): string | undefined => {
  const labelledBy = element.getAttribute("aria-labelledby");
  const by =
    labelledBy === null ? null : document.querySelector(`[id="${labelledBy}"]`);
  return (
    element.getAttribute("aria-label") ??
    (by === null ? undefined : wordsOf(by)) ??
    element.closest("label")?.textContent.trim()
  );
};

/** The switch named `name`. */
const toggle = (name: string): HTMLElement => {
  const found = [...document.querySelectorAll('[role="switch"]')].find(
    (each) => nameOf(each) === name
  );
  if (!(found instanceof HTMLElement)) {
    throw new TypeError(`No switch ${name}`);
  }
  return found;
};

/** The button named `name`. */
const button = (name: string): HTMLElement => {
  const found = [...document.querySelectorAll("button")].find(
    (each) =>
      each.getAttribute("aria-label") === name ||
      each.textContent?.trim().startsWith(name)
  );
  if (!(found instanceof HTMLElement)) {
    throw new TypeError(`No button ${name}`);
  }
  return found;
};

/** His week, as core reads it, with `packs` and nothing else. */
const weekOf = (packs: StephenWeek["packs"]): StephenWeek => ({
  asked: 0,
  reach: 0,
  weeks: [],
  answeredShare: null,
  answered: 0,
  questions: 0,
  unanswered: [],
  packs,
});

/** What the Apps list says on `week`, the page then taken down. */
const appsSaid = async (week: StephenWeek | null): Promise<string> => {
  await shown(fakeConnections().connections, week, null);
  const apps = document.querySelector('[aria-label="Apps"]');
  const said = apps === null ? "" : wordsOf(apps);
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.innerHTML = "";
  return said;
};

describe("Settings › Stephen", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("shows the refusal when core no longer allows the admin to read his settings", async () => {
    const { connections } = fakeConnections();
    connections.stephenReach = async () => {
      await Promise.resolve();
      throw roleErrors.create("role.forbidden");
    };
    await shown(connections);
    expect(document.body.textContent).toContain(
      "You don't have permission to do this."
    );
  });

  it("shows his places and links to workflows even when usage is unavailable", async () => {
    await shown(fakeConnections().connections, null, [
      { id: "invoices", name: "Check invoices" },
    ]);
    expect(document.querySelector("[role=note]")?.textContent).toBe(
      "Grasp uses these in every chat and Teams."
    );
    expect(document.body.textContent).toContain("Where people reach him");
    expect(document.body.textContent).toContain("Grasp's chat");
    expect(
      document.querySelector('a[href="/workflows/invoices"]')?.textContent
    ).toBe("Check invoices");
  });

  it("shows a refused Teams change only inside the open sheet", async () => {
    const { connections } = fakeConnections();
    connections.setStephenPlace = async () => {
      await Promise.resolve();
      throw new Error("Cannot change Teams.");
    };
    await shown(connections);
    await press(button("Microsoft Teams"));
    await choose(choice("Who reaches him in Microsoft Teams"), "Nobody yet");
    expect(
      document.querySelector("[data-slot=sheet-body]")?.textContent
    ).toContain("Cannot change Teams.");
    expect(
      document.body.textContent.split("Cannot change Teams.")
    ).toHaveLength(2);
  });

  it("disables changes while saving and shows a refusal on the page", async () => {
    const { connections } = fakeConnections();
    const save = Promise.withResolvers<never>();
    connections.setStephenReach = async () => {
      await save.promise;
    };
    await shown(connections);
    await choose(choice("Who can talk to him"), "Nobody yet");
    const disabled = ":disabled, [aria-disabled=true]";
    const pending = toggle("Stephen outside Grasp").matches(disabled);
    await act(async () => {
      save.reject(new Error("Could not change access."));
      await Promise.resolve();
    });
    expect(pending).toBeTruthy();
    expect(document.querySelector("[role=alert]")?.textContent).toContain(
      "Could not change access."
    );
    expect(toggle("Stephen outside Grasp").matches(disabled)).toBeFalsy();
  });

  it("lets an admin say who can talk to him, pause him after asking, and narrow who reaches him in Teams and whether he acts there", async () => {
    const { connections, asked } = fakeConnections();
    await shown(connections);

    await choose(choice("Who can talk to him"), "Chosen teams");
    // Nothing is saved until a team is chosen.
    const beforeTeam = [...asked];
    await tick("Who can talk to him", "Sales");
    await tick("Who can talk to him", "Support");
    // Teams' panel, opened from its row.
    await press(button("Microsoft Teams"));
    await choose(choice("Who reaches him in Microsoft Teams"), "Nobody yet");
    await press(toggle("Does things for people in Microsoft Teams"));
    // Pausing him asks first.
    await press(toggle("Stephen outside Grasp"));
    const beforePause = asked.length;
    await press(button("Pause"));

    expect({ beforeTeam, beforePause, asked }).toStrictEqual({
      beforeTeam: [],
      beforePause: 4,
      asked: [
        ["reach", true, { who: "teams", teams: [sales.teamId] }],
        [
          "reach",
          true,
          { who: "teams", teams: [sales.teamId, support.teamId] },
        ],
        ["place", "teams", { who: "nobody" }, true],
        ["place", "teams", { who: "nobody" }, false],
        [
          "reach",
          false,
          { who: "teams", teams: [sales.teamId, support.teamId] },
        ],
      ],
    });
    // What the page shows is what core now holds.
    expect({
      who: wordsOf(choice("Who can talk to him")),
      teams: wordsOf(choice("Who reaches him in Microsoft Teams")),
      on: toggle("Stephen outside Grasp").getAttribute("aria-checked"),
    }).toStrictEqual({ who: "Chosen teams", teams: "Nobody yet", on: "false" });
  });

  it("says how his actions in each app went from chat apps, an app fewer than five people used there as such, and nothing where his week couldn't be read", async () => {
    expect({
      unread: await appsSaid(null),
      fewPeople: await appsSaid(weekOf([])),
      counted: await appsSaid(
        weekOf([{ pack: "microsoft", done: 12, failed: 1 }])
      ),
    }).toStrictEqual({
      unread: "Microsoft 365",
      fewPeople:
        "Microsoft 365 · Fewer than 5 people used it in chat apps · 30 days",
      counted: "Microsoft 365 · 12 done · 1 failed · 30 days",
    });
  });

  it("lets an admin turn a kind of action on or off for the whole company, never for some teams, and narrows nothing per app", async () => {
    const { connections, asked } = fakeConnections();
    await shown(connections);
    await press(choice("Reach others"));
    const offered = [...document.querySelectorAll('[role="option"]')].map(
      (each) => wordsOf(each)
    );
    await press(choice("Reach others"));

    await choose(choice("Reach others"), "Everyone");
    await choose(choice("Change their own"), "Nobody yet");

    expect({
      offered,
      asked,
      // Its row says how it went; nothing opens to narrow it.
      appOpens: document.querySelector(
        '[aria-label="Apps"] [data-slot="item"][role="button"], [aria-label="Apps"] button'
      ),
    }).toStrictEqual({
      offered: ["Everyone", "Nobody yet"],
      asked: [
        ["class", "reach-others", { who: "everyone" }],
        ["class", "change-own", { who: "nobody" }],
      ],
      appOpens: null,
    });
  });
});
