// @vitest-environment happy-dom
import { agentInputSchema } from "@grasp-os/shared/agents";
import type {
  Agent,
  AgentApp,
  AgentDetails,
  AgentDocument,
  AgentInput,
  AgentSettings,
  AgentWake,
  AgentWakeInput,
} from "@grasp-os/shared/agents";
import { chatFileMaxBytes } from "@grasp-os/shared/chat";
import { companyToolClasses } from "@grasp-os/shared/connect";
import type {
  CompanyToolClass,
  ToolClassAudience,
} from "@grasp-os/shared/connect";
import type {
  InstructionFileRef,
  InstructionFileText,
  InstructionsApi,
} from "@grasp-os/shared/instruction-files";
import type { Member } from "@grasp-os/shared/members";
import type { AppClassAudience } from "@grasp-os/shared/stephen-reach";
import { toast, Toaster } from "@grasp-os/ui/components/toast";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  Outlet,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { AnyRouter } from "@tanstack/react-router";
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { Loaded } from "../load-from-core.tsx";
import { messages as dutch } from "../locales/nl/messages.po";
import { AgentPage } from "./agent-page.tsx";
import type { FirstAgentAccess } from "./agent-page.tsx";
import { NewAgent } from "./new-agent.tsx";
import type { NewAgentData } from "./new-agent.tsx";
import { faceOf, paletteFrom, stephensPalette } from "./orb/palette.ts";
import { agentTabOf } from "./tabs.tsx";
import type { AgentTab } from "./tabs.tsx";
import { agentInstructionsFor } from "./unsaved-instructions.ts";
import type { UnsavedInstructions } from "./unsaved-instructions.ts";

// One agent's page and the new agent's page against core's connections
// API as they reach it over RPC (the boundary from the web app), faked:
// it keeps what an admin makes and changes and answers the page's next
// read with it, so what a page shows after a change is what core holds.
// These start from the ways the pages can fail: a change that never
// reaches core, or reaches it as something else; what is typed and not
// yet saved lost to a refresh, a refusal or a look at another tab; a
// refusal not said where it was made; someone who isn't the company's
// admin given a way to change an agent.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const sales = { teamId: "team-sales", name: "Sales" };
const teams = [sales, { teamId: "team-support", name: "Support" }];

const stephen: Agent = {
  id: "organization",
  name: "Stephen",
  face: "orb-evergreen",
  job: "Answers from what the company told Grasp.",
  modelRole: null,
  model: null,
  state: "on",
  ownerId: null,
  offeredAt: null,
  madeBy: null,
  changedBy: null,
  changedAt: null,
};

const anna: Member = {
  userId: "user-anna",
  name: "Anna de Vries",
  email: "anna@acme.test",
  role: "user",
  joinedAt: "2026-01-05T09:00:00.000Z",
  suspension: null,
};
const people = [anna];

/** The first agent's access, including a connected place. */
const firstAccess: FirstAgentAccess = {
  reach: {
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
    apps: [],
    teams,
  },
  classes: [],
  week: null,
  workflows: null,
};

/** The models the organization chose. */
const models = ["anthropic/claude-sonnet-4-5"];

/** Whether the page says the Brain couldn't be reached, as the fake refuses. */
const saysOutOfReach = (): boolean =>
  document.body.textContent.includes("The Brain can't be reached. Try again.");

/** The agent whose instruction file `file` is. */
const agentOf = (file: InstructionFileRef): string =>
  file.scope === "agent" ? file.agentId : "not an agent's";

/** Core's agents, kept as an admin makes and changes them, and each change asked. */
const fakeConnections = () => {
  const asked: unknown[][] = [];
  let agents: Agent[] = [stephen];
  let wakes: AgentWake[] = [];
  let documents: (AgentDocument & { agentId: string })[] = [];
  const settings = new Map<string, AgentSettings>();
  const apps = new Map<string, AgentApp[]>();
  // Each agent's instruction file, by its ID, as core's
  // `session.instructions` keeps it.
  const files = new Map<string, InstructionFileText>();
  // Saves and reads to refuse, as a Brain out of reach would; and whom
  // an agent reaches, to refuse that many times.
  const outOfReach = { saves: 0, reads: 0, reach: 0 };
  const instructions: InstructionsApi = {
    read: async (file) => {
      await Promise.resolve();
      if (outOfReach.reads > 0) {
        outOfReach.reads -= 1;
        throw new Error("The Brain can't be reached. Try again.");
      }
      return files.get(agentOf(file)) ?? null;
    },
    save: async ({ file, text, after }) => {
      await Promise.resolve();
      asked.push(["told", agentOf(file), text]);
      if (outOfReach.saves > 0) {
        outOfReach.saves -= 1;
        throw new Error("The Brain can't be reached. Try again.");
      }
      // As core refuses a save over a version it didn't start from.
      const now = files.get(agentOf(file));
      if ((now?.version ?? 0) !== after) {
        throw new Error(
          "Someone else saved these instructions since you opened them."
        );
      }
      const version = after + 1;
      files.set(agentOf(file), { version, text });
      return { version };
    },
  };
  const changed = (id: string, change: Partial<Agent>): void => {
    agents = agents.map((agent) =>
      agent.id === id
        ? { ...agent, ...change, changedAt: "2026-11-12T10:00:00.000Z" }
        : agent
    );
  };
  // Each agent with its settings and wake-ups, as core lists it: none for
  // the first agent, whose are Settings › Stephen's, or a person's own.
  const detailsOf = (agent: Agent): AgentDetails => ({
    ...agent,
    settings: settings.get(agent.id) ?? null,
    wakes: wakes.filter((wake) => wake.agentId === agent.id),
  });
  const connections = {
    setStephenPlace: async () => {
      await Promise.resolve();
    },
    setStephenReach: async () => {
      await Promise.resolve();
    },
    agents: async (): Promise<AgentDetails[]> => {
      await Promise.resolve();
      return agents.map(detailsOf);
    },
    makeAgent: async (input: AgentInput): Promise<Agent> => {
      await Promise.resolve();
      asked.push(["make", input]);
      // As core refuses a name another agent has.
      if (agents.some(({ name }) => name === input.name)) {
        throw new Error("Another agent already has that name.");
      }
      // As core reads what is said: its look as one of the Orb's.
      const made: Agent = {
        id: `agent-${agents.length}`,
        ...agentInputSchema.parse(input),
        state: "on",
        ownerId: null,
        offeredAt: null,
        madeBy: "admin",
        changedBy: "admin",
        changedAt: "2026-11-12T09:00:00.000Z",
      };
      agents = [...agents, made];
      // As core makes it: reaching nobody, every class for nobody.
      settings.set(made.id, {
        on: true,
        audience: { who: "nobody" },
        classes: companyToolClasses.map((toolClass) => ({
          toolClass,
          audience: { who: "nobody" },
        })),
      });
      return made;
    },
    makeOwnAgent: async (input: AgentInput): Promise<Agent> => {
      await Promise.resolve();
      asked.push(["make own", input]);
      // As core reads what is said: its look as one of the Orb's.
      const made: Agent = {
        id: `agent-${agents.length}`,
        ...agentInputSchema.parse(input),
        state: "on",
        ownerId: "user-me",
        offeredAt: null,
        madeBy: "user-me",
        changedBy: "user-me",
        changedAt: "2026-11-12T09:00:00.000Z",
      };
      // As core makes it: theirs alone, with no settings of its own.
      agents = [...agents, made];
      return made;
    },
    offerOwnAgent: async (id: string, offered: boolean) => {
      await Promise.resolve();
      asked.push(["offer", id, offered]);
      changed(id, { offeredAt: offered ? "2026-11-13T09:00:00.000Z" : null });
    },
    changeAgent: async (id: string, input: AgentInput) => {
      await Promise.resolve();
      asked.push(["change", id, input]);
      changed(id, agentInputSchema.parse(input));
    },
    deleteAgent: async (id: string) => {
      await Promise.resolve();
      asked.push(["deleted", id]);
      // As core frees a deleted agent's name.
      agents = agents.filter((agent) => agent.id !== id);
    },
    setAgentPaused: async (id: string, paused: boolean) => {
      await Promise.resolve();
      asked.push(["paused", id, paused]);
      changed(id, { state: paused ? "paused" : "on" });
    },
    makeAgentWake: async (
      agentId: string,
      input: AgentWakeInput
    ): Promise<AgentWake> => {
      await Promise.resolve();
      asked.push(["wake", agentId, input]);
      // As core refuses what isn't a wake-up.
      if (input.opening === "refuse this") {
        throw new Error(
          "This schedule can't be saved. Choose a time in the future, a person, and what to ask."
        );
      }
      const made: AgentWake = {
        id: `wake-${wakes.length + 1}`,
        agentId,
        cron: input.cron,
        timeZone: input.timeZone ?? "Europe/Amsterdam",
        personId: input.personId,
        opening: input.opening,
        state: "on",
        nextAt: "2026-11-12T08:00:00.000Z",
        lastAt: null,
        lastOutcome: null,
      };
      wakes = [...wakes, made];
      return made;
    },
    setAgentWakePaused: async (wakeId: string, paused: boolean) => {
      await Promise.resolve();
      asked.push(["wake paused", wakeId, paused]);
      wakes = wakes.map((wake) =>
        wake.id === wakeId
          ? { ...wake, state: paused ? ("paused" as const) : ("on" as const) }
          : wake
      );
    },
    deleteAgentWake: async (wakeId: string) => {
      await Promise.resolve();
      asked.push(["wake deleted", wakeId]);
      wakes = wakes.filter((wake) => wake.id !== wakeId);
    },
    agentDocuments: async (agentId: string): Promise<AgentDocument[]> => {
      await Promise.resolve();
      return documents.filter((each) => each.agentId === agentId);
    },
    addAgentDocument: async (
      agentId: string,
      file: { name: string; bytes: Uint8Array }
    ): Promise<AgentDocument> => {
      await Promise.resolve();
      asked.push([
        "document",
        agentId,
        file.name,
        new TextDecoder().decode(file.bytes),
      ]);
      // As core refuses a file that isn't what its name says.
      if (file.name.endsWith(".pdf")) {
        throw new Error(
          "Grasp can't read this kind of file. Add a PDF, Word (.docx), Excel (.xlsx), Markdown, text, CSV or JSON file."
        );
      }
      const made = {
        id: `document-${documents.length + 1}`,
        agentId,
        name: file.name,
        type: "md" as const,
        bytes: file.bytes.byteLength,
        addedAt: "2026-11-12T09:00:00.000Z",
      };
      documents = [...documents, made];
      return made;
    },
    removeAgentDocument: async (agentId: string, documentId: string) => {
      await Promise.resolve();
      asked.push(["document removed", agentId, documentId]);
      documents = documents.filter((each) => each.id !== documentId);
    },
    setAgentReach: async (
      id: string,
      on: boolean,
      audience: ToolClassAudience
    ) => {
      await Promise.resolve();
      asked.push(["reach", id, on, audience]);
      if (outOfReach.reach > 0) {
        outOfReach.reach -= 1;
        throw new Error("Grasp can't be reached. Try again.");
      }
      const found = settings.get(id);
      if (found !== undefined) {
        settings.set(id, { ...found, on, audience });
      }
    },
    agentApps: async (agentId: string): Promise<AgentApp[]> => {
      await Promise.resolve();
      return apps.get(agentId) ?? [];
    },
    setAgentApp: async (agentId: string, app: string, on: boolean) => {
      await Promise.resolve();
      asked.push(["app", agentId, app, on]);
      const rest = (apps.get(agentId) ?? []).filter((each) => each.app !== app);
      apps.set(agentId, [
        ...rest,
        {
          app,
          name: app === "native:google" ? "Google Workspace" : app,
          state: on ? "on" : "removed",
          source: "person",
        },
      ]);
    },
    requestApp: async (request: { name: string; why?: string }) => {
      await Promise.resolve();
      asked.push(["request app", request.name]);
    },
    setAgentToolClass: async (
      id: string,
      toolClass: CompanyToolClass,
      audience: AppClassAudience
    ) => {
      await Promise.resolve();
      asked.push(["class", id, toolClass, audience]);
      const found = settings.get(id);
      if (found !== undefined) {
        settings.set(id, {
          ...found,
          classes: found.classes.map((each) =>
            each.toolClass === toolClass ? { ...each, audience } : each
          ),
        });
      }
    },
  };
  /** A wake-up firing as core's runner fires it, and how that went. */
  const fired = (wakeId: string, at: string, outcome: string): void => {
    wakes = wakes.map((wake) =>
      wake.id === wakeId ? { ...wake, lastAt: at, lastOutcome: outcome } : wake
    );
  };
  return { connections, instructions, outOfReach, asked, fired, people };
};

