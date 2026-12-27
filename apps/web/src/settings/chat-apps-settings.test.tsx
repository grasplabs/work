import { roleErrors } from "@grasp-os/shared/roles";
import type {
  PlaceAudience,
  StephenReach,
} from "@grasp-os/shared/stephen-reach";
import type { StephenWeek } from "@grasp-os/shared/stephen-requests";
// @vitest-environment happy-dom
import type { ToolClassAudience } from "@grasp-os/shared/tool-classes";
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

import { Route } from "../routes/_shell.settings.chat-apps.tsx";

// Settings › Chat apps against core's connections API as the page reaches it
// over RPC (the boundary from the web app), faked: it keeps what an admin
// changes and answers the page's next read with it, so what the page shows
// after a change is what core holds.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const sales = { teamId: "team-sales", name: "Sales" };
const support = { teamId: "team-support", name: "Support" };

/** Core's settings, kept as an admin changes them, and each change asked. */
const fakeConnections = (given: Partial<StephenReach> = {}) => {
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
    teams: [sales, support],
    ...given,
  };
  const connections = {
    stephenReach: async (): Promise<StephenReach> => {
      await Promise.resolve();
      return reach;
    },
    // What a change leaves out stays as it is, and one that gives nothing
    // adds the place as it comes, as core has it.
    setStephenReach: async (
      on: boolean | undefined,
      audience: ToolClassAudience | undefined
    ) => {
      await Promise.resolve();
      asked.push(["reach", on, audience]);
      reach = {
        ...reach,
        on: on ?? reach.on,
        audience: audience ?? reach.audience,
      };
    },
    setStephenPlace: async (
      place: string,
      audience: PlaceAudience | undefined,
      acts: boolean | undefined
    ) => {
      await Promise.resolve();
      asked.push(["place", place, audience, acts]);
      const before = reach.places.find((one) => one.place === place);
      reach = {
        ...reach,
        places: [
          ...reach.places.filter((one) => one !== before),
          {
            place,
            audience: audience ?? before?.audience ?? { who: "asStephen" },
            acts: acts ?? before?.acts ?? true,
            changedBy: null,
            changedAt: null,
          },
        ],
      };
    },
  };
  return { connections, asked };
};

let root: Root | undefined;

/** Read through the admin route. His week can fail on its own. */
const shown = async (
  connections: ReturnType<typeof fakeConnections>["connections"],
  week: StephenWeek | null = null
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
    id: "/settings/chat-apps",
    path: "/settings/chat-apps",
    getParentRoute: () => shell,
  };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const page = Route.update(pageAt as Parameters<typeof Route.update>[0]);
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([page])]),
    history: createMemoryHistory({ initialEntries: ["/settings/chat-apps"] }),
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

/** What each place's row says. */
const places = (): string[] =>
  [...document.querySelectorAll('[data-slot="item"]')].map((each) =>
    wordsOf(each)
  );

