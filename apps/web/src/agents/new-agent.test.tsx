// @vitest-environment happy-dom
import { faceFrom } from "@grasp-os/shared/agents";
import type {
  Agent,
  AgentInput,
  AgentWake,
  AgentWakeInput,
} from "@grasp-os/shared/agents";
import type {
  CompanyToolClass,
  ListedConnection,
  OfferedCatalog,
} from "@grasp-os/shared/connect";
import type { InstructionFileRef } from "@grasp-os/shared/instruction-files";
import type { AppClassAudience } from "@grasp-os/shared/stephen-reach";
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
import {
  afterEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";

import { InFrame } from "../frame/in-frame.ts";
import type { Loaded } from "../load-from-core.tsx";
import { Route as NewAgentRoute } from "../routes/_shell.agents.new.tsx";
import { pickSetupConnectors } from "./new-agent-connectors.ts";
import type { SetupConnector } from "./new-agent-connectors.ts";
import { selectablePalettes } from "./new-agent-stage.tsx";
import { NewAgent } from "./new-agent.tsx";
import type { NewAgentData, StageTimes } from "./new-agent.tsx";
import { faceOf, orbColours } from "./orb/palette.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

await NewAgentRoute.options.component?.preload?.();

type Entry = OfferedCatalog["entries"][number];

const catalogEntry = (
  id: string,
  name: string,
  change: Partial<Entry> = {}
): Entry => ({
  source: "native",
  id,
  name,
  categories: ["Email and calendar"],
  group: "Email and calendar",
  description: null,
  auth: "managed",
  logo: null,
  toolCount: 5,
  offered: true,
  ...change,
});

const liveConnection = (
  id: string,
  provider: string,
  name: string,
  status: ListedConnection["status"] = "active"
): ListedConnection => ({
  id,
  source: "native",
  provider,
  name,
  scope: "shared",
  status,
  accountName: null,
  connectedBy: "user-anna",
  connectedByName: "Anna de Vries",
  ownerUserId: null,
  createdAt: "2026-11-01T09:00:00.000Z",
});

const sampleConnectors: SetupConnector[] = [
  {
    key: "native:gmail",
    id: "gmail",
    name: "Gmail",
    logo: null,
    connected: true,
  },
  {
    key: "native:google-calendar",
    id: "google-calendar",
    name: "Google Calendar",
    logo: null,
    connected: true,
  },
  {
    key: "native:microsoft",
    id: "microsoft",
    name: "Microsoft 365",
    logo: null,
    connected: true,
  },
  {
    key: "native:notion",
    id: "notion",
    name: "Notion",
    logo: null,
    connected: false,
  },
  {
    key: "native:linear",
    id: "linear",
    name: "Linear",
    logo: null,
    connected: false,
  },
  {
    key: "native:sentry",
    id: "sentry",
    name: "Sentry",
    logo: null,
    connected: false,
  },
];

type RecordedCall = unknown[];

interface FakeSetupCore {
  calls: RecordedCall[];
  failToolClassOnce: boolean;
  holdMake: PromiseWithResolvers<boolean> | undefined;
  core: {
    connected: boolean;
    onConnected: () => () => void;
    withSession: <T>(action: (session: unknown) => Promise<T>) => Promise<T>;
  };
}

const makeFakeCore = (): FakeSetupCore => {
  const calls: RecordedCall[] = [];
  let nextId = 1;
  const state: FakeSetupCore = {
    calls,
    failToolClassOnce: false,
    holdMake: undefined,
    core: {
      connected: true,
      onConnected: () => () => {},
      withSession: async (action) =>
        await action({
          connections: {
            makeAgent: async (input: AgentInput): Promise<Agent> => {
              if (state.holdMake !== undefined) {
                await state.holdMake.promise;
              }
              const id = `agent-${nextId}`;
              nextId += 1;
              calls.push(["make", input]);
              return {
                id,
                name: input.name.trim(),
                job: input.job.trim(),
                face: faceFrom(input.face) ?? "orb-meadow",
                model: input.model ?? null,
                modelRole: input.modelRole,
                state: "on",
                ownerId: null,
                offeredAt: null,
                madeBy: "user-anna",
                changedBy: null,
                changedAt: null,
              };
            },
            makeOwnAgent: async (input: AgentInput): Promise<Agent> => {
              await Promise.resolve();
              const id = `own-${nextId}`;
              nextId += 1;
              calls.push(["makeOwn", input]);
              return {
                id,
                name: input.name.trim(),
                job: input.job.trim(),
                face: faceFrom(input.face) ?? "orb-meadow",
                model: input.model ?? null,
                modelRole: input.modelRole,
                state: "on",
                ownerId: "user-anna",
                offeredAt: null,
                madeBy: "user-anna",
                changedBy: null,
                changedAt: null,
              };
            },
            deleteAgent: async (agentId: string): Promise<void> => {
              await Promise.resolve();
              calls.push(["delete", agentId]);
            },
            setAgentReach: async (
              agentId: string,
              on: boolean,
              audience: unknown
            ): Promise<void> => {
              await Promise.resolve();
              calls.push(["reach", agentId, on, audience]);
            },
            setAgentToolClass: async (
              agentId: string,
              toolClass: CompanyToolClass,
              audience: AppClassAudience
            ): Promise<void> => {
              await Promise.resolve();
              calls.push(["toolClass", agentId, toolClass, audience]);
              if (state.failToolClassOnce) {
                state.failToolClassOnce = false;
                throw new Error("Could not grant tool access.");
              }
            },
            makeAgentWake: async (
              agentId: string,
              input: AgentWakeInput
            ): Promise<AgentWake> => {
              await Promise.resolve();
              calls.push(["wake", agentId, input]);
              return {
                id: "wake-1",
                agentId,
                cron: input.cron,
                timeZone: "Europe/Amsterdam",
                personId: input.personId,
                opening: input.opening,
                state: "on",
                nextAt: "2026-11-16T08:00:00.000Z",
                lastAt: null,
                lastOutcome: null,
              };
            },
          },
          instructions: {
            save: async (saved: { file: InstructionFileRef; text: string }) => {
              await Promise.resolve();
              calls.push(["instructions", saved.file, saved.text]);
              return { version: 1 };
            },
          },
        }),
    },
  };
  return state;
};

let root: Root | undefined;

/** Flushes queued microtasks deterministically (safe under fake timers). */
const flushMicrotasks = async (rounds = 4): Promise<void> => {
  await act(async () => {
    let chain = Promise.resolve();
    for (let index = 0; index < rounds; index += 1) {
      chain = chain.then(async () => {
        await Promise.resolve();
      });
    }
    await chain;
  });
};

const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

const press = async (element: Element | null | undefined): Promise<void> => {
  if (!(element instanceof HTMLElement)) {
    throw new TypeError("Nothing to press");
  }
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
};

const setField = async (label: string, value: string): Promise<void> => {
  const input = [
    ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      "input, textarea"
    ),
  ].find((each) => {
    const labelled = each.getAttribute("aria-labelledby") ?? each.id;
    return (
      each.getAttribute("aria-label") === label ||
      document
        .querySelector(`label[for='${labelled}'], #${CSS.escape(labelled)}`)
        ?.textContent?.trim() === label
    );
  });
  if (input === undefined) {
    throw new TypeError(`No field ${label}`);
  }
  await act(async () => {
    const proto = Reflect.getPrototypeOf(input) ?? {};
    Reflect.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await settled();
};

const exactButton = (name: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].find(
    (each) =>
      each.textContent?.trim() === name && each.closest("[hidden]") === null
  );
  if (!(found instanceof HTMLButtonElement)) {
    throw new TypeError(`No button ${name}`);
  }
  return found;
};

const buttonStarting = (prefix: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].find(
    (each) =>
      each.textContent?.trim().startsWith(prefix) &&
      each.closest("[hidden]") === null
  );
  if (!(found instanceof HTMLButtonElement)) {
    throw new TypeError(`No button starting with ${prefix}`);
  }
  return found;
};