type Fake = ReturnType<typeof fakeConnections>;
type Connections = Fake["connections"];

let root: Root | undefined;

/** What the page's route read. */
interface Shown {
  agents: AgentDetails[];
  instructions: Record<string, InstructionFileText | null | undefined>;
  unsaved: Record<string, UnsavedInstructions | undefined>;
  apps: Record<string, AgentApp[]>;
  documents: Record<string, AgentDocument[]>;
  people: Member[];
  /** The new agent's page's read, as its route hands it on. */
  newAgent: Promise<Loaded<NewAgentData>>;
}

/**
 * What is shown: one agent's page, by its name, or the new agent's, with
 * the company's agents of people's own on or off.
 */
type Open = { agent: string; tab?: AgentTab } | "new" | "new-own-off";

/** The page for `open` on the agents its route read, its tab kept as its route would. */
const Page = ({
  data,
  admin,
  open,
}: {
  data: Shown;
  admin: boolean;
  open: Open;
}) => {
  const tab: AgentTab =
    typeof open === "string" ? "overview" : (open.tab ?? "overview");
  if (typeof open === "string") {
    return (
      <NewAgent company={admin} page={data.newAgent} personId={anna.userId} />
    );
  }
  const agent = data.agents.find(({ name }) => name === open.agent);
  if (agent === undefined) {
    return <p>No such agent</p>;
  }
  return (
    <AgentPage
      agent={agent}
      apps={{
        apps: data.apps[agent.id],
        offered: [
          {
            source: "native",
            id: "google",
            name: "Google Workspace",
            categories: ["email"],
            description: null,
            logo: null,
          },
          {
            source: "composio",
            id: "hubspot",
            name: "HubSpot",
            categories: ["crm"],
            description: "Deals and contacts",
            logo: null,
          },
        ],
        // Google Workspace is connected; HubSpot isn't yet.
        connected: ["google"],
      }}
      documents={data.documents[agent.id]}
      instructions={data.instructions[agent.id]}
      unsaved={data.unsaved[agent.id]}
      first={agent.id === data.agents.at(0)?.id}
      firstAccess={agent.id === data.agents.at(0)?.id ? firstAccess : undefined}
      models={models}
      people={data.people}
      settings={agent.settings ?? undefined}
      tab={tab}
      teams={teams}
      userId="user-admin"
      wakes={agent.wakes}
    />
  );
};

/** The router of the page shown, to open another of its parts. */
let shownRouter: AnyRouter | undefined;

/** `open` on what `fake` holds, for the company's admin when `admin`. */
const shown = async (
  { connections, instructions, people: members }: Fake,
  open: Open,
  admin = true
) => {
  const core = {
    withSession: async <T,>(
      action: (session: {
        connections: Connections;
        instructions: InstructionsApi;
      }) => Promise<T>
    ): Promise<T> => await action({ connections, instructions }),
  };
  const load = async (): Promise<Shown> => {
    const agents = await connections.agents();
    const kept = await Promise.all(
      agents.map(async ({ id }): Promise<[string, AgentDocument[]]> => [
        id,
        await connections.agentDocuments(id),
      ])
    );
    // Each agent's file and what its New agent page couldn't save, read
    // as the route reads them.
    const told = await Promise.all(
      agents.map(
        async ({ id }) =>
          [id, await agentInstructionsFor({ instructions }, id)] as const
      )
    );
    const given = await Promise.all(
      agents.map(async ({ id }): Promise<[string, AgentApp[]]> => [
        id,
        await connections.agentApps(id),
      ])
    );
    return {
      agents,
      instructions: Object.fromEntries(
        told.map(([id, { instructions: file }]) => [id, file])
      ),
      unsaved: Object.fromEntries(
        told.map(([id, { unsaved }]) => [id, unsaved])
      ),
      apps: Object.fromEntries(given),
      people: members,
      documents: Object.fromEntries(kept),
      newAgent: Promise.resolve({
        state: "ready",
        data: {
          taken: agents.map(({ name }) => name),
          ownOn: open === "new",
        },
      }),
    };
  };
  const rootRoute = createRootRoute({
    component: Outlet,
    // Where the new agent's page leads, when this router has no page for it.
    notFoundComponent: () => <p>Elsewhere</p>,
  });
  // The new agent's page, at the start.
  const start = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    loader: load,
    component: () => (
      <Page data={start.useLoaderData()} admin={admin} open={open} />
    ),
  });
  // An agent's own address, its tab in the search, as its tab links lead.
  const agentRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/agents/$agent",
    loader: load,
    validateSearch: (search: Record<string, unknown>): { tab?: AgentTab } =>
      search.tab === undefined ? {} : { tab: agentTabOf(search.tab) },
    component: (): ReactNode => {
      const data: Shown = agentRoute.useLoaderData();
      const { agent } = agentRoute.useParams();
      const { tab } = agentRoute.useSearch();
      const name = data.agents.find(({ id }) => id === agent)?.name ?? "";
      return (
        <Page
          data={data}
          admin={admin}
          open={{ agent: name, tab: agentTabOf(tab) }}
        />
      );
    },
  });
  const agents = await connections.agents();
  const agentId =
    typeof open === "string"
      ? undefined
      : agents.find(({ name }) => name === open.agent)?.id;
  const address =
    typeof open === "string" || agentId === undefined
      ? "/"
      : `/agents/${agentId}${open.tab === undefined ? "" : `?tab=${open.tab}`}`;
  const router = createRouter({
    routeTree: rootRoute.addChildren([start, agentRoute]),
    history: createMemoryHistory({ initialEntries: [address] }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
        <Toaster />
      </I18nProvider>
    );
    await router.load();
  });
  shownRouter = router;
  return router;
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

const disabledReason = async (control: HTMLButtonElement) => {
  expect(control.getAttribute("aria-disabled")).toBe("true");
  await act(async () => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true })
    );
    control.focus();
    await Promise.resolve();
  });
  await settled();
  expect(document.activeElement).toBe(control);
  const description = control.getAttribute("aria-describedby");
  return description === null
    ? undefined
    : document.querySelector(`[role="tooltip"][id="${description}"]`)
        ?.textContent;
};

const escapeDialog = async () => {
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
    await Promise.resolve();
  });
  await settled();
};

const press = async (element: HTMLElement) => {
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
};

/** Whether `element` is on the open tab, or outside the tabs. */
const inView = (element: Element): boolean =>
  element.closest("[hidden]") === null;

/** The button in view named `name`, or one whose words start with it. */
const button = (name: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].find(
    (each) =>
      inView(each) &&
      (each.getAttribute("aria-label") === name ||
        each.textContent?.trim().startsWith(name))
  );
  if (!(found instanceof HTMLButtonElement)) {
    throw new TypeError(`No button ${name}`);
  }
  return found;
};

/** The button in view whose words are `name`, exactly. */
const exactButton = (name: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].find(
    (each) => inView(each) && each.textContent?.trim() === name
  );
  if (!(found instanceof HTMLButtonElement)) {
    throw new TypeError(`No button ${name}`);
  }
  return found;
};

/** The button in the open dialog whose words are `name`. */
const dialogButton = (name: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll("[role='dialog'] button")].find(
    (each) => each.textContent?.trim() === name
  );
  if (!(found instanceof HTMLButtonElement)) {
    throw new TypeError(`No button ${name} in a dialog`);
  }
  return found;
};