describe("Settings › Chat apps", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("shows the refusal when core no longer allows the admin to read the settings", async () => {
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

  it("shows where people reach Stephen, and nothing of his week while it is unread or nobody asked", async () => {
    await shown(fakeConnections().connections);
    const unread = wordsOf(document.body);
    act(() => {
      root?.unmount();
    });
    document.body.innerHTML = "";
    await shown(fakeConnections().connections, {
      asked: 0,
      unanswered: [],
    });

    expect(unread).toContain("Where people can reach Stephen");
    expect(unread).toContain("Grasp chat");
    expect(unread).not.toContain("Asked Stephen this week");
    expect(wordsOf(document.body)).toBe(unread);
  });

  it("says how many asked him this week, and what he couldn't answer with who to ask", async () => {
    await shown(fakeConnections().connections, {
      asked: 6,
      unanswered: [
        {
          question: "leave",
          wording: "How do I request leave?",
          people: 5,
          role: "HR adviser",
        },
        {
          question: "parking",
          wording: "Where can I park?",
          people: 5,
          role: null,
        },
        { question: "wifi", wording: "Which wifi?", people: 5, role: null },
      ],
    });
    const said = wordsOf(document.body);
    expect(said).toContain("Asked Stephen this week6 people");
    expect(said).toContain("How do I request leave?5 people asked");
    expect(
      [...document.querySelectorAll("button")]
        .map((each) => nameOf(each))
        .filter((name) => name?.startsWith("Ask") === true)
    ).toStrictEqual([
      "Ask the HR adviser: How do I request leave?",
      "Ask: Where can I park?",
      "Ask: Which wifi?",
    ]);
  });

  it("shows a refused Teams change only inside the open sheet, its choice back as it was", async () => {
    const { connections } = fakeConnections();
    connections.setStephenPlace = async () => {
      await Promise.resolve();
      throw new Error("Cannot change Teams.");
    };
    await shown(connections);
    await press(button("Manage Microsoft Teams"));
    const who = "Who can talk to Stephen here";
    await choose(choice(who), "Nobody");
    expect(
      document.querySelector("[data-slot=sheet-body]")?.textContent
    ).toContain("Cannot change Teams.");
    expect(
      document.body.textContent.split("Cannot change Teams.")
    ).toHaveLength(2);
    expect(wordsOf(choice(who))).toBe("Same as all chat apps");
  });

  it("turns a switch at once, holds every control while it saves, and turns it back with why when it is refused", async () => {
    const { connections } = fakeConnections();
    const save = Promise.withResolvers<never>();
    connections.setStephenReach = async () => {
      await save.promise;
    };
    await shown(connections);
    const stands = () => {
      const answer = toggle("Answer in chat apps");
      return {
        on: answer.getAttribute("aria-checked"),
        // Held without `disabled`, which would take the focus off it.
        held: answer.matches("[aria-readonly=true]:not(:disabled)"),
        why: document.querySelector("[role=alert]")?.textContent,
      };
    };
    await press(toggle("Answer in chat apps"));
    await press(button("Pause"));
    const saving = stands();
    await act(async () => {
      save.reject(new Error("Could not change access."));
      await Promise.resolve();
    });
    await settled();

    expect({ saving, refused: stands() }).toStrictEqual({
      saving: { on: "false", held: true, why: undefined },
      refused: { on: "true", held: false, why: "Could not change access." },
    });
  });

  it("adds a chat app as it comes, and says what is narrower in a place only while Stephen answers there", async () => {
    const { connections, asked } = fakeConnections({
      places: [
        {
          place: "teams",
          audience: { who: "asStephen" },
          acts: false,
          changedBy: null,
          changedAt: null,
        },
      ],
    });
    await shown(connections);
    await press(button("Add chat app"));
    const slack = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((each) => wordsOf(each) === "Slack");
    if (slack === undefined) {
      throw new TypeError("No Slack in the menu");
    }
    await press(slack);
    const answering = places();
    await press(toggle("Answer in chat apps"));
    await press(button("Pause"));

    expect({ asked, answering, paused: places() }).toStrictEqual({
      asked: [
        ["place", "slack", undefined, undefined],
        ["reach", false, undefined],
      ],
      answering: [
        "Grasp chatAlways on for everyone with GraspOn",
        "Microsoft TeamsNo actionsOnManage",
        "SlackOnManage",
      ],
      paused: [
        "Grasp chatAlways on for everyone with GraspOn",
        "Microsoft TeamsOffManage",
        "SlackOffManage",
      ],
    });
  });

  it("offers and sends only teams the company has", async () => {
    const who = "Who can talk to Stephen";
    const offered = async () => {
      await press(choice(who));
      return [...document.querySelectorAll('[role="option"]')].map((each) =>
        wordsOf(each)
      );
    };
    await shown(fakeConnections({ teams: [] }).connections);
    const withoutTeams = await offered();
    act(() => {
      root?.unmount();
    });
    document.body.innerHTML = "";
    // Sales and a team that was deleted since.
    const { connections, asked } = fakeConnections({
      audience: { who: "teams", teams: [sales.teamId, "team-gone"] },
    });
    await shown(connections);
    await tick(who, "Support");

    expect({ withoutTeams, asked }).toStrictEqual({
      withoutTeams: ["Everyone", "Nobody"],
      asked: [
        [
          "reach",
          undefined,
          { who: "teams", teams: [sales.teamId, support.teamId] },
        ],
      ],
    });
  });

  it("drops teams nobody ticked as the switch above turns the place off, and doesn't bring them back as it turns on", async () => {
    const { connections, asked } = fakeConnections();
    await shown(connections);
    await press(button("Manage Microsoft Teams"));
    const who = "Who can talk to Stephen here";
    const stands = () => ({
      who: wordsOf(choice(who)),
      teams:
        document.querySelector(`ul[aria-label="Teams for ${who}"]`) !== null,
    });
    await choose(choice(who), "Selected teams");
    const choosing = stands();
    await press(toggle("Answer in Microsoft Teams"));
    const off = stands();
    await press(toggle("Answer in Microsoft Teams"));

    expect({ choosing, off, on: stands(), asked }).toStrictEqual({
      choosing: { who: "Selected teams", teams: true },
      off: { who: "Nobody", teams: false },
      on: { who: "Same as all chat apps", teams: false },
      asked: [
        ["place", "teams", { who: "nobody" }, undefined],
        ["place", "teams", { who: "asStephen" }, undefined],
      ],
    });
  });

  it("lets an admin say who can talk to him, pause him after asking, and narrow who can and whether he acts in Teams, each saved alone", async () => {
    const { connections, asked } = fakeConnections();
    await shown(connections);

    await choose(choice("Who can talk to Stephen"), "Selected teams");
    // Nothing is saved until a team is chosen.
    const beforeTeam = [...asked];
    await tick("Who can talk to Stephen", "Sales");
    await tick("Who can talk to Stephen", "Support");
    await press(button("Manage Microsoft Teams"));
    await choose(choice("Who can talk to Stephen here"), "Nobody");
    await press(toggle("Allow actions here"));
    // Pausing him asks first.
    await press(toggle("Answer in chat apps"));
    const beforePause = asked.length;
    await press(button("Pause"));

    expect({ beforeTeam, beforePause, asked }).toStrictEqual({
      beforeTeam: [],
      beforePause: 4,
      asked: [
        ["reach", undefined, { who: "teams", teams: [sales.teamId] }],
        [
          "reach",
          undefined,
          { who: "teams", teams: [sales.teamId, support.teamId] },
        ],
        ["place", "teams", { who: "nobody" }, undefined],
        ["place", "teams", undefined, false],
        ["reach", false, undefined],
      ],
    });
    // What the page shows is what core now holds.
    expect({
      who: wordsOf(choice("Who can talk to Stephen")),
      teams: wordsOf(choice("Who can talk to Stephen here")),
      on: toggle("Answer in chat apps").getAttribute("aria-checked"),
      inTeams: toggle("Answer in Microsoft Teams").getAttribute("aria-checked"),
      sheet: document.querySelector("[data-slot=sheet-description]")
        ?.textContent,
    }).toStrictEqual({
      who: "Selected teams",
      teams: "Nobody",
      on: "false",
      inTeams: "false",
      sheet: "Stephen answers nobody in any chat app now.",
    });
  });
});