const switchNamed = (name: string): HTMLElement => {
  const found = document.querySelector<HTMLElement>(
    `[role='switch'][aria-label='${name}']`
  );
  if (found === null) {
    throw new TypeError(`No switch ${name}`);
  }
  return found;
};

/** The person asked their system for less motion, for this test. */
const reduceMotion = () => {
  const matchMedia = window.matchMedia.bind(window);
  const spy = vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const list = matchMedia(query);
    if (query.includes("prefers-reduced-motion: reduce")) {
      Object.defineProperty(list, "matches", { value: true });
    }
    return list;
  });
  onTestFinished(() => {
    spy.mockRestore();
  });
};

/** What is on the stage now. */
const onStage = () => ({
  phase: document.querySelector<HTMLElement>("[data-phase]")?.dataset.phase,
  heading: document.querySelector("h1")?.textContent,
});

/** Lets `ms` of fake time pass. */
const pass = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};

/** Every beat passes at once. */
const noTimes: StageTimes = { leave: 0, alone: 0, finale: 0 };

const goBack = async () => {
  await press(
    document.querySelector<HTMLButtonElement>("button[aria-label='Back']")
  );
};

const renderSetup = async ({
  fake,
  company = true,
  ownOn = true,
  taken = ["Stephen"],
  connectors = sampleConnectors,
  initialTemplate,
  times = noTimes,
}: {
  fake: FakeSetupCore;
  company?: boolean;
  ownOn?: boolean;
  taken?: readonly string[];
  connectors?: readonly SetupConnector[];
  initialTemplate?: string;
  times?: StageTimes;
}) => {
  const page: Promise<Loaded<NewAgentData>> = Promise.resolve({
    state: "ready",
    data: { taken, ownOn, connectors },
  });
  const rootRoute = createRootRoute();
  const setupRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/agents/new",
    component: () => (
      <NewAgent
        times={times}
        company={company}
        initialTemplate={initialTemplate}
        page={page}
        personId="user-anna"
      />
    ),
  });
  const agentsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/agents",
    component: () => <p>Agents index</p>,
  });
  const detailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/agents/$agent",
    component: () => <p>Agent detail</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([setupRoute, agentsRoute, detailRoute]),
    history: createMemoryHistory({ initialEntries: ["/agents/new"] }),
    context: { core: fake.core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <InFrame value>
          <RouterProvider router={router} />
        </InFrame>
      </I18nProvider>
    );
    await router.load();
  });
  await settled();
  return router;
};