/** Opens the agent's part `tab`, through its address. */
const openTab = async (tab: AgentTab) => {
  await act(async () => {
    await shownRouter?.navigate({
      to: ".",
      search: tab === "overview" ? {} : { tab },
    });
  });
  await settled();
};

/** The field labelled `label`, on whichever tab or dialog it is. */
const field = (label: string): HTMLInputElement | HTMLTextAreaElement => {
  const control = document.querySelector(
    `input[aria-label="${label}"], textarea[aria-label="${label}"]`
  );
  if (
    control instanceof HTMLInputElement ||
    control instanceof HTMLTextAreaElement
  ) {
    return control;
  }
  const named = [...document.querySelectorAll("label")].find((each) =>
    each.textContent?.trim().startsWith(label)
  );
  const byLabel = (): Element | null | undefined => {
    if (named === undefined) {
      return null;
    }
    return named.htmlFor === ""
      ? named.parentElement?.querySelector("input, textarea")
      : document.querySelector(`#${CSS.escape(named.htmlFor)}`);
  };
  const found = byLabel();
  if (!(
    found instanceof HTMLInputElement || found instanceof HTMLTextAreaElement
  )) {
    throw new TypeError(`No field ${label}`);
  }
  return found;
};

/** Sets `element`'s value, as React hears a person type or choose it. */
const set = async (
  element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
  event: "input" | "change"
) => {
  await act(async () => {
    const prototype = Reflect.getPrototypeOf(element) ?? {};
    Reflect.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
      element,
      value
    );
    element.dispatchEvent(new Event(event, { bubbles: true }));
    await Promise.resolve();
  });
  await settled();
};

/** Whether the row a radio stands in, and no other radio's, says `words`. */
const saysOnItsRow = (radio: HTMLElement, words: string): boolean => {
  let row: HTMLElement | null = radio;
  while (row !== null && row.querySelectorAll("[role='radio']").length <= 1) {
    if (row.textContent?.includes(words)) {
      return true;
    }
    row = row.parentElement;
  }
  return false;
};

/** The answer in the question Grasp asks now: the radio whose row says `words`. */
const answer = (words: string): HTMLElement => {
  const found = [
    ...document.querySelectorAll<HTMLElement>(
      "[data-slot='questionnaire-item']:not([hidden]) [role='radio']"
    ),
  ].find((each) => saysOnItsRow(each, words));
  if (found === undefined) {
    throw new TypeError(`No answer ${words}`);
  }
  return found;
};

/** The box Grasp's question takes words in: its own text box, or its Other row's. */
const answerBox = (): HTMLInputElement | HTMLTextAreaElement => {
  const found = document.querySelector(
    "[data-slot='questionnaire-item']:not([hidden]) input:not([type='radio']), [data-slot='questionnaire-item']:not([hidden]) textarea"
  );
  if (!(
    found instanceof HTMLInputElement || found instanceof HTMLTextAreaElement
  )) {
    throw new TypeError("No answer box");
  }
  return found;
};

/** The choice labelled `label` (a library Select's trigger), or none. */
const choice = (label: string): HTMLElement | null =>
  [...document.querySelectorAll<HTMLElement>('[role="combobox"]')].find(
    (each) =>
      each.getAttribute("aria-label") === label ||
      document.querySelector(`label[for="${each.id}"]`)?.textContent.trim() ===
        label
  ) ?? null;

/** What a choice shows as chosen, without what is hidden from a screen reader. */
const chosenIn = (label: string): string | undefined => {
  const found = choice(label);
  if (found === null) {
    return undefined;
  }
  const copy = found.cloneNode(true);
  if (!(copy instanceof Element)) {
    return undefined;
  }
  for (const hidden of copy.querySelectorAll("[aria-hidden='true']")) {
    hidden.remove();
  }
  return copy.textContent.trim();
};

/** Opens the choice labelled `label` and picks the option that says `name`. */
const choose = async (label: string, name: string) => {
  const control = choice(label);
  if (control === null) {
    throw new TypeError(`No choice ${label}`);
  }
  await press(control);
  const list = document.querySelector(
    `[id="${control.getAttribute("aria-controls") ?? ""}"]`
  );
  const option = [
    ...(list ?? document).querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((each) => each.textContent.trim() === name);
  if (option === undefined) {
    throw new TypeError(`No option ${name}`);
  }
  await press(option);
};

/** The switch on the row that says `words`. */
const rowSwitch = (words: string): HTMLElement => {
  const found = [...document.querySelectorAll("li")]
    .find((row) => row.textContent?.includes(words))
    ?.querySelector("[role='switch']");
  if (!(found instanceof HTMLElement)) {
    throw new TypeError(`No switch on ${words}`);
  }
  return found;
};

/** The heading's "…" button, which holds Edit, turning it off or on, and Delete. */
const moreButton = (): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].find((each) =>
    (each.getAttribute("aria-label") ?? "").startsWith("More for")
  );
  if (!(found instanceof HTMLButtonElement)) {
    throw new TypeError("No More button");
  }
  return found;
};

/** The open menu's item whose words start with `words`. */
const menuItem = (words: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>("[role='menuitem']")].find(
    (each) => each.textContent.trim().startsWith(words)
  );

/** The heading's menu item whose words start with `words`, the menu opened first. */
const fromMenu = async (words: string): Promise<HTMLElement> => {
  await press(moreButton());
  const found = menuItem(words);
  if (found === undefined) {
    throw new TypeError(`No menu item ${words}`);
  }
  return found;
};

/** The switch in the settings row that says `words`. */
const settingSwitch = (words: string): HTMLElement => {
  const found = [
    ...document.querySelectorAll<HTMLElement>("[role='switch']"),
  ].find((each) => {
    const rows = each.closest('[role="dialog"]');
    return rows !== null && rows.textContent.includes(words);
  });
  if (found === undefined) {
    throw new TypeError(`No setting switch ${words}`);
  }
  return found;
};

/** The words of the agent's documents' list. */
const documentsListed = (): string =>
  document.querySelector("[aria-label='Documents']")?.textContent ?? "";

/** Picks `files` in the documents' file picker, as a person does. */
const pick = async (...files: File[]) => {
  const input = document.querySelector(
    "[data-slot='file-upload'] input[type='file']"
  );
  if (!(input instanceof HTMLInputElement)) {
    throw new TypeError("No file picker");
  }
  await act(async () => {
    Object.defineProperty(input, "files", { value: files, configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
  });
  await settled();
};

const claire = {
  name: "Claire",
  job: "Chases unpaid invoices.",
  face: "orb-evergreen",
  model: null,
  modelRole: null,
};

/** What Claire is told, in her instruction file. */
const claireTold = "Answer only about invoices.";

/** Core with an agent named Claire an admin made and told earlier, and nothing asked since. */
const withClaire = async () => {
  const fake = fakeConnections();
  const made = await fake.connections.makeAgent(claire);
  await fake.instructions.save({
    file: { scope: "agent", agentId: made.id },
    change: "told-earlier",
    text: claireTold,
    after: 0,
  });
  fake.asked.length = 0;
  return fake;
};

/** Sends the answer the question Grasp asks now holds. */
const send = async () => {
  await press(button("Send answer"));
};

/** Answers the question Grasp asks now in the person's own words. */
const sayAnswer = async (words: string) => {
  await set(answerBox(), words, "input");
  await send();
};

/** Answers the question Grasp asks now with the choice whose row says `words`. */
const pickAnswer = async (words: string) => {
  await press(answer(words));
  await send();
};

/** Answers the question Grasp asks now as Grasp recommends. */
const pickRecommended = async () => {
  await pickAnswer("Recommended");
};

/** What Grasp has said in the chat so far, line by line. */
const graspSaid = (): string[] =>
  [...document.querySelectorAll("[data-slot='message-response']")].map(
    (line) => line.textContent ?? ""
  );

/** What describes the question Grasp asks now: why it asks it again, where it does. */
const askedAgainWhy = (): string | null | undefined =>
  document.querySelector(
    "[data-slot='questionnaire-item']:not([hidden]) [data-slot='questionnaire-description']"
  )?.textContent;

/** The question Grasp asks now, by its words. */
const askedNow = (): string | null | undefined =>
  document.querySelector(
    "[data-slot='questionnaire-item']:not([hidden]) [data-slot='questionnaire-title']"
  )?.textContent;

/** What the whole agent says, when focus is on it. */
const summaryFocused = (): string | null | undefined =>
  document.activeElement
    ?.closest("fieldset[tabindex='-1']")
    ?.getAttribute("aria-label");

/** Whether focus is in the question Grasp asks now. */
const focusInQuestion = (): boolean =>
  document.activeElement?.closest(
    "[data-slot='questionnaire-item']:not([hidden])"
  ) !== null && document.activeElement !== document.body;

/** The new agent at the chat's top-left: its name, or New agent. */
const headName = (): string | null | undefined =>
  document.querySelector("[data-slot='new-agent-head']")?.textContent;

/**
 * Answers the new agent's questions in its chat as a person does: a job in
 * their own words, `name`, the colours recommended, then whom it is for
 * where they are asked (`whose`: as recommended, or Just for me), the
 * schedule recommended where it is asked, and `instructions`; then Make
 * agent.
 */
const makeInChat = async ({
  name,
  instructions,
  whose,
  make = true,
}: {
  name: string;
  instructions: string;
  /** Presses Make agent at the end; false leaves the whole agent waiting. */
  make?: boolean;
  /** `offered` as recommended, `mine` Just for me, `unasked` for one who isn't asked. */
  whose: "offered" | "mine" | "unasked";
}) => {
  await sayAnswer("Chases unpaid invoices.");
  await sayAnswer(name);
  await pickRecommended();
  if (whose === "mine") {
    await pickAnswer("Just for me");
  }
  if (whose === "offered") {
    // Everyone in the company, and only when asked: as recommended.
    await pickRecommended();
    await pickRecommended();
  }
  await sayAnswer(instructions);
  if (make) {
    await press(button("Make agent"));
  }
};

describe("an agent's page", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
      toast.dismiss();
    });
    root = undefined;
    i18n.loadAndActivate({ locale: "en", messages: {} });

    document.body.replaceChildren();
  });

  it("has the first agent's reach on its own page, and no choice of the kind another agent has", async () => {
    const fake = fakeConnections();
    await shown(fake, { agent: "Stephen", tab: "access" });
    expect(choice("Who may use Stephen")).toBeNull();
    expect(document.body.textContent).toContain("Where people reach him");
    expect(document.body.textContent).toContain("Grasp's chat");
  });

  it("makes an agent from the answers to Grasp's questions, in the colours chosen, and leads to its access", async () => {
    const fake = fakeConnections();
    const { asked } = fake;
    const router = await shown(fake, "new");
    await sayAnswer("Chases unpaid invoices.");
    await sayAnswer(" Claire ");
    await pickAnswer("Ember");
    await pickAnswer("Nobody yet");
    // Only when asked: as recommended.
    await pickRecommended();
    await sayAnswer("Answer only about invoices.");
    await press(button("Make agent"));
    expect(asked).toStrictEqual([
      ["make", { ...claire, face: "orb-ember" }],
      // What it is told: its instruction file's first version.
      ["told", "agent-1", claireTold],
    ]);
    expect(router.state.location.href).toBe("/agents/agent-1?tab=access");
  });

  it("starts New agent as a chat: the new agent named at its top-left once named, each question and answer in the conversation, one at a time", async () => {
    const fake = fakeConnections();
    await shown(fake, "new");
    const before = { head: headName(), said: graspSaid() };
    await sayAnswer("Chases unpaid invoices.");
    const job = {
      head: headName(),
      said: graspSaid(),
      answered: [
        ...document.querySelectorAll("[data-slot='bubble-content']"),
      ].map((bubble) => bubble.textContent),
    };
    await sayAnswer("Claire");
    expect({ before, job, named: headName() }).toStrictEqual({
      before: {
        head: "New agent",
        said: [
          "Let's make a new agent. I'll ask a few short questions, one at a time.",
        ],
      },
      job: {
        head: "New agent",
        said: [
          "Let's make a new agent. I'll ask a few short questions, one at a time.",
          "What should it do? Pick a starting point or say it in your own words.",
        ],
        answered: ["Chases unpaid invoices."],
      },
      named: "Claire",
    });
  });

  it("makes a starting point's agent for everyone, working on its own for the one who made it", async () => {
    const fake = fakeConnections();
    const { asked } = fake;
    const router = await shown(fake, "new");
    await sayAnswer("Chase unpaid invoices");
    // Its suggested name and colours, and its instructions, as recommended.
    await pickRecommended();
    await pickRecommended();
    await pickAnswer("Everyone in the company");
    await pickAnswer("Every weekday at 9:00");
    await press(button("What the starting point says"));
    await press(button("Make agent"));
    const [made] = asked;
    expect(made?.[1]).toMatchObject({ name: "Invoice chaser" });
    expect({
      rest: asked.slice(1),
    }).toStrictEqual({
      rest: [
        // Its starting point's instructions, as its file's first version.
        ["told", "agent-1", expect.any(String)],
        ["reach", "agent-1", true, { who: "everyone" }],
        [
          "wake",
          "agent-1",
          {
            cron: "0 9 * * 1-5",
            personId: anna.userId,
            opening: "Chases unpaid invoices and drafts the reminders.",
          },
        ],
      ],
    });
    // Its page opens where it was made, not on its access: that is chosen already.
    expect({
      page: router.state.location.pathname,
      access: router.state.location.href.includes("tab=access"),
    }).toStrictEqual({ page: "/agents/agent-1", access: false });
  });

  it("opens a new agent reaching nobody, and saves whom it answers and what it may do as an admin chooses them", async () => {
    const fake = await withClaire();
    const { asked } = fake;
    await shown(fake, { agent: "Claire", tab: "access" });
    const before = [
      chosenIn("Who may use Claire"),
      chosenIn("Read their own, for Claire"),
    ];
    await choose("Who may use Claire", "Everyone");
    await choose("Read their own, for Claire", "As the company has it");
    expect(before).toStrictEqual(["Nobody yet", "Nobody yet"]);
    expect(asked).toStrictEqual([
      ["reach", "agent-1", true, { who: "everyone" }],
      ["class", "agent-1", "read-own", { who: "asClass" }],
    ]);
    // Read again from core: the page shows what it keeps.
    expect(chosenIn("Who may use Claire")).toBe("Everyone");
    expect(chosenIn("Read their own, for Claire")).toBe(
      "As the company has it"
    );
  });

  it("closes Edit on Escape once the job is restored", async () => {
    await shown(await withClaire(), { agent: "Claire" });
    await press(await fromMenu("Edit"));
    await set(field("What it is for"), "Send reminders.", "input");
    await escapeDialog();
    expect(document.activeElement).toBe(dialogButton("Cancel"));
    await set(field("What it is for"), claire.job, "input");
    await escapeDialog();
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(field("Name").value).toBe("Claire");
  });

  it("closes a saved schedule on Escape with the new time and rhythm still selected", async () => {
    const router = await shown(await withClaire(), {
      agent: "Claire",
      tab: "schedule",
    });
    await choose("How often", "Every Monday");
    await set(field("Time"), "08:15", "input");
    await set(field("What to ask it each time"), "Read invoices.", "input");
    await press(dialogButton("Add"));
    expect(field("Time").value).toBe("08:15");
    expect(chosenIn("How often")).toBe("Every Monday");
    expect(field("What to ask it each time").value).toBe("");
    await escapeDialog();
    expect(router.state.location.href).toBe("/agents/agent-1");
  });

  it("explains why a schedule needs a person", async () => {
    const fake = await withClaire();
    fake.people = [];
    await shown(fake, { agent: "Claire", tab: "schedule" });
    await expect(disabledReason(dialogButton("Add"))).resolves.toBe(
      "Choose a person."
    );
  });

  it("shows a refused Teams change only inside the open sheet", async () => {
    const fake = fakeConnections();
    fake.connections.setStephenPlace = async () => {
      await Promise.resolve();
      throw new Error("Cannot change Teams.");
    };
    await shown(fake, { agent: "Stephen", tab: "access" });
    await press(button("Microsoft Teams"));
    await choose("Who reaches him in Microsoft Teams", "Nobody yet");
    expect(
      document.querySelector("[data-slot=sheet-body]")?.textContent
    ).toContain("Cannot change Teams.");
    expect(
      document.body.textContent.split("Cannot change Teams.")
    ).toHaveLength(2);
  });

  it("keeps Documents open until both uploads finish and retains the first failure", async () => {
    const fake = await withClaire();
    const upload = fake.connections.addAgentDocument;
    const second = Promise.withResolvers<boolean>();
    fake.connections.addAgentDocument = async (id, file) => {
      if (file.name === "terms.md") {
        await second.promise;
      }
      return await upload(id, file);
    };
    await shown(fake, { agent: "Claire" });
    await press(button("Documents"));
    await pick(
      new File(["broken"], "bad.pdf"),
      new File(["Terms"], "terms.md")
    );
    await escapeDialog();
    const refusal = "Grasp can't read this kind of file.";
    expect(document.querySelector("[role=dialog]")?.textContent).toContain(
      refusal
    );
    await act(async () => {
      second.resolve(true);
      await second.promise;
    });
    await settled();
    expect(documentsListed()).toContain("terms.md");
    expect(document.querySelector("[role=dialog]")?.textContent).toContain(
      refusal
    );
    await escapeDialog();
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });

  it("restores a removed time with Undo while Add is saving and waits for both", async () => {
    const fake = await withClaire();
    const make = fake.connections.makeAgentWake;
    await make("agent-1", {
      cron: "0 9 * * 1-5",
      personId: "user-anna",
      opening: "Read receipts.",
    });
    await shown(fake, { agent: "Claire", tab: "schedule" });
    await press(button("Remove Every weekday at 09:00, for Anna de Vries"));
    const add = Promise.withResolvers<boolean>();
    const undo = Promise.withResolvers<boolean>();
    fake.connections.makeAgentWake = async (id, input) => {
      await (input.opening === "Read receipts." ? undo : add).promise;
      return await make(id, input);
    };
    await set(field("What to ask it each time"), "Read invoices.", "input");
    await press(dialogButton("Add"));
    await press(button("Undo"));
    await act(async () => {
      add.resolve(true);
      await add.promise;
    });
    await settled();
    expect(field("What to ask it each time").value).toBe("");
    await press(dialogButton("Cancel"));
    await expect(disabledReason(dialogButton("Add"))).resolves.toBe("Saving…");
    await act(async () => {
      undo.resolve(true);
      await undo.promise;
    });
    await settled();
    expect(document.querySelector("[role=dialog]")?.textContent).toContain(
      "Read receipts."
    );
    await press(dialogButton("Cancel"));
    expect(shownRouter?.state.location.href).toBe("/agents/agent-1");
  });

  it("explains why Save needs a name and a review of conflicting instructions", async () => {
    const fake = await withClaire();
    const router = await shown(fake, { agent: "Claire" });
    await set(field("Name"), "", "input");
    await expect(disabledReason(button("Save"))).resolves.toBe(
      "Give it a name."
    );
    await set(field("Name"), "Claire", "input");
    await set(field("Instructions"), "Check overdue invoices.", "input");
    await fake.instructions.save({
      file: { scope: "agent", agentId: "agent-1" },
      change: "another-editor",
      text: "Read receipts.",
      after: 1,
    });
    await act(async () => {
      await router.invalidate({ sync: true });
    });
    await expect(disabledReason(button("Save"))).resolves.toBe(
      "Check the instructions."
    );
  });

  it("clears a failed rename when opening Documents", async () => {
    const fake = await withClaire();
    fake.connections.changeAgent = async () => {
      await Promise.resolve();
      throw new Error("Could not rename Claire.");
    };
    await shown(fake, { agent: "Claire" });
    await set(field("Name"), "Clara", "input");
    await press(button("Save"));
    expect(document.body.textContent).toContain("Could not rename Claire.");
    await press(button("Documents"));
    expect(document.querySelector("[role='dialog']")?.textContent).toContain(
      "Files Claire reads"
    );
    expect(document.body.textContent).not.toContain("Could not rename Claire.");
  });

  it("explains what Add needs and allows Escape after restoring the schedule", async () => {
    const router = await shown(await withClaire(), { agent: "Claire" });
    await press(button("Schedule"));
    await expect(disabledReason(dialogButton("Add"))).resolves.toBe(
      "Enter a question."
    );
    await set(field("What to ask it each time"), "Read invoices.", "input");
    await set(field("Time"), "", "input");
    await expect(disabledReason(dialogButton("Add"))).resolves.toBe(
      "Choose a time."
    );
    await set(field("Time"), "09:00", "input");
    await set(field("What to ask it each time"), "", "input");
    await escapeDialog();
    expect(router.state.location.href).toBe("/agents/agent-1");
  });

  it("opens a clean schedule after going back from a draft", async () => {
    const router = await shown(await withClaire(), { agent: "Claire" });
    await openTab("schedule");
    await set(field("What to ask it each time"), "Read invoices.", "input");
    await act(async () => {
      router.history.back();
      await Promise.resolve();
    });
    await settled();
    expect(router.state.location.href).toBe("/agents/agent-1");
    await press(button("Schedule"));
    expect(field("What to ask it each time").value).toBe("");
    await escapeDialog();
    expect(router.state.location.href).toBe("/agents/agent-1");
  });

  it("keeps Access open while saving the first agent's reach and shows a refusal there", async () => {
    const fake = fakeConnections();
    const save = Promise.withResolvers<never>();
    fake.connections.setStephenReach = async () => {
      await save.promise;
    };
    await shown(fake, { agent: "Stephen", tab: "access" });
    await choose("Who can talk to him", "Nobody yet");
    await escapeDialog();
    await act(async () => {
      save.reject(new Error("Could not change access."));
      await Promise.resolve();
    });
    expect(document.querySelector("[role='dialog']")?.textContent).toContain(
      "Could not change access."
    );
  });

  it("keeps a failed edit in its dialog until the person cancels", async () => {
    const fake = await withClaire();
    const save = Promise.withResolvers<never>();
    fake.connections.changeAgent = async () => {
      await save.promise;
    };
    await shown(fake, { agent: "Claire" });
    await press(await fromMenu("Edit"));
    await set(field("What it is for"), "Checks invoices.", "input");
    await escapeDialog();
    expect(document.activeElement).toBe(dialogButton("Cancel"));
    await press(dialogButton("Save"));
    await press(dialogButton("Cancel"));
    await act(async () => {
      save.reject(new Error("Could not save this job."));
      await Promise.resolve();
    });
    expect(document.querySelector("[role='dialog']")?.textContent).toContain(
      "Could not save this job."
    );
    await press(dialogButton("Cancel"));
    await press(await fromMenu("Edit"));
    expect(field("What it is for").value).toBe(claire.job);
    expect(document.body.textContent).not.toContain("Could not save this job.");
  });

  it("keeps a pending schedule open and leaves its failure behind on Cancel", async () => {
    const fake = await withClaire();
    const add = Promise.withResolvers<AgentWake>();
    fake.connections.makeAgentWake = async () => await add.promise;
    await shown(fake, { agent: "Claire" });
    await press(button("Schedule"));
    await set(field("What to ask it each time"), "Check invoices.", "input");
    await escapeDialog();
    expect(document.activeElement).toBe(dialogButton("Cancel"));
    await press(dialogButton("Add"));
    await press(dialogButton("Cancel"));
    await act(async () => {
      add.reject(new Error("Could not save this schedule."));
      await Promise.resolve();
    });
    expect(document.querySelector("[role='dialog']")?.textContent).toContain(
      "Could not save this schedule."
    );
    await press(dialogButton("Cancel"));
    expect(document.body.textContent).not.toContain(
      "Could not save this schedule."
    );
    await press(button("Documents"));
    expect(document.querySelector("[role='dialog']")?.textContent).toContain(
      "Files Claire reads"
    );
    expect(document.body.textContent).not.toContain(
      "Could not save this schedule."
    );
  });

  it("saves a picture picked in Edit only with Save, and drops it on Cancel", async () => {
    const fake = await withClaire();
    const { asked } = fake;
    await shown(fake, { agent: "Claire" });
    await press(await fromMenu("Edit"));
    await choose("Colours", "Moon");
    await press(dialogButton("Cancel"));
    const cancelled = [...asked];
    await press(await fromMenu("Edit"));
    await choose("Colours", "Moon");
    await press(dialogButton("Save"));
    expect({ cancelled, asked }).toStrictEqual({
      cancelled: [],
      asked: [
        [
          "change",
          "agent-1",
          {
            ...claire,
            face: faceOf("moon"),
          },
        ],
      ],
    });
  });

  it("saves a new name with the rest of the agent as it was", async () => {
    const fake = await withClaire();
    const { asked } = fake;
    await shown(fake, { agent: "Claire" });
    await set(field("Name"), "Clara", "input");
    await press(exactButton("Save"));
    expect(asked).toStrictEqual([
      ["change", "agent-1", { ...claire, name: "Clara" }],
    ]);
  });

  it("pauses an agent from its heading, and says it is paused", async () => {
    const fake = await withClaire();
    const { asked } = fake;
    await shown(fake, { agent: "Claire" });
    await press(await fromMenu("Pause"));
    expect(asked).toStrictEqual([["paused", "agent-1", true]]);
    expect(document.body.textContent).toContain("Paused");
  });

  it("says an agent is failing while one of its schedules couldn't run, though another ran since", async () => {
    const fake = await withClaire();
    const ask = {
      cron: "0 9 * * 1-5",
      personId: "user-anna",
      opening: "Chase invoices.",
    };
    const morning = await fake.connections.makeAgentWake("agent-1", ask);
    const evening = await fake.connections.makeAgentWake("agent-1", {
      ...ask,
      cron: "0 17 * * 1-5",
    });
    fake.fired(morning.id, "2026-11-12T08:00:00.000Z", "model.no_provider");
    fake.fired(evening.id, "2026-11-12T16:00:00.000Z", "started");
    await shown(fake, { agent: "Claire" });
    expect(document.body.textContent).toContain("Failing");
    expect(document.body.textContent).toContain("No AI provider is connected.");
  });

  it("says when a schedule first runs before it ever has, and that it hasn't yet", async () => {
    const fake = await withClaire();
    await fake.connections.makeAgentWake("agent-1", {
      cron: "0 9 * * 1-5",
      personId: "user-anna",
      opening: "Chase invoices.",
    });
    await shown(fake, { agent: "Claire" });
    expect(document.body.textContent).toContain("First run");
    await press(button("Schedule"));
    expect(document.body.textContent).toContain("No runs yet; the first is");
    await openTab("overview");
    await press(await fromMenu("Pause"));
    await press(button("Schedule"));
    expect(document.body.textContent).toContain("No runs yet.");
  });

  it("takes no name another agent has: Grasp says why over the name question asked again, which has focus", async () => {
    const fake = fakeConnections();
    const { asked } = fake;
    await shown(fake, "new");
    await sayAnswer("Answers questions about leave.");
    const afterAnswer = focusInQuestion();
    await sayAnswer("stephen");
    expect({
      afterAnswer,
      why: askedAgainWhy(),
      again: askedNow(),
      focused: focusInQuestion(),
      head: headName(),
      asked,
    }).toStrictEqual({
      afterAnswer: true,
      why: "Another agent is called stephen. What else should we call it?",
      again: "What should we call it?",
      focused: true,
      head: "New agent",
      asked: [],
    });
  });

  it("says why an answer can't be changed while the agent is being made", async () => {
    const fake = fakeConnections();
    const make = fake.connections.makeAgent;
    const held = Promise.withResolvers<boolean>();
    fake.connections.makeAgent = async (input) => {
      await held.promise;
      return await make(input);
    };
    await shown(fake, "new");
    await makeInChat({
      name: "Claire",
      instructions: claireTold,
      whose: "offered",
      make: false,
    });
    await press(button("Make agent"));
    const why = await disabledReason(button("Change: Name"));
    held.resolve(true);
    await settled();
    expect(why).toBe("The agent is being made.");
  });

  it("keeps the person's own name and instructions when the job changes to a starting point, and asks a suggested name again when the job changes", async () => {
    const fake = fakeConnections();
    const { asked } = fake;
    await shown(fake, "new");
    await makeInChat({
      name: "Claire",
      instructions: claireTold,
      whose: "offered",
      make: false,
    });
    await press(button("Change: What it does"));
    await sayAnswer("Chase unpaid invoices");
    // Nothing of the person's own replaced: straight back to the whole agent.
    const own = {
      head: headName(),
      ready: button("Make agent") instanceof HTMLButtonElement,
    };
    await press(button("Make agent"));
    expect({ own, made: asked.slice(0, 2) }).toStrictEqual({
      own: { head: "Claire", ready: true },
      made: [
        ["make", expect.objectContaining({ name: "Claire" })],
        ["told", "agent-1", claireTold],
      ],
    });
  });

  it("asks the name again when a changed starting point brings another, and when all of its names are taken", async () => {
    const fake = fakeConnections();
    await fake.connections.makeAgent({ ...claire, name: "Inbox sorter" });
    await fake.connections.makeAgent({ ...claire, name: "Mail desk" });
    await shown(fake, "new");
    await sayAnswer("Chase unpaid invoices");
    await pickRecommended();
    const suggested = headName();
    await pickRecommended();
    await pickRecommended();
    await pickRecommended();
    await press(button("What the starting point says"));
    await press(button("Change: What it does"));
    await pickAnswer("Sort the inbox");
    expect({
      suggested,
      again: askedNow(),
      offered: document.querySelectorAll(
        "[data-slot='questionnaire-item']:not([hidden]) [role='radio']"
      ).length,
    }).toStrictEqual({
      suggested: "Invoice chaser",
      again: "What should we call it?",
      // Both of its names taken: none offered, the person's own asked for.
      offered: 0,
    });
  });

  it("keeps what is typed and not yet saved while the agent is paused, and while access is open", async () => {
    const fake = await withClaire();
    const { asked } = fake;
    await shown(fake, { agent: "Claire" });
    await set(field("Instructions"), "A draft, not saved.", "input");
    // Paused: core is asked and the page read again.
    await press(await fromMenu("Pause"));
    const afterPause = field("Instructions").value;
    await press(button("Access"));
    expect(chosenIn("Who may use Claire")).toBe("Nobody yet");
    await openTab("overview");
    expect(asked.at(-1)).toStrictEqual(["paused", "agent-1", true]);
    expect([afterPause, field("Instructions").value]).toStrictEqual([
      "A draft, not saved.",
      "A draft, not saved.",
    ]);
    // And it is the draft that is saved, as its instruction file.
    await press(exactButton("Save"));
    expect(asked.at(-1)).toStrictEqual([
      "told",
      "agent-1",
      "A draft, not saved.",
    ]);
  });

  it("adds a time an agent works on its own, as a schedule core keeps, and pauses and removes it", async () => {
    const fake = fakeConnections();
    const { asked } = fake;
    await shown(fake, { agent: "Stephen" });
    await press(button("Schedule"));
    expect(
      document.querySelector('[role="dialog"]')?.contains(field("Time"))
    ).toBeTruthy();
    await set(field("Time"), "07:30", "input");
    await set(
      field("What to ask it each time"),
      " Look for invoices that are overdue. ",
      "input"
    );
    await press(exactButton("Add"));
    expect(asked).toStrictEqual([
      [
        "wake",
        "organization",
        {
          cron: "30 7 * * 1-5",
          personId: "user-anna",
          opening: "Look for invoices that are overdue.",
        },
      ],
    ]);
    // Shown in words, for whom and with what it is asked.
    expect(document.body.textContent).toContain(
      "For Anna de Vries: Look for invoices that are overdue."
    );

    await press(rowSwitch("Every weekday at 07:30"));
    await press(button("Remove Every weekday at 07:30, for Anna de Vries"));
    expect(asked.slice(1)).toStrictEqual([
      ["wake paused", "wake-1", true],
      ["wake deleted", "wake-1"],
    ]);
    expect(document.body.textContent).not.toContain("Every weekday at 07:30");
  });

  it("keeps what is typed of a new time while the rhythm changes and when core refuses it", async () => {
    const fake = fakeConnections();
    const { asked } = fake;
    await shown(fake, { agent: "Stephen", tab: "schedule" });

    await set(field("What to ask it each time"), "refuse this", "input");
    await choose("How often", "Every Monday");
    expect(field("What to ask it each time").value).toBe("refuse this");
    // Core refuses it: still there to be corrected, and said why.
    await press(exactButton("Add"));
    expect(asked.at(-1)).toMatchObject([
      "wake",
      "organization",
      { cron: "0 9 * * 1", opening: "refuse this" },
    ]);
    expect(field("What to ask it each time").value).toBe("refuse this");
    expect(document.body.textContent).toContain(
      "This schedule can't be saved. Choose a time in the future, a person, and what to ask."
    );
  });

  it("shows the time zone a wake-up was made in, by its name", async () => {
    const fake = fakeConnections();
    await shown(fake, { agent: "Stephen", tab: "schedule" });

    await set(field("What to ask it each time"), "Check the inbox.", "input");
    await press(exactButton("Add"));
    const row = [...document.querySelectorAll("li")].find((each) =>
      each.textContent?.includes("Every weekday at 09:00")
    );
    // Europe/Amsterdam, as the page's language names it.
    expect(row?.textContent).toContain("Central European Time");
  });

  it("saves each edit over the agent as core has it now, never undoing what another edit saved", async () => {
    const fake = await withClaire();
    const { asked } = fake;
    await shown(fake, { agent: "Claire" });

    await set(field("Instructions"), "Only invoices over 30 days.", "input");
    await set(field("Name"), "Clara", "input");
    expect(document.querySelector("h1")?.textContent).toBe("Claire");
    await press(exactButton("Model: picked in the chat"));
    const job = "Checks invoices.";
    await set(field("What it is for"), job, "input");
    await press(dialogButton("Save"));
    expect(field("Name").value).toBe("Clara");
    await press(exactButton("Save"));
    expect(asked).toStrictEqual([
      ["change", "agent-1", { ...claire, job }],
      ["change", "agent-1", { ...claire, job, name: "Clara" }],
      ["told", "agent-1", "Only invoices over 30 days."],
    ]);
  });

  it("gives an agent the files an admin picks, each with its name and content, lists them, and removes one", async () => {
    const fake = await withClaire();
    const { asked } = fake;
    await shown(fake, { agent: "Claire" });
    await press(button("Documents"));
    await pick(
      new File(["# Close\n\nTwo signatures."], "Close checklist.md"),
      new File(["Net 30."], "Terms.txt")
    );
    const listed = document.body.textContent;
    await press(button("Remove Close checklist.md"));
    // It asks first: a removed document can't be put back without its file.
    await press(button("Remove"));
    expect({
      asked,
      listed: [
        listed.includes("Close checklist.md"),
        listed.includes("Terms.txt"),
      ],
      // The agent's documents, as their list has them once core kept them.
      after: [
        documentsListed().includes("Close checklist.md"),
        documentsListed().includes("Terms.txt"),
      ],
      // The warning is visible where the files are added.
      warned: listed.includes("Anyone who may ask it can learn what they say."),
    }).toStrictEqual({
      asked: [
        [
          "document",
          "agent-1",
          "Close checklist.md",
          "# Close\n\nTwo signatures.",
        ],
        ["document", "agent-1", "Terms.txt", "Net 30."],
        ["document removed", "agent-1", "document-1"],
      ],
      listed: [true, true],
      after: [false, true],
      warned: true,
    });
  });

  it("says why a file wasn't taken, and keeps the others", async () => {
    const fake = await withClaire();
    const { asked } = fake;
    await shown(fake, { agent: "Claire" });
    await press(button("Documents"));
    await pick(
      new File(["a"], "a.md"),
      new File(["not a PDF"], "policy.pdf"),
      new File(["c"], "c.md")
    );
    // Each file is sent on its own: one core refuses stops none of the rest.
    expect({
      asked: asked.map((each) => each[2]),
      said: document.body.textContent.includes(
        "Grasp can't read this kind of file. Add a PDF, Word (.docx), Excel (.xlsx), Markdown, text, CSV or JSON file."
      ),
      kept: ["a.md", "c.md"].map((file) => documentsListed().includes(file)),
    }).toStrictEqual({
      asked: ["a.md", "policy.pdf", "c.md"],
      said: true,
      kept: [true, true],
    });
  });

  it("never sends core a file larger than it takes, or of a type it doesn't, and says why", async () => {
    const fake = await withClaire();
    const { asked } = fake;
    await shown(fake, { agent: "Claire" });
    await press(button("Documents"));
    const large = new File(["a"], "large.md");
    Object.defineProperty(large, "size", { value: chatFileMaxBytes + 1 });
    await pick(large);
    const tooLarge = document.body.textContent.includes(
      "large.md is too large."
    );
    await pick(new File(["MZ"], "tool.exe"));
    expect({
      asked,
      tooLarge,
      unsupported: document.body.textContent.includes(
        "tool.exe is not a kind of file this takes."
      ),
    }).toStrictEqual({ asked: [], tooLarge: true, unsupported: true });
  });

  it("refuses instructions their save would refuse, counted as it counts them, before anything is made", async () => {
    const fake = fakeConnections();
    const { asked } = fake;
    const router = await shown(fake, "new");
    // Under the limit as typed, over it once each & is escaped.
    const typed = `${"&".repeat(10)}${"x".repeat(7980)}`;
    await makeInChat({ name: "Claire", instructions: typed, whose: "offered" });
    expect({
      length: typed.length,
      asked,
      at: router.state.location.pathname,
      said: document.body.textContent.includes(
        "These instructions are too long. Shorten them."
      ),
    }).toStrictEqual({ length: 7990, asked: [], at: "/", said: true });
  });

  it("keeps instructions it couldn't save while their file can't be read either, shows them once it can, and drops them once saved", async () => {
    const fake = fakeConnections();
    fake.outOfReach.saves = 1;
    await shown(fake, "new");
    // The Brain still out of reach as its page opens: no file read, for
    // either agent.
    fake.outOfReach.reads = 2;
    await makeInChat({
      name: "Claire",
      instructions: claireTold,
      whose: "offered",
    });
    const unreadable = document.body.textContent.includes("Not shown");
    /** The agent's page, opened again, as the address it was sent to. */
    const reopened = async (): Promise<void> => {
      act(() => {
        root?.unmount();
        toast.dismiss();
      });
      document.body.replaceChildren();
      await shown(fake, { agent: "Claire" });
    };
    await reopened();
    const readable = {
      text: field("Instructions").value,
      said: saysOutOfReach(),
    };
    await press(exactButton("Save"));
    await reopened();
    expect({
      unreadable,
      readable,
      afterSave: { text: field("Instructions").value, said: saysOutOfReach() },
      saved: await fake.instructions.read({
        scope: "agent",
        agentId: "agent-1",
      }),
    }).toStrictEqual({
      unreadable: true,
      readable: { text: claireTold, said: true },
      // Saved, nothing is handed over again: the editor shows the file.
      afterSave: { text: claireTold, said: false },
      saved: { version: 1, text: claireTold },
    });
  });

  it("keeps instructions it couldn't save through reads of the agent's page that aren't opened, as a link pointed at reads it, and offers them on opening", async () => {
    const fake = fakeConnections();
    fake.outOfReach.saves = 1;
    await shown(fake, "new");
    // The file out of reach as its page opens: the editor isn't shown.
    fake.outOfReach.reads = 2;
    await makeInChat({
      name: "Claire",
      instructions: claireTold,
      whose: "offered",
    });
    act(() => {
      root?.unmount();
      toast.dismiss();
    });
    document.body.replaceChildren();
    // Elsewhere, its link pointed at and left: its page read, not opened.
    const router = await shown(fake, "new");
    await act(async () => {
      await router.preloadRoute({
        to: "/agents/$agent",
        params: { agent: "agent-1" },
        search: { tab: "overview" },
      });
    });
    act(() => {
      root?.unmount();
      toast.dismiss();
    });
    document.body.replaceChildren();
    await shown(fake, { agent: "Claire" });
    expect({
      text: field("Instructions").value,
      said: saysOutOfReach(),
    }).toStrictEqual({ text: claireTold, said: true });
  });

  it("removes the unfinished company agent before making it personal on retry", async () => {
    const fake = fakeConnections();
    fake.outOfReach.reach = 1;
    await shown(fake, "new");
    await makeInChat({
      name: "Claire",
      instructions: claireTold,
      whose: "offered",
    });
    await press(button("Change: Who may ask it"));
    await pickAnswer("Just for me");
    await press(button("Make agent"));
    expect(fake.asked).toStrictEqual([
      ["make", expect.objectContaining({ name: "Claire" })],
      ["told", "agent-1", claireTold],
      ["reach", "agent-1", true, { who: "everyone" }],
      ["deleted", "agent-1"],
      ["make own", expect.objectContaining({ name: "Claire" })],
      ["told", "agent-1", claireTold],
    ]);
  });

  it("makes the agent all the same when its instructions can't be saved, opens them on its page unsaved with why, and saves them once on a press", async () => {
    const fake = fakeConnections();
    const { asked } = fake;
    fake.outOfReach.saves = 1;
    const router = await shown(fake, "new");
    await makeInChat({
      name: "Claire",
      instructions: claireTold,
      whose: "offered",
    });
    // Its page, as the address it was sent to opens it.
    const at = router.state.location.href;
    const shownThen = {
      text: field("Instructions").value,
      said: saysOutOfReach(),
    };
    await press(exactButton("Save"));
    expect({
      at,
      shownThen,
      asked,
      saved: await fake.instructions.read({
        scope: "agent",
        agentId: "agent-1",
      }),
      saidAfter: saysOutOfReach(),
    }).toStrictEqual({
      at: "/agents/agent-1",
      shownThen: { text: claireTold, said: true },
      asked: [
        ["make", expect.objectContaining({ name: "Claire" })],
        ["told", "agent-1", claireTold],
        // For everyone, as offered.
        ["reach", "agent-1", true, { who: "everyone" }],
        ["told", "agent-1", claireTold],
      ],
      saved: { version: 1, text: claireTold },
      saidAfter: false,
    });
  });

  it("makes an agent of the person's own for someone who isn't an admin, in colours of its own, never asking whom it is for, and opens its page", async () => {
    const fake = fakeConnections();
    const { asked } = fake;
    const router = await shown(fake, "new", false);
    await makeInChat({
      name: "Claire",
      instructions: claireTold,
      whose: "unasked",
    });
    // Described in the person's own words, its colours offered as they
    // were: its own from its name, never Stephen's.
    const own = faceOf(paletteFrom("Claire"));
    expect({
      stephens: own === faceOf(stephensPalette),
      asked,
      page: router.state.location.href,
    }).toStrictEqual({
      stephens: false,
      asked: [
        ["make own", expect.objectContaining({ name: "Claire", face: own })],
        ["told", "agent-1", claireTold],
      ],
      page: "/agents/agent-1",
    });
  });

  it("offers an admin no agent of their own while the company has them off", async () => {
    const fake = fakeConnections();
    await shown(fake, "new-own-off");
    await sayAnswer("Chases unpaid invoices.");
    await sayAnswer("Claire");
    await pickRecommended();
    // Whom it is for: the company's people, never just the admin.
    expect(answer("Everyone in the company")).toBeInstanceOf(HTMLElement);
    expect(() => answer("Just for me")).toThrow("No answer Just for me");
    // Nor taken when its words are typed.
    await sayAnswer("Just for me");
    expect({ why: askedAgainWhy(), again: askedNow() }).toStrictEqual({
      why: "Pick one of the answers, please.",
      again: "Who may ask it?",
    });
  });

  it("takes no words of one's own for the colours or when it works, asking again why", async () => {
    const fake = fakeConnections();
    await shown(fake, "new");
    await sayAnswer("Chases unpaid invoices.");
    await sayAnswer("Claire");
    await sayAnswer("Turquoise");
    const colours = { why: askedAgainWhy(), again: askedNow() };
    await pickRecommended();
    await pickRecommended();
    await sayAnswer("Now and then");
    expect({
      colours,
      schedule: { why: askedAgainWhy(), again: askedNow() },
    }).toStrictEqual({
      colours: {
        why: "Pick one of the colours, please.",
        again: "Which colours should it have?",
      },
      schedule: {
        why: "Pick one of the answers, please.",
        again: "Should it work on its own?",
      },
    });
  });

  it("puts focus on the whole agent when it is reached, and asks when it works once Just for me becomes everyone", async () => {
    const fake = fakeConnections();
    await shown(fake, "new");
    await makeInChat({
      name: "Claire",
      instructions: claireTold,
      whose: "mine",
      make: false,
    });
    const reached = summaryFocused();
    await press(button("Change: Who may ask it"));
    await pickAnswer("Everyone in the company");
    // Skipped for one just for the person: asked before the whole agent.
    const asked = askedNow();
    await pickRecommended();
    expect({ reached, asked, back: summaryFocused() }).toStrictEqual({
      reached: "Here is Claire. Make it, or change an answer first.",
      asked: "Should it work on its own?",
      back: "Here is Claire. Make it, or change an answer first.",
    });
  });

  it("drops a starting point's name and words when its job becomes the person's own, keeping their own words after", async () => {
    const fake = fakeConnections();
    const { asked } = fake;
    await shown(fake, "new");
    await sayAnswer("Chase unpaid invoices");
    await pickRecommended();
    await pickRecommended();
    await pickRecommended();
    await pickRecommended();
    await press(button("What the starting point says"));
    await press(button("Change: What it does"));
    await sayAnswer("Chases late payments.");
    // Its name was only a suggestion for the starting point: asked again.
    const name = askedNow();
    await sayAnswer("Claire");
    // The starting point's words went with it: asked again, with none kept.
    const words = {
      asked: askedNow(),
      keep: button("Nothing more").textContent,
    };
    await sayAnswer(claireTold);
    await press(button("Change: What it does"));
    await sayAnswer("Chases unpaid bills.");
    const kept = summaryFocused();
    await press(button("Make agent"));
    expect({ name, words, kept, made: asked.slice(0, 2) }).toStrictEqual({
      name: "What should we call it?",
      words: {
        asked: "Anything it should always know? Say it in your own words.",
        keep: "Nothing more",
      },
      kept: "Here is Claire. Make it, or change an answer first.",
      made: [
        [
          "make",
          expect.objectContaining({
            name: "Claire",
            job: "Chases unpaid bills.",
          }),
        ],
        ["told", "agent-1", claireTold],
      ],
    });
  });

  it("leaves a starting point's agent with no words of its own when Nothing more is pressed", async () => {
    const fake = fakeConnections();
    const { asked } = fake;
    await shown(fake, "new");
    await sayAnswer("Chase unpaid invoices");
    await pickRecommended();
    await pickRecommended();
    await pickRecommended();
    await pickRecommended();
    await press(button("Nothing more"));
    await press(button("Make agent"));
    // Made and reaching everyone, and given no instruction file.
    expect(asked.map(([call]) => call)).toStrictEqual(["make", "reach"]);
  });

  it("lets an admin make an agent just for themselves instead of one for the company", async () => {
    const fake = fakeConnections();
    const { asked } = fake;
    await shown(fake, "new");
    // Just for me: never asked when it works on its own.
    await makeInChat({
      name: "Claire",
      instructions: claireTold,
      whose: "mine",
    });
    expect(asked).toStrictEqual([
      ["make own", expect.objectContaining({ name: "Claire" })],
      ["told", "agent-1", claireTold],
    ]);
  });

  it("shows a person's own agent as theirs alone, with no audience, classes or schedule to set, and saves what they change", async () => {
    const fake = fakeConnections();
    const { connections, asked } = fake;
    await connections.makeOwnAgent(claire);
    asked.length = 0;
    await shown(fake, { agent: "Claire" });
    const text = document.body.textContent;
    await set(field("Name"), "Clara", "input");
    await press(exactButton("Save"));
    await openTab("access");
    const access = choice("Who may use Clara");
    await openTab("schedule");
    expect({
      alone: text.includes("Just for you"),
      access,
      schedule: document.querySelector(
        "button[aria-label='Schedule'], [role='dialog']"
      ),
      asked,
    }).toStrictEqual({
      alone: true,
      access: null,
      schedule: null,
      asked: [["change", "agent-1", { ...claire, name: "Clara" }]],
    });
  });

  it("offers a person's own agent to the company from its page, and takes the offer back", async () => {
    const fake = fakeConnections();
    const { connections, asked } = fake;
    await connections.makeOwnAgent(claire);
    asked.length = 0;
    await shown(fake, { agent: "Claire" });
    await press(await fromMenu("Sharing"));
    await press(settingSwitch("Offer to the company"));
    const offered = document.body.textContent.includes("Offered on");
    await press(settingSwitch("Offer to the company"));
    expect({ offered, asked }).toStrictEqual({
      offered: true,
      asked: [
        ["offer", "agent-1", true],
        ["offer", "agent-1", false],
      ],
    });
  });

  it("offers no company agent to the company", async () => {
    const fake = await withClaire();
    await shown(fake, { agent: "Claire" });
    await fromMenu("Edit");
    expect(menuItem("Sharing")).toBeUndefined();
  });

  it("suggests Google Workspace from its Dutch description", async () => {
    i18n.loadAndActivate({ locale: "nl", messages: dutch });
    const fake = await withClaire();
    await fake.instructions.save({
      file: { scope: "agent", agentId: "agent-1" },
      change: "told-again",
      text: "Bestanden ordenen.",
      after: 1,
    });
    await shown(fake, { agent: "Claire" });
    await press(button("Apps"));
    await press(button("Google Workspace toevoegen"));
    expect(fake.asked.at(-1)?.slice(0, 4)).toStrictEqual([
      "app",
      "agent-1",
      "native:google",
      true,
    ]);
  });

  it("suggests the apps its instructions point to, adds a connected one on a press, and leads to connecting one that isn't", async () => {
    const fake = await withClaire();
    const { asked } = fake;
    await fake.instructions.save({
      file: { scope: "agent", agentId: "agent-1" },
      change: "told-again",
      text: "Send each reminder by mail, and keep the deals in HubSpot.",
      after: 1,
    });
    await shown(fake, { agent: "Claire" });
    await press(button("Apps"));
    const connect = document.querySelector("a[aria-label='Connect HubSpot']");
    const before = asked.length;
    await press(button("Add Google Workspace"));
    expect({
      suggested: [
        document.body.textContent.includes(
          "Suggested for Claire: connect it first"
        ),
        connect?.getAttribute("href"),
      ],
      asked: asked.slice(before).map((each) => each.slice(0, 4)),
    }).toStrictEqual({
      suggested: [true, "/connectors/composio%3Ahubspot"],
      asked: [["app", "agent-1", "native:google", true]],
    });
  });

  it("opens the Orb look popover to save a new palette immediately, and keeps the first agent's Orb fixed", async () => {
    const fake = await withClaire();
    const { asked } = fake;
    await shown(fake, { agent: "Claire" });

    await press(button("Change colours"));
    const group = document.querySelector('fieldset[aria-label="Colours"]');
    const choices = [...(group?.querySelectorAll("button") ?? [])].map(
      (each) => each.getAttribute("aria-label") ?? ""
    );
    await press(button("Ocean"));

    const afterPick = {
      choices,
      evergreenOffered: choices.includes("Evergreen"),
      orbPalette: document.querySelector<HTMLElement>(
        '[data-slot="agent-orb-trigger"] [data-slot="agent-orb"]'
      )?.dataset.palette,
      popoverOpen: document.querySelector('[data-slot="popover-content"]'),
      asked: [...asked],
    };

    act(() => {
      root?.unmount();
      toast.dismiss();
    });
    document.body.replaceChildren();
    await shown(fake, { agent: "Stephen" });

    expect({
      ...afterPick,
      firstTrigger: document.querySelector('[data-slot="agent-orb-trigger"]'),
      firstPalette: document.querySelector<HTMLElement>(
        '[data-slot="agent-orb"]'
      )?.dataset.palette,
    }).toStrictEqual({
      choices: [
        "Meadow",
        "Ember",
        "Amber",
        "Ocean",
        "Moon",
        "Dusk",
        "Sage",
        "Clay",
      ],
      evergreenOffered: false,
      orbPalette: "ocean",
      popoverOpen: null,
      asked: [["change", "agent-1", { ...claire, face: faceOf("ocean") }]],
      firstTrigger: null,
      firstPalette: "evergreen",
    });
  });

  it("toggles the Activity panel with a calm empty state or recent runs, and closes cleanly", async () => {
    const fake = await withClaire();
    await shown(fake, { agent: "Claire" });

    expect(
      document.querySelector('[data-slot="agent-activity-panel"]')
    ).toBeNull();

    await press(button("Activity"));
    const emptyPanel = document.querySelector(
      '[data-slot="agent-activity-panel"]'
    )?.textContent;
    expect(button("Activity").getAttribute("aria-pressed")).toBe("true");

    await press(button("Close activity"));
    const closedByButton = document.querySelector(
      '[data-slot="agent-activity-panel"]'
    );

    const wake = await fake.connections.makeAgentWake("agent-1", {
      cron: "0 9 * * 1-5",
      personId: "user-anna",
      opening: "Chase invoices.",
    });
    fake.fired(wake.id, "2026-11-12T08:00:00.000Z", "started");
    await act(async () => {
      await shownRouter?.invalidate({ sync: true });
    });

    await press(button("Activity"));
    const withRuns = document.querySelector(
      '[data-slot="agent-activity-panel"]'
    )?.textContent;

    await press(button("Activity"));
    const closedByToggle = document.querySelector(
      '[data-slot="agent-activity-panel"]'
    );

    expect({
      emptyTitle: emptyPanel?.includes("No activity yet"),
      emptyDetail: emptyPanel?.includes(
        "As Claire works on tasks, updates will appear here."
      ),
      closedByButton,
      ranOnSchedule: withRuns?.includes("Ran on its schedule"),
      closedByToggle,
      pressedAfterClose: button("Activity").getAttribute("aria-pressed"),
    }).toStrictEqual({
      emptyTitle: true,
      emptyDetail: true,
      closedByButton: null,
      ranOnSchedule: true,
      closedByToggle: null,
      pressedAfterClose: "false",
    });
  });

  it("reverts the Orb palette without nodding on a failed save, keeps unfocused swatches still, and disables the trigger while saving", async () => {
    const fake = await withClaire();
    const save = fake.connections.changeAgent;
    const held = Promise.withResolvers<boolean>();
    let failNext = true;
    fake.connections.changeAgent = async (id, input) => {
      if (failNext) {
        await held.promise;
        throw new Error("Could not save colours.");
      }
      await save(id, input);
    };
    await shown(fake, { agent: "Claire" });

    await press(button("Change colours"));
    const group = document.querySelector('fieldset[aria-label="Colours"]');
    // PopoverContent focuses the first swatch on open; at most one swatch is live at a time.
    const swatchesOnOpen = [
      ...(group?.querySelectorAll<HTMLElement>('[data-slot="agent-orb"]') ??
        []),
    ];
    const liveOnOpen = swatchesOnOpen.filter(
      (orb) => orb.dataset.live !== undefined
    ).length;
    const stillOnOpen = swatchesOnOpen.length - liveOnOpen;
    await act(async () => {
      button("Ember").dispatchEvent(
        new PointerEvent("pointerover", { bubbles: true })
      );
      await Promise.resolve();
    });
    const emberLiveOnHover =
      button("Ember").querySelector<HTMLElement>('[data-slot="agent-orb"]')
        ?.dataset.live !== undefined;
    await press(button("Ember"));

    // While the save is in flight, the trigger is disabled and cannot reopen the popover.
    const triggerDuringSave = document.querySelector<HTMLButtonElement>(
      '[data-slot="agent-orb-trigger"]'
    );
    const disabledWhileSaving = triggerDuringSave?.disabled;
    if (triggerDuringSave !== null) {
      await press(triggerDuringSave);
    }
    const popoverWhileDisabled = document.querySelector(
      '[data-slot="popover-content"]'
    );

    // Reject the save: colour reverts to evergreen and no nod fires.
    await act(async () => {
      held.resolve(true);
      await held.promise;
    });
    await settled();

    const afterFailure = {
      liveOnOpen,
      stillOnOpen,
      emberLiveOnHover,
      disabledWhileSaving,
      popoverWhileDisabled,
      errorShown: document.body.textContent.includes("Could not save colours."),
      paletteAfterFailure: document.querySelector<HTMLElement>(
        '[data-slot="agent-orb-trigger"] [data-slot="agent-orb"]'
      )?.dataset.palette,
      nodsAfterFailure: document.querySelector<HTMLElement>(
        '[data-slot="agent-orb-trigger"]'
      )?.dataset.nods,
    };

    // A subsequent succeeding save updates the palette and nods once.
    failNext = false;
    await press(button("Change colours"));
    await press(button("Ocean"));

    expect({
      ...afterFailure,
      paletteAfterSuccess: document.querySelector<HTMLElement>(
        '[data-slot="agent-orb-trigger"] [data-slot="agent-orb"]'
      )?.dataset.palette,
      nodsAfterSuccess: document.querySelector<HTMLElement>(
        '[data-slot="agent-orb-trigger"]'
      )?.dataset.nods,
    }).toStrictEqual({
      liveOnOpen: 1,
      stillOnOpen: 7,
      emberLiveOnHover: true,
      disabledWhileSaving: true,
      popoverWhileDisabled: null,
      errorShown: true,
      paletteAfterFailure: "evergreen",
      nodsAfterFailure: "0",
      paletteAfterSuccess: "ocean",
      nodsAfterSuccess: "1",
    });
  });

  it("closes the docked Activity panel on Escape returning focus to its trigger, without stealing Escape from an open dialog", async () => {
    const fake = await withClaire();
    await shown(fake, { agent: "Claire" });

    await press(button("Activity"));
    // Open Documents dialog while Activity is open: Escape closes the dialog only.
    await press(button("Documents"));
    await escapeDialog();
    const activityAfterDialogEscape =
      document.querySelector('[data-slot="agent-activity-panel"]') !== null;

    // Focus inside the Activity panel and press Escape: closes panel and returns focus to Activity trigger.
    const closeButton = button("Close activity");
    await act(async () => {
      closeButton.focus();
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      await Promise.resolve();
    });
    await settled();

    expect({
      activityAfterDialogEscape,
      activityAfterEscape: document.querySelector(
        '[data-slot="agent-activity-panel"]'
      ),
      focusedBackOnTrigger: document.activeElement === button("Activity"),
    }).toStrictEqual({
      activityAfterDialogEscape: true,
      activityAfterEscape: null,
      focusedBackOnTrigger: true,
    });
  });

  it("opens Activity in a Sheet instead of a docked card when the page container is narrow", async () => {
    const fake = await withClaire();
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function mockRect(this: HTMLElement) {
        return this.dataset.slot === "agent-page"
          ? new DOMRect(0, 0, 720, 800)
          : new DOMRect();
      });
    try {
      await shown(fake, { agent: "Claire" });
      await press(button("Activity"));
      expect({
        dockedCard: document.querySelector(
          '[data-slot="agent-activity-panel"]'
        ),
        sheetTitle: document.querySelector('[data-slot="sheet-title"]')
          ?.textContent,
        sheetBody: document
          .querySelector('[data-slot="sheet-body"]')
          ?.textContent?.includes("No activity yet"),
      }).toStrictEqual({
        dockedCard: null,
        sheetTitle: "Activity",
        sheetBody: true,
      });
    } finally {
      rectSpy.mockRestore();
    }
  });
});