describe("guided new agent onboarding stage", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("prioritizes healthy connected connectors before offered ones, keeps mixed active+needs_reauth connected, and excludes needs_reauth-only", () => {
    const entries = [
      catalogEntry("notion", "Notion"),
      catalogEntry("gmail", "Gmail"),
      catalogEntry("slack", "Slack"),
      catalogEntry("linear", "Linear"),
      catalogEntry("custom", "Custom App", { offered: false }),
      catalogEntry("hubspot", "HubSpot"),
      catalogEntry("github", "GitHub"),
    ];
    const connections = [
      liveConnection("c-1", "slack", "Slack", "active"),
      liveConnection("c-2", "slack", "Slack", "needs_reauth"),
      liveConnection("c-3", "hubspot", "HubSpot", "needs_reauth"),
    ];
    const picked = pickSetupConnectors(entries, connections);
    expect(
      picked.map(({ id, connected }) => ({ id, connected }))
    ).toStrictEqual([
      { id: "slack", connected: true },
      { id: "gmail", connected: false },
      { id: "notion", connected: false },
      { id: "linear", connected: false },
      { id: "hubspot", connected: false },
    ]);
  });

  it("loads the stage cleanly when one of catalog or connections list fails in the route loader", async () => {
    reduceMotion();
    const core = {
      connected: true,
      onConnected: () => () => {},
      withSession: async <T,>(action: (session: unknown) => Promise<T>) =>
        await action({
          connections: {
            ownAgents: async () => await Promise.resolve([]),
            agents: async () => await Promise.resolve([]),
            catalog: async () => {
              await Promise.resolve();
              throw new Error("Catalog temporarily unavailable");
            },
            list: async () =>
              await Promise.resolve([
                liveConnection("c-1", "gmail", "Gmail", "active"),
              ]),
          },
          orgSettings: {
            ownAgents: async () => await Promise.resolve({ on: true }),
          },
        }),
    };
    const rootRoute = createRootRoute();
    const at = {
      getParentRoute: () => rootRoute,
      path: "/agents/new",
      id: "/agents/new",
    };
    const create = NewAgentRoute.update({
      ...NewAgentRoute.options,
      ...at,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([create]),
      history: createMemoryHistory({ initialEntries: ["/agents/new"] }),
      context: {
        core,
        identity: { userId: "user-anna", role: "admin" },
      },
    });
    const host = document.createElement("div");
    document.body.append(host);
    await act(async () => {
      root = createRoot(host);
      root.render(
        <I18nProvider i18n={i18n}>
          <InFrame value>
            <RouterProvider router={router} />
          </InFrame>
        </I18nProvider>
      );
      await router.load();
    });
    await settled();
    await press(exactButton("Continue"));
    await setField("Name", "Resilient");
    await press(exactButton("Continue"));
    expect({
      heading: document.querySelector("h1")?.textContent,
      halo: [
        ...document.querySelectorAll<HTMLElement>(
          "[data-slot='connector-halo-badge']"
        ),
      ].map((el) => el.dataset.connector),
    }).toStrictEqual({
      heading: "Let Resilient stay ahead",
      halo: ["gmail"],
    });
  });

  it("walks through all 4 steps, updates Orb colour live, moves focus to each step heading, grants only toggled tool classes, and schedules a wake", async () => {
    const fake = makeFakeCore();
    const router = await renderSetup({ fake });

    const step1 = {
      heading: document.querySelector("h1")?.textContent,
      rows: [
        "Built for real work",
        "Connected to your tools",
        "Always in your control",
      ].map((title) => document.body.textContent.includes(title)),
    };
    await press(exactButton("Continue"));
    const focusedOnStep2 =
      document.activeElement === document.querySelector("h1");

    // Step 2: Shape your agent — evergreen is excluded; picking Ocean updates Orb colour live
    const evergreenOffered =
      selectablePalettes.includes("evergreen") ||
      document.querySelector(
        "fieldset[aria-label='Colours'] [data-palette='evergreen']"
      ) !== null;
    await press(
      document.querySelector<HTMLButtonElement>(
        "fieldset[aria-label='Colours'] button[aria-label='Ocean']"
      )
    );
    const orbAfterSwatch = document.querySelector<HTMLElement>(
      "[data-slot='agent-orb']"
    );
    const step2 = {
      focusedOnStep2,
      evergreenOffered,
      palette: orbAfterSwatch?.dataset.palette,
      colour: orbAfterSwatch?.dataset.colour,
    };

    await setField("Name", "Invoice helper");
    await setField("What it does", "Tracks overdue invoices.");
    await press(exactButton("Continue"));

    // Step 3: orbiting connector halo (capped at 5), switches OFF by default, labelled & described
    const haloBadges = [
      ...document.querySelectorAll<HTMLElement>(
        "[data-slot='connector-halo-badge']"
      ),
    ];
    const switches = [
      ...document.querySelectorAll<HTMLElement>("[role='switch']"),
    ];
    const readOwnSwitch = switchNamed("Read their own");
    const switchLabel =
      readOwnSwitch.id === ""
        ? null
        : document.querySelector(`label[for='${CSS.escape(readOwnSwitch.id)}']`)
            ?.textContent;
    const switchDesc =
      readOwnSwitch.getAttribute("aria-describedby") === null
        ? null
        : document.querySelector(
            `#${CSS.escape(readOwnSwitch.getAttribute("aria-describedby") ?? "")}`
          )?.textContent;
    const step3Before = {
      heading: document.querySelector("h1")?.textContent,
      focusedOnStep3: document.activeElement === document.querySelector("h1"),
      halo: haloBadges.map((el) => el.dataset.connector),
      haloActive: haloBadges.some((el) => el.dataset.active !== undefined),
      switchCount: switches.length,
      allOff: switches.every(
        (sw) => sw.getAttribute("aria-checked") === "false"
      ),
      switchLabel,
      switchDesc,
    };

    // Toggle two tool classes on — CTA updates with count and halo activates
    await press(readOwnSwitch);
    await press(switchNamed("Change their own"));
    const haloActivated = [
      ...document.querySelectorAll<HTMLElement>(
        "[data-slot='connector-halo-badge']"
      ),
    ].every((el) => el.dataset.active === "true");
    await press(exactButton("Continue with 2 tools"));

    // Step 4: Mini preview card updates live as schedule changes
    const scheduleInitial = document.querySelector(
      "[data-slot='preview-schedule']"
    )?.textContent;
    await press(exactButton("Mondays · 09:00"));
    const scheduleMondays = document.querySelector(
      "[data-slot='preview-schedule']"
    )?.textContent;
    await press(exactButton("Every day · 09:00"));
    const scheduleDaily = document.querySelector(
      "[data-slot='preview-schedule']"
    )?.textContent;
    const step4Heading = document.querySelector("h1")?.textContent;

    await press(exactButton("Add instructions"));
    await setField("Instructions", "Check invoices older than 14 days.");
    await press(buttonStarting("Create agent"));

    expect({
      step1,
      step2,
      step3Before,
      haloActivated,
      step4: {
        heading: step4Heading,
        schedules: [scheduleInitial, scheduleMondays, scheduleDaily],
      },
      pathname: router.state.location.pathname,
    }).toStrictEqual({
      step1: { heading: "Meet your agent", rows: [true, true, true] },
      step2: {
        focusedOnStep2: true,
        evergreenOffered: false,
        palette: "ocean",
        colour: orbColours.ocean,
      },
      step3Before: {
        heading: "Let Invoice helper stay ahead",
        focusedOnStep3: true,
        halo: ["gmail", "google-calendar", "microsoft", "notion", "linear"],
        haloActive: false,
        switchCount: 6,
        allOff: true,
        switchLabel: "Read their own",
        switchDesc: "Mail, calendar and files",
      },
      haloActivated: true,
      step4: {
        heading: "Choose how Invoice helper works",
        schedules: ["When asked", "Mondays · 09:00", "Every day · 09:00"],
      },
      pathname: "/agents/agent-1",
    });

    expect(fake.calls).toStrictEqual([
      [
        "make",
        {
          name: "Invoice helper",
          job: "Tracks overdue invoices.",
          face: faceOf("ocean"),
          model: null,
          modelRole: null,
        },
      ],
      [
        "instructions",
        { scope: "agent", agentId: "agent-1" },
        "Check invoices older than 14 days.",
      ],
      ["reach", "agent-1", true, { who: "everyone" }],
      ["toolClass", "agent-1", "read-own", { who: "asClass" }],
      ["toolClass", "agent-1", "change-own", { who: "asClass" }],
      [
        "wake",
        "agent-1",
        {
          cron: "0 9 * * *",
          personId: "user-anna",
          opening: "Tracks overdue invoices.",
        },
      ],
    ]);
  });

  it("holds the shaping until the name is there and free, and keeps every answer on the way back", async () => {
    const fake = makeFakeCore();
    await renderSetup({ fake, taken: ["Stephen"] });
    await press(exactButton("Continue"));
    const held = () =>
      exactButton("Continue").getAttribute("aria-disabled") === "true";
    const whenEmpty = held();
    await setField("Name", "stephen");
    const whenTaken = held();
    await setField("Name", "Claire");
    await press(exactButton("Continue"));
    await goBack();
    const kept = {
      heading: document.querySelector("h1")?.textContent,
      name: document.querySelector<HTMLInputElement>("form input")?.value,
    };
    await goBack();
    expect({
      whenEmpty,
      whenTaken,
      kept,
      heading: document.querySelector("h1")?.textContent,
      // The first step has nothing to go back to: it closes the stage.
      closes:
        document
          .querySelector("a[href='/agents']")
          ?.getAttribute("aria-label") ?? null,
    }).toStrictEqual({
      whenEmpty: true,
      whenTaken: true,
      kept: { heading: "Shape your agent", name: "Claire" },
      heading: "Meet your agent",
      closes: "Close",
    });
  });

  it("clears toggled tool classes when switching audience to Just for me on Step 4", async () => {
    const fake = makeFakeCore();
    await renderSetup({ fake });

    await press(exactButton("Continue"));
    await setField("Name", "Desk helper");
    await press(exactButton("Continue"));
    await press(switchNamed("Read their own"));
    await press(exactButton("Continue with 1 tool"));

    // Switch to Just for me, then back to Everyone in the company
    await press(exactButton("Just for me"));
    await press(exactButton("Everyone in the company"));
    await goBack();
    const readOwnCheckedAfter =
      switchNamed("Read their own").getAttribute("aria-checked");
    await press(exactButton("Continue without tools"));
    await press(buttonStarting("Create agent"));

    expect({
      readOwnCheckedAfter,
      toolClassCalls: fake.calls.filter(([call]) => call === "toolClass"),
    }).toStrictEqual({
      readOwnCheckedAfter: "false",
      toolClassCalls: [],
    });
  });

  it("offers one quiet way on with every tool off, and grants nothing", async () => {
    const fake = makeFakeCore();
    await renderSetup({ fake });
    await press(exactButton("Continue"));
    await setField("Name", "Quiet helper");
    await press(exactButton("Continue"));

    await press(switchNamed("Read their own"));
    await press(switchNamed("Reach others"));
    const withCount = exactButton("Continue with 2 tools");
    await press(switchNamed("Read their own"));
    await press(switchNamed("Reach others"));

    await press(exactButton("Continue without tools"));
    await press(buttonStarting("Create agent"));

    expect({
      hasCountButton: withCount instanceof HTMLButtonElement,
      calls: fake.calls.map(([call]) => call),
    }).toStrictEqual({
      hasCountButton: true,
      calls: ["make", "reach"],
    });
  });

  it("takes the person's own instructions while shaping, and saves them as typed", async () => {
    const fake = makeFakeCore();
    await renderSetup({ fake, initialTemplate: "meetings" });
    // A template's words make way for the person's own.
    await press(exactButton("Write my own"));
    const box = document.querySelector("textarea");
    const opened = {
      empty: box?.value === "",
      focused: document.activeElement === box,
    };
    await setField("Instructions", "Only prepare client meetings.");
    await press(exactButton("Continue"));
    await press(exactButton("Continue without tools"));
    await press(exactButton("Edit instructions"));
    const atTheEnd = document.querySelector("textarea")?.value;
    await press(buttonStarting("Create agent"));
    expect({
      opened,
      atTheEnd,
      told: fake.calls.filter(([call]) => call === "instructions"),
    }).toStrictEqual({
      opened: { empty: true, focused: true },
      atTheEnd: "Only prepare client meetings.",
      told: [
        [
          "instructions",
          { scope: "agent", agentId: "agent-1" },
          "Only prepare client meetings.",
        ],
      ],
    });
  });

  it("keeps one Orb through every step, alone on the canvas between two", async () => {
    const fake = makeFakeCore();
    await renderSetup({ fake, times: { leave: 160, alone: 250, finale: 0 } });
    const orb = document.querySelector("[data-slot='agent-orb']");
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const seen: unknown[] = [];
    act(() => {
      const button = exactButton("Continue");
      // Pressed twice, it still goes one step on.
      button.click();
      button.click();
    });
    seen.push(onStage());
    pass(160);
    seen.push(onStage());
    pass(250);
    seen.push(onStage());
    expect({
      seen,
      sameOrb: document.querySelector("[data-slot='agent-orb']") === orb,
      focused: document.activeElement === document.querySelector("h1"),
    }).toStrictEqual({
      seen: [
        { phase: "leaving", heading: "Meet your agent" },
        { phase: "alone", heading: undefined },
        { phase: "here", heading: "Shape your agent" },
      ],
      sameOrb: true,
      focused: true,
    });
  });

  it("goes from step to step at once under reduced motion", async () => {
    reduceMotion();
    await renderSetup({
      fake: makeFakeCore(),
      times: { leave: 60_000, alone: 60_000, finale: 60_000 },
    });
    await press(exactButton("Continue"));
    expect(document.querySelector("h1")?.textContent).toBe("Shape your agent");
  });

  it("skips Step 1 straight to Step 2 with template Name, Job, and Instructions prefilled", async () => {
    const fake = makeFakeCore();
    await renderSetup({ fake, initialTemplate: "meetings" });

    const heading = document.querySelector("h1")?.textContent;
    await press(exactButton("Continue"));
    await press(exactButton("Continue without tools"));
    await press(exactButton("Edit instructions"));
    const instructions = document.querySelector("textarea")?.value ?? "";
    expect({
      heading,
      hasGoal: instructions.includes("## Goal"),
      hasSteps: instructions.includes("## Steps"),
    }).toStrictEqual({
      heading: "Shape your agent",
      hasGoal: true,
      hasSteps: true,
    });
  });

  it("shows connected workspace tools cleanly for personal agents with no company tool switches", async () => {
    const fake = makeFakeCore();
    await renderSetup({ fake, company: false });
    await press(exactButton("Continue"));
    await setField("Name", "My helper");
    await press(exactButton("Continue"));

    const step3 = {
      switches: document.querySelectorAll("[role='switch']").length,
      gmail: document.body.textContent.includes("Gmail"),
      calendar: document.body.textContent.includes("Google Calendar"),
      withoutTools: document.body.textContent.includes(
        "Continue without tools"
      ),
    };

    await press(exactButton("Continue"));
    const asksSchedule =
      document.querySelector("fieldset[aria-label='When it runs']") !== null;
    await press(buttonStarting("Create agent"));
    expect({
      step3,
      asksSchedule,
      calls: fake.calls,
    }).toStrictEqual({
      step3: {
        switches: 0,
        gmail: true,
        calendar: true,
        withoutTools: false,
      },
      asksSchedule: false,
      calls: [
        [
          "makeOwn",
          expect.objectContaining({
            name: "My helper",
          }),
        ],
      ],
    });
  });

  it("shows thinking while creating, ignores rapid double-clicks, and celebrates in complete state before navigating", async () => {
    const fake = makeFakeCore();
    fake.holdMake = Promise.withResolvers<boolean>();
    const router = await renderSetup({
      fake,
      times: { ...noTimes, finale: 250 },
    });

    await press(exactButton("Continue"));
    await setField("Name", "Spark");
    await press(exactButton("Continue"));
    await press(exactButton("Continue without tools"));

    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const createBtn = buttonStarting("Create agent");
    await act(async () => {
      // Rapid double-click before state commits must only fire one create call.
      createBtn.click();
      createBtn.click();
      await Promise.resolve();
    });

    const orb = document.querySelector<HTMLElement>("[data-slot='agent-orb']");
    const whileSaving = {
      state: orb?.dataset.state,
      backHeld: document
        .querySelector("button[aria-label='Back']")
        ?.getAttribute("aria-disabled"),
    };

    fake.holdMake.resolve(true);
    await flushMicrotasks();
    const whileCelebrating = {
      state: orb?.dataset.state,
      // Nothing but the Orb on the canvas.
      buttons: document.querySelectorAll("section button").length,
      pathname: router.state.location.pathname,
    };

    act(() => {
      vi.advanceTimersByTime(250);
    });
    await flushMicrotasks();
    vi.useRealTimers();

    expect({
      whileSaving,
      whileCelebrating,
      afterCelebration: router.state.location.pathname,
      makeCount: fake.calls.filter(([call]) => call === "make").length,
    }).toStrictEqual({
      whileSaving: { state: "think", backHeld: "true" },
      whileCelebrating: {
        state: "complete",
        buttons: 0,
        pathname: "/agents/new",
      },
      afterCelebration: "/agents/agent-1",
      makeCount: 1,
    });
  });

  it("cancels the celebration timer and does not navigate if unmounted while celebrating", async () => {
    const fake = makeFakeCore();
    fake.holdMake = Promise.withResolvers<boolean>();
    const router = await renderSetup({
      fake,
      times: { ...noTimes, finale: 250 },
    });

    await press(exactButton("Continue"));
    await setField("Name", "Early leave");
    await press(exactButton("Continue"));
    await press(exactButton("Continue without tools"));

    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    await act(async () => {
      buttonStarting("Create agent").click();
      await Promise.resolve();
    });
    fake.holdMake.resolve(true);
    await flushMicrotasks();

    // Unmount during the 250ms celebration beat before navigation runs.
    act(() => {
      root?.unmount();
    });
    root = undefined;

    act(() => {
      vi.advanceTimersByTime(500);
    });
    await flushMicrotasks();
    vi.useRealTimers();

    expect(router.state.location.pathname).toBe("/agents/new");
  });

  it("deletes the unfinished agent on retry after a failed tool class save and lets the person go back and change it", async () => {
    const fake = makeFakeCore();
    fake.failToolClassOnce = true;
    await renderSetup({ fake });

    await press(exactButton("Continue"));
    await setField("Name", "Retry agent");
    await press(exactButton("Continue"));
    await press(switchNamed("Read their own"));
    await press(exactButton("Continue with 1 tool"));

    // First attempt fails during setAgentToolClass
    await press(buttonStarting("Create agent"));
    const errorShown = document.body.textContent.includes(
      "Could not grant tool access."
    );

    // Back to the tools, turn it off, and retry
    await goBack();
    const step3Heading = document.querySelector("h1")?.textContent;
    await press(switchNamed("Read their own"));
    await press(exactButton("Continue without tools"));
    await press(buttonStarting("Create agent"));

    expect({ errorShown, step3Heading, calls: fake.calls }).toStrictEqual({
      errorShown: true,
      step3Heading: "Let Retry agent stay ahead",
      calls: [
        ["make", expect.objectContaining({ name: "Retry agent" })],
        ["reach", "agent-1", true, { who: "everyone" }],
        ["toolClass", "agent-1", "read-own", { who: "asClass" }],
        ["delete", "agent-1"],
        ["make", expect.objectContaining({ name: "Retry agent" })],
        ["reach", "agent-2", true, { who: "everyone" }],
      ],
    });
  });
});
