// @vitest-environment happy-dom
import type { ListedConnection } from "@grasp-os/shared/connections";
import type { ConnectionEvent } from "@grasp-os/shared/connector-events";
import type { EventSource } from "@grasp-os/shared/event-sources";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { roleErrors } from "@grasp-os/shared/roles";
import type { StartPrefill } from "@grasp-os/shared/start-prefill";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import type { WorkflowStartForm } from "@grasp-os/shared/workflow-resources";
import type {
  TriggerArrival,
  WorkflowTrigger,
} from "@grasp-os/shared/workflow-triggers";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { messages as dutch } from "../locales/nl/messages.po";
import { WorkflowTriggers } from "./workflow-triggers.tsx";

// When a workflow runs, in its Settings, against core's workflowResources.triggers as
// the page reaches them over RPC, faked: a stopped schedule says so, and
// its owner turns it on again; a builder turns another's trigger off and
// deletes it only once they confirm; a builder adds a schedule, an email
// and a connection's event, from the events its connection reports, with
// exactly the configuration picked, what its runs start with included;
// anyone else is offered nothing to change.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every reply already on its way arrive. */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await Promise.resolve();
  }
};

const base = {
  workflowId: "workflow-1",
  createdAt: "2026-10-30T09:00:00.000Z",
  start: "active" as const,
  events: null,
  eventAction: null,
  eventDescription: null,
  eventChanged: false,
};

const stoppedSchedule: WorkflowTrigger = {
  ...base,
  id: "trigger-stopped",
  kind: "schedule",
  owner: "me",
  principal: "me",
  enabled: true,
  config: {
    schedule: { cron: "0 9 * * 1-5", timeZone: "Europe/Berlin" },
    input: {},
    missedOccurrences: "coalesce",
  },
  nextAt: null,
  address: null,
  source: null,
  stopped: true,
};

const othersMail: WorkflowTrigger = {
  ...base,
  id: "trigger-mail",
  kind: "connector",
  owner: "someone-else",
  principal: "someone-else",
  enabled: true,
  config: {
    connection: { connectionId: connectionIdSchema.parse("connection-ms") },
    event: "m365.mail.received",
    input: { fields: {}, defaults: {} },
  },
  nextAt: null,
  address: null,
  source: null,
  stopped: false,
  events: "active",
  eventAction: "users.messages.list",
  eventDescription: "New mail arrives in a mailbox",
};

const ownMail: WorkflowTrigger = {
  ...base,
  id: "trigger-email",
  kind: "email",
  owner: "me",
  principal: "me",
  enabled: true,
  config: { input: { fields: {}, defaults: {} }, name: "Invoices" },
  nextAt: null,
  address: "t-abcdefghijklmnopqrstuvwxyz",
  source: null,
  stopped: false,
};

const shop: EventSource = {
  id: "source-shop",
  name: "Shop system",
  createdAt: "2026-10-01T09:00:00.000Z",
  createdBy: "admin",
  delivery: null,
  activity: null,
  workflows: null,
};

const ownWebhook: WorkflowTrigger = {
  ...base,
  id: "trigger-webhook",
  kind: "webhook",
  owner: "me",
  principal: "me",
  enabled: true,
  config: { source: shop.id, type: "order.paid" },
  nextAt: null,
  address: null,
  source: { id: shop.id, name: shop.name, deleted: false },
  stopped: false,
};

const connection = (
  id: string,
  provider: string,
  accountName: string | null,
  { name = provider, source = "native" }: Partial<ListedConnection> = {}
): ListedConnection => ({
  id,
  source,
  provider,
  name,
  scope: "shared",
  status: "active",
  ownerUserId: null,
  connectedBy: "admin",
  connectedByName: "Admin",
  accountName,
  createdAt: "2026-10-01T09:00:00.000Z",
});

/** How often the triggers last shown were read. */
let listReads = 0;

/** A CRM's events, as its connector declares them. */
const dealWon: ConnectionEvent = {
  type: "sample-deals/deal.won",
  description: "A deal is won",
  action: "deals.list",
  resource: "none",
};
const pipelineDealWon: ConnectionEvent = {
  type: "sample-deals/pipeline.deal.won",
  description: "A deal in a pipeline is won",
  action: "pipelines.deals.list",
  resource: "required",
};

/** The events each connection reports, as core lists them: a fresh copy per test. */
const reportedAtFirst = (): Record<string, ConnectionEvent[]> => ({
  "connection-ms": [
    {
      type: "m365.mail.received",
      description: "New mail arrives in a mailbox",
      action: "users.messages.list",
      resource: "optional",
    },
    {
      type: "m365.file.created",
      description: "A new file is created in a drive",
      action: "drives.items.children.list",
      resource: "optional",
    },
  ],
  "connection-crm": [dealWon, pipelineDealWon],
});

/** The connections Connect lists, when a test lists others than `shown`'s. */
let connectionsListed: ListedConnection[] | undefined;

/** What each connection reports now; one with none, none. */
let reported = reportedAtFirst();

/** The connections whose events core can't read the next time it is asked. */
let unreadOnce = new Set<string>();

/** Why core refuses to list each connection's events, for good, if it does. */
let refusedFor: Record<string, Error> = {};

/** What the live version asks for as a run starts: undefined when core can't say. */
let startArgs: Record<string, unknown> | undefined = {
  type: "object",
  properties: {},
};

/** What the draft asks for, where that is something else. */
let draftArgs: Record<string, unknown> | undefined;

/** The workflow's live version, and whether it is paused. */
let live: number | null = 2;
let paused = false;
let unapproved: number | undefined = 0;

/** What came in at each address, or undefined when core can't say; and which were asked for. */
let arrived: TriggerArrival[] | undefined = [];
let arrivalReads: string[] = [];

/** What a link fills Start in with. */
let prefill: StartPrefill | undefined;

/** Each time the page heard whether one is being set up. */
let setsUp: boolean[] = [];

/** Whether the list of what starts the workflow can't be read. */
let listUnread = false;
/** What a read of the triggers waits for before it answers. */
let listHeld: Promise<unknown> = Promise.resolve();

/** How often whom a person's field may name is read, and whether that fails. */
let peopleReads = 0;
let peopleUnread = false;

/** What each connection's answer waits for, if it is held back. */
let heldFor = new Map<string, Promise<boolean>>();

/**
 * Holds back core's answers for connection `connectionId` until the
 * returned function lets them go, and lets what follows settle.
 */
const hold = (connectionId: string): (() => Promise<void>) => {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  heldFor.set(connectionId, promise);
  return async () => {
    await act(async () => {
      resolve(true);
      await settled();
    });
  };
};

/**
 * The triggers for `me` (a builder when `builder`), listing `listed`, with
 * Connect down when `connectFails`, in an organization whose inbox is
 * `inbox`: what core was asked to do.
 */
const shown = async (
  builder: boolean,
  connectFails = false,
  changeFails = false,
  listed: readonly WorkflowTrigger[] = [stoppedSchedule, othersMail],
  sources: readonly EventSource[] = [shop],
  inbox: string | null = "acme@inbound.grasp.test",
  admin = false
): Promise<unknown[]> => {
  const asked: unknown[] = [];
  listReads = 0;
  const triggers = {
    list: async () => {
      listReads += 1;
      await listHeld;
      if (listUnread) {
        throw new Error("Core isn't answering.");
      }
      return await Promise.resolve(listed);
    },
    connectionEvents: async (_workflow: string, connectionId: string) => {
      await Promise.resolve();
      await heldFor.get(connectionId);
      if (unreadOnce.delete(connectionId)) {
        throw new Error("Connect isn't answering.");
      }
      const refusal = refusedFor[connectionId];
      if (refusal !== undefined) {
        throw refusal;
      }
      return reported[connectionId] ?? [];
    },
    create: async (input: unknown) => {
      await Promise.resolve();
      asked.push({ create: input });
      if (changeFails) {
        // As core refuses a config: its message, and what is wrong where.
        throw Object.assign(new Error("The trigger couldn't be read back."), {
          details: { issues: ["config.input.report: Expected a string."] },
        });
      }
      return stoppedSchedule;
    },
    arrivals: async (id: string) => {
      await Promise.resolve();
      arrivalReads.push(id);
      if (arrived === undefined) {
        throw new Error("Core isn't answering.");
      }
      return arrived;
    },
    update: async (id: string, config: unknown) => {
      await Promise.resolve();
      asked.push({ update: id, config });
      if (changeFails) {
        throw new Error("The trigger couldn't be read back.");
      }
      return stoppedSchedule;
    },
    setEnabled: async (id: string, enabled: boolean) => {
      await Promise.resolve();
      asked.push({ setEnabled: id, enabled });
      if (changeFails) {
        throw new Error("The trigger couldn't be read back.");
      }
      return stoppedSchedule;
    },
    delete: async (id: string) => {
      await Promise.resolve();
      asked.push({ delete: id });
    },
  };
  const workflowResources = {
    triggers,
    sources: { list: async () => await Promise.resolve(sources) },
    startForm: async (
      _workflow: string,
      of: "live" | "draft"
    ): Promise<WorkflowStartForm> => {
      await Promise.resolve();
      if (of === "draft" && draftArgs !== undefined) {
        return { version: null, args: draftArgs };
      }
      if (startArgs === undefined) {
        throw new Error("The start form couldn't be read.");
      }
      return { version: of === "live" ? 2 : null, args: startArgs };
    },
    startPeople: async () => {
      await Promise.resolve();
      peopleReads += 1;
      if (peopleUnread) {
        throw new Error("Core isn't answering.");
      }
      return { people: [{ id: "ada", name: "Ada Lovelace" }], teams: [] };
    },
  };
  const connections = {
    list: async (): Promise<ListedConnection[]> => {
      await Promise.resolve();
      if (connectFails) {
        throw new Error("Connect isn't answering.");
      }
      return (
        connectionsListed ?? [
          connection("connection-ms", "microsoft", "invoices@acme.test"),
          connection("connection-google", "google", "drive@acme.test"),
          connection("connection-crm", "sample-deals", null, {
            name: "Acme CRM",
          }),
          connection("connection-notion", "notion", "wiki@acme.test", {
            name: "Notion",
          }),
          connection("connection-slack", "slack", "team@acme.test", {
            name: "Slack",
            source: "connector",
          }),
        ]
      );
    },
  };
  const organization = { get: async () => await Promise.resolve({ inbox }) };
  const permissions = {
    request: async (request: unknown) => {
      await Promise.resolve();
      asked.push({ request });
      return request;
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: {
        workflowResources: typeof workflowResources;
        connections: typeof connections;
        permissions: typeof permissions;
        organization: typeof organization;
      }) => Promise<T>
    ): Promise<T> =>
      await action({
        workflowResources,
        connections,
        permissions,
        organization,
      }),
  };
  const rootRoute = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <WorkflowTriggers
        admin={admin}
        builder={builder}
        live={live}
        me="me"
        onSettingUp={(settingUp) => {
          setsUp.push(settingUp);
        }}
        onTakeIn={async () => {
          asked.push("takeIn");
          return await Promise.resolve(true);
        }}
        paused={paused}
        prefill={prefill}
        unapproved={unapproved}
        workflow="workflow-1"
      />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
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
  return asked;
};

/** What an element says: its text, without what is hidden from a screen reader. */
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

/** The buttons whose words are `text`. */
const buttons = (text: string): HTMLButtonElement[] =>
  [...document.querySelectorAll("button")].filter(
    (each) => wordsOf(each) === text
  );

/** Presses the `index`th button whose text is `text`, and lets it settle. */
const press = async (text: string, index = 0): Promise<void> => {
  await act(async () => {
    buttons(text)[index]?.click();
    await settled();
  });
};

/** The field labelled `label`. */
const field = (
  label: string
): HTMLInputElement | HTMLTextAreaElement | null => {
  const labelled = [...document.querySelectorAll("label")].find(
    (each) => wordsOf(each) === label
  );
  const found =
    labelled === undefined
      ? null
      : document.querySelector(`#${CSS.escape(labelled.htmlFor)}`);
  return found instanceof HTMLInputElement ||
    found instanceof HTMLTextAreaElement
    ? found
    : null;
};

/** The choice labelled `label`: the control that opens its list. */
const choice = (label: string): HTMLElement | null => {
  const labelled = [...document.querySelectorAll("label")].find(
    (each) => wordsOf(each) === label
  );
  const found =
    labelled === undefined
      ? null
      : document.querySelector(`#${CSS.escape(labelled.htmlFor)}`);
  return found instanceof HTMLElement && found.role === "combobox"
    ? found
    : null;
};

/** The options the choice labelled `label` offers, once opened, in its own list. */
const offeredIn = async (label: string): Promise<HTMLElement[]> => {
  const control = choice(label);
  await act(async () => {
    control?.click();
    await settled();
  });
  const list = document.querySelector(
    `[id="${control?.getAttribute("aria-controls") ?? ""}"]`
  );
  return [
    ...(list ?? document).querySelectorAll<HTMLElement>('[role="option"]'),
  ];
};

/**
 * An option's words: its label, and the quiet line under it where it has
 * one, each on its own.
 */
const partsOf = (option: Element): string[] => {
  const words = option.querySelector("span");
  const line = words?.querySelector("span");
  const all = words?.textContent ?? "";
  return line === null || line === undefined
    ? [all]
    : [all.slice(0, all.length - line.textContent.length), line.textContent];
};

/** Presses the option whose words (or label) are `name` among `options`, a list already open. */
const pickFrom = async (
  options: readonly HTMLElement[],
  name: string
): Promise<void> => {
  const option = options.find(
    (each) => wordsOf(each) === name || partsOf(each)[0] === name
  );
  if (option === undefined) {
    throw new TypeError(`No option ${name}`);
  }
  await act(async () => {
    option.click();
    await settled();
  });
};

/** Chooses the option whose words are `name` in the choice labelled `label`, as a person does. */
const choose = async (label: string, name: string): Promise<void> => {
  const options = await offeredIn(label);
  await pickFrom(options, name);
};

/** The kinds of trigger, by what their rows say. */
const kinds = {
  schedule: "On a schedule",
  email: "Email this workflow",
  connector: "From a connected app",
  webhook: "From a webhook",
} as const;

/** Presses the row of the kind of trigger called `title`. */
const pickKind = async (title: string): Promise<void> => {
  await act(async () => {
    [...document.querySelectorAll("button")]
      .find((each) => wordsOf(each).startsWith(title))
      ?.click();
    await settled();
  });
};

/** Starts a new trigger of `kind`. */
const openAdd = async (kind: keyof typeof kinds): Promise<void> => {
  await press("Add another way");
  await pickKind(kinds[kind]);
};

/** What starts the workflow whose changes the reader may make, as their menus name them, in the list's order. */
const changeable = (): string[] =>
  [...document.querySelectorAll('button[aria-label^="More for "]')].map(
    (each) => each.getAttribute("aria-label")?.slice("More for ".length) ?? ""
  );

/** Opens the menu of what starts the workflow named `what`: its items' words. */
const openMenu = async (what: string): Promise<HTMLElement[]> => {
  await act(async () => {
    const button = document.querySelector<HTMLElement>(
      `button[aria-label="More for ${what}"]`
    );
    button?.focus();
    button?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
    );
    await settled();
  });
  return [...document.querySelectorAll<HTMLElement>("[role='menuitem']")];
};

/** Chooses `item` from the menu of what starts the workflow named `what`. */
const chooseFor = async (what: string, item: string): Promise<void> => {
  const items = await openMenu(what);
  await act(async () => {
    items.find((each) => wordsOf(each) === item)?.click();
    await settled();
  });
};

/** The control an agent or a screen reader finds by the name `name`. */
const named = (name: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[aria-label="${name}"]`);

/** Presses the control named `name`, and lets it settle. */
const pressNamed = async (name: string): Promise<void> => {
  await act(async () => {
    named(name)?.click();
    await settled();
  });
};

/** Sets the field labelled `label` to `value`, as React hears a person do it. */
const fill = async (label: string, value: string): Promise<void> => {
  await act(async () => {
    const found = field(label);
    if (found !== null) {
      const prototype = Reflect.getPrototypeOf(found) ?? {};
      Reflect.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
        found,
        value
      );
      found.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await settled();
  });
};

/** Submits the Add a trigger dialog's form. */
const submit = async (): Promise<void> => {
  await act(async () => {
    document
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settled();
  });
};

/**
 * What the form of a connection's trigger says with Connect listing
 * `listed`, or down, with nothing to choose: whether it still has the
 * choice, what its foot offers (a link by where it goes, a button out of use
 * by that), and what core is asked for as it is sent all the same; the page
 * is gone after.
 */
const lackingWith = async (listed: ListedConnection[] | "down") => {
  connectionsListed = listed === "down" ? undefined : listed;
  const asked = await shown(true, listed === "down");
  await openAdd("connector");
  await submit();
  const form = document.querySelector("form");
  const foot = form?.querySelector('[data-slot="trigger-foot"]');
  const found = {
    chooses: choice("Connection") !== null,
    says: [...(form?.querySelectorAll('[data-slot="text"]') ?? [])].at(-1)
      ?.textContent,
    foot: [...(foot?.querySelectorAll("a, button") ?? [])].map((each) => [
      wordsOf(each),
      each.getAttribute("href") ??
        (each instanceof HTMLButtonElement && each.disabled ? "off" : "on"),
    ]),
    refuses: foot?.textContent.includes("Choose a connection."),
    asked: asked.length,
  };
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
  return found;
};

/** What the form of a webhook's trigger says with no webhook to choose, for an admin or not, what its foot offers, and what core is asked for as Enter sends it all the same; the page is gone after. */
const lackingWebhook = async (admin: boolean) => {
  const asked = await shown(true, false, false, [], [], null, admin);
  await pickKind(kinds.webhook);
  await submit();
  const form = document.querySelector("form");
  const found = {
    says: [...(form?.querySelectorAll('[data-slot="text"]') ?? [])].at(-1)
      ?.textContent,
    foot: [
      ...(form
        ?.querySelector('[data-slot="trigger-foot"]')
        ?.querySelectorAll("a, button") ?? []),
    ].map((each) => [wordsOf(each), each.getAttribute("href") ?? "on"]),
    asked: asked.length,
  };
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
  return found;
};

/** What the picker of an approver offers, once opened, and whether it says names couldn't be read. */
const approverChoices = async () => {
  await act(async () => {
    const picker = field("Approver");
    picker?.focus();
    picker?.click();
    await settled();
  });
  const offered = [...document.querySelectorAll('[role="option"]')]
    .map((each) => wordsOf(each))
    .join("|");
  return {
    says: document.body.textContent.includes(
      "Grasp couldn't read people's names just now. You can still choose a role."
    ),
    ada: offered.includes("Ada Lovelace"),
    roles: offered.includes("Everyone with the"),
  };
};

/** What core is asked for a new email without a name, whose runs start with `input`. */
const emailMade = (input: unknown) => ({
  create: { kind: "email", workflowId: "workflow-1", config: { input } },
});

/** What core is asked for as a form a link filled in is sent as it is, and what it then says; the page is gone after. */
const linked = async (given: StartPrefill) => {
  prefill = given;
  const asked = await shown(true);
  await submit();
  const says = document.querySelector("form")?.textContent ?? "";
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
  return { asked, says };
};

/** What a link says of new mail on connection `id`. */
const mailLink = (id: string): StartPrefill => ({
  kind: "connector",
  connectionId: connectionIdSchema.parse(id),
  event: "m365.mail.received",
  fields: {},
});

/** Has the page speak `locale`. */
const speak = (locale: "en" | "nl"): void => {
  act(() => {
    i18n.loadAndActivate({ locale, messages: locale === "nl" ? dutch : {} });
  });
};

/** What an email and the way by hand say while `waiting` of what the workflow uses isn't approved, or that isn't known (null); the page is gone after. */
const standsWhen = async (waiting: number | null) => {
  unapproved = waiting ?? undefined;
  await shown(true, false, false, [ownMail]);
  const text = document.body.textContent;
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
  return {
    receiving: text.includes("Receiving email"),
    why: text.includes("Something the workflow uses still needs approval."),
    byHand: text.includes(
      "Nobody can start it until what it uses is approved."
    ),
  };
};

/** Whether a trigger says something it starts isn't filled in. */
const lacks = (): boolean =>
  document.body.textContent.includes("so it can't start a run");

describe("when a workflow runs, in its Settings", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    reported = reportedAtFirst();
    unreadOnce = new Set();
    refusedFor = {};
    heldFor = new Map();
    connectionsListed = undefined;
    startArgs = { type: "object", properties: {} };
    draftArgs = undefined;
    live = 2;
    paused = false;
    arrived = [];
    arrivalReads = [];
    prefill = undefined;
    setsUp = [];
    unapproved = 0;
    listUnread = false;
    peopleReads = 0;
    peopleUnread = false;
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  it("says a schedule stopped, and lets its owner turn it on again", async () => {
    const asked = await shown(true);
    const says = document.body.textContent;
    await press("Turn on again");

    expect({
      stopped: says.includes("Stopped"),
      why: says.includes("Its runs kept failing to start"),
      asked,
    }).toStrictEqual({
      stopped: true,
      why: true,
      asked: [{ setEnabled: "trigger-stopped", enabled: true }],
    });
  });

  it("lets a builder turn another's trigger off, and delete it only once they confirm", async () => {
    const asked = await shown(true);
    const mail = "New mail arrives in a mailbox, at invoices@acme.test";
    await chooseFor(mail, "Turn off");
    await chooseFor(mail, "Delete");
    const beforeConfirming = asked.length;
    await press("Delete the trigger");

    expect({ beforeConfirming, asked }).toStrictEqual({
      beforeConfirming: 1,
      asked: [
        { setEnabled: "trigger-mail", enabled: false },
        { delete: "trigger-mail" },
      ],
    });
  });

  it("adds a schedule from the days, time and starting values picked, and says it in the same words", async () => {
    startArgs = {
      type: "object",
      properties: { reportName: { type: "string" } },
      required: ["reportName"],
    };
    const asked = await shown(true);
    await openAdd("schedule");
    // Weekdays at nine, until picked otherwise.
    await pressNamed("Friday");
    await fill("Time", "07:30");
    await fill("Report name", "daily");
    await submit();

    expect(asked).toStrictEqual([
      {
        create: {
          kind: "schedule",
          workflowId: "workflow-1",
          config: {
            schedule: {
              cron: "30 7 * * 1,2,3,4",
              timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            },
            input: { reportName: "daily" },
            missedOccurrences: "coalesce",
          },
        },
      },
    ]);
  });

  it("fills in what an email's names say and asks for the rest before it adds the trigger", async () => {
    startArgs = {
      type: "object",
      properties: {
        subject: { type: "string" },
        customerEmail: { type: "string" },
        department: { type: "string" },
        note: { type: "string" },
      },
      required: ["subject", "customerEmail", "department"],
    };
    const asked = await shown(true);
    await openAdd("email");
    // What their names say is folded under one line, to check or change.
    const folded = buttons(
      "Filled in for you: Subject and Customer email"
    )[0]?.getAttribute("aria-expanded");
    await press("Filled in for you: Subject and Customer email");
    const guessed = {
      folded,
      subject: choice("Subject")?.textContent,
      sender: choice("Customer email")?.textContent,
    };
    await submit();
    const refused = {
      asked: asked.length,
      says: document.body.textContent.includes("Choose what goes here."),
    };
    await choose("Department", "The same for every run");
    await submit();
    const blank = asked.length;
    await fill("Value for Department", "Finance");
    await submit();

    expect({ guessed, refused, blank, asked }).toStrictEqual({
      guessed: {
        folded: "false",
        subject: "Subject",
        sender: "Sender’s email address",
      },
      refused: { asked: 0, says: true },
      blank: 0,
      asked: [
        {
          create: {
            kind: "email",
            workflowId: "workflow-1",
            config: {
              input: {
                fields: {
                  subject: "/subject",
                  customerEmail: "/from/address",
                },
                defaults: { department: "Finance" },
              },
            },
          },
        },
      ],
    });
  });

  it("says when people's names couldn't be read, a role still to be picked, and names them once read again", async () => {
    startArgs = {
      type: "object",
      properties: {
        approver: { type: "string", "x-grasp-value": { kind: "person" } },
      },
      required: ["approver"],
    };
    peopleUnread = true;
    await shown(true);
    // An event's approver is asked of nobody until one is fixed here.
    await openAdd("email");
    const unasked = peopleReads;
    await press("Back");
    await pickKind(kinds.schedule);
    const failed = await approverChoices();
    peopleUnread = false;
    await press("Try again");
    const read = await approverChoices();

    expect({ unasked, failed, read }).toStrictEqual({
      unasked: 0,
      failed: { says: true, ada: false, roles: true },
      read: { says: false, ada: true, roles: true },
    });
  });

  it("has the people of a list picked for a schedule, and for an email once they are the same for every run", async () => {
    startArgs = {
      type: "object",
      properties: {
        reviewers: {
          type: "array",
          items: { type: "string", "x-grasp-value": { kind: "person" } },
        },
      },
      required: ["reviewers"],
    };
    const asked = await shown(true);
    const pickAda = async (): Promise<void> => {
      await press("Add item");
      await act(async () => {
        // The last: a schedule's time zone is found in a search before it.
        [
          ...document.querySelectorAll<HTMLElement>(
            '[data-slot="combobox"] button[aria-label="Show the choices"]'
          ),
        ]
          .at(-1)
          ?.click();
        await settled();
      });
      await pickFrom(
        [...document.querySelectorAll<HTMLElement>('[role="option"]')],
        "Ada Lovelace"
      );
      await submit();
    };
    await openAdd("email");
    const unasked = peopleReads;
    // Nothing an email holds names people.
    const sources = await offeredIn("Reviewers");
    const offered = sources.map((each) => wordsOf(each));
    await pickFrom(sources, "The same for every run");
    await pickAda();
    await openAdd("schedule");
    await pickAda();

    expect({ unasked, offered }).toStrictEqual({
      unasked: 0,
      offered: ["Another value, by its name", "The same for every run"],
    });
    expect(asked).toMatchObject([
      {
        create: {
          kind: "email",
          config: { input: { defaults: { reviewers: ["person:ada"] } } },
        },
      },
      {
        create: {
          kind: "schedule",
          config: { input: { reviewers: ["person:ada"] } },
        },
      },
    ]);
  });

  it("adds nothing while it can't tell what the workflow needs, and reads it again when asked", async () => {
    startArgs = undefined;
    const asked = await shown(true);
    await openAdd("schedule");
    await submit();
    const unread = {
      says: document.body.textContent.includes(
        "Grasp couldn't read what this workflow needs to start."
      ),
      asked: asked.length,
    };
    startArgs = { type: "object", properties: {} };
    await press("Try again");
    await submit();

    expect({ unread, asked: asked.length }).toStrictEqual({
      unread: { says: true, asked: 0 },
      asked: 1,
    });
  });

  it("adds a connection's event from those its connection reports, asking for a part only where the event takes one", async () => {
    startArgs = {
      type: "object",
      properties: { deal: { type: "string" } },
      required: ["deal"],
    };
    const asked = await shown(true);
    await openAdd("connector");
    const connections = await offeredIn("Connection");
    const offered = connections.map((each) => partsOf(each));
    await pickFrom(connections, "Acme CRM");
    const events = await offeredIn("Event");
    const listed = events.map((each) => wordsOf(each));
    await pickFrom(events, "A deal is won");
    const partForWhole = [
      field("ID of the place where it happens"),
      field("ID of the mailbox or drive (optional)"),
    ];
    await choose("Event", "A deal in a pipeline is won");
    await fill("ID of the place where it happens", " 7 ");
    await choose("Deal", "Another value, by its name");
    await fill("Name of the value for Deal", "summary.title");
    await submit();

    expect({ offered, listed, partForWhole, asked }).toStrictEqual({
      offered: [
        ["microsoft", "invoices@acme.test"],
        ["google", "drive@acme.test"],
        ["Acme CRM"],
        ["Notion", "wiki@acme.test"],
      ],
      listed: ["A deal is won", "A deal in a pipeline is won"],
      partForWhole: [null, null],
      asked: [
        {
          create: {
            kind: "connector",
            workflowId: "workflow-1",
            config: {
              connection: { connectionId: "connection-crm", resource: "7" },
              event: "sample-deals/pipeline.deal.won",
              input: {
                fields: { deal: "/payload/summary/title" },
                defaults: {},
              },
            },
          },
        },
      ],
    });
  });

  it("names Grasp's own events in the page's language and any other as its connector words it, in the list and in the picker", async () => {
    i18n.loadAndActivate({ locale: "nl", messages: dutch });
    const dealTrigger: WorkflowTrigger = {
      ...othersMail,
      id: "trigger-deal",
      config: {
        connection: {
          connectionId: connectionIdSchema.parse("connection-crm"),
        },
        event: dealWon.type,
        input: { fields: {}, defaults: {} },
      },
      eventAction: dealWon.action,
      eventDescription: dealWon.description,
    };
    await shown(true, false, false, [othersMail, dealTrigger]);
    const text = document.body.textContent;
    const listed = {
      own: text.includes(
        "Er komt nieuwe e-mail binnen in een postvak, bij invoices@acme.test"
      ),
      declared: text.includes("A deal is won, bij sample-deals"),
    };
    speak("en");
    await openAdd("connector");
    speak("nl");
    await choose("Verbinding", "microsoft");
    const offered = await offeredIn("Gebeurtenis");
    const microsoft = offered.map((each) => wordsOf(each));
    await pickFrom(offered, "Er komt nieuwe e-mail binnen in een postvak");
    await choose("Verbinding", "Acme CRM");
    const crmOffered = await offeredIn("Gebeurtenis");
    const crm = crmOffered.map((each) => wordsOf(each));

    expect({ listed, microsoft, crm }).toStrictEqual({
      listed: { own: true, declared: true },
      microsoft: [
        "Er komt nieuwe e-mail binnen in een postvak",
        "Er wordt een nieuw bestand gemaakt op een schijf",
      ],
      crm: ["A deal is won", "A deal in a pipeline is won"],
    });
  });

  it("asks for the account's own mailbox or another's where an event takes either, sending none when it is left empty", async () => {
    const asked = await shown(true);
    await openAdd("connector");
    await choose("Connection", "microsoft");
    await choose("Event", "New mail arrives in a mailbox");
    const optional = field("ID of the mailbox or drive (optional)") !== null;
    await submit();

    expect({ optional, asked }).toStrictEqual({
      optional: true,
      asked: [
        {
          create: {
            kind: "connector",
            workflowId: "workflow-1",
            config: {
              connection: { connectionId: "connection-ms" },
              event: "m365.mail.received",
              input: { fields: {}, defaults: {} },
            },
          },
        },
      ],
    });
  });

  it("says when a connection reports no events, and when its events couldn't be read, reading them again when asked", async () => {
    unreadOnce = new Set(["connection-ms"]);
    await shown(true);
    await openAdd("connector");
    await choose("Connection", "Notion");
    const none = {
      says: document.body.textContent.includes(
        "This connection has no events that can start a workflow. Choose another connection."
      ),
      events: choice("Event"),
    };
    await choose("Connection", "microsoft");
    const unread = {
      says: document.body.textContent.includes(
        "Grasp couldn't read this connection's events just now."
      ),
      events: choice("Event"),
    };
    await press("Try again");
    const again = await offeredIn("Event");
    const read = again.map((each) => wordsOf(each));

    expect({ none, unread, read }).toStrictEqual({
      none: { says: true, events: null },
      unread: { says: true, events: null },
      read: [
        "New mail arrives in a mailbox",
        "A new file is created in a drive",
      ],
    });
  });

  it("says why core won't list a connection's events and what to do instead, offering nothing to try again", async () => {
    // Disconnected since the connections were read.
    refusedFor["connection-ms"] = workflowResourceErrors.create(
      "workflow.resource_invalid",
      {
        issues: [
          "config.connection: Not a connection you may use: it must be connected, and a personal one your own.",
        ],
      }
    );
    // The workflow was deleted or unshared, or the reader stopped building
    // it, each meanwhile.
    refusedFor["connection-google"] = workflowResourceErrors.create(
      "workflow.resource_unavailable"
    );
    refusedFor["connection-crm"] = roleErrors.create("role.forbidden");
    const sentences = {
      disconnected:
        "You can't use this connection any more: it was disconnected, or it's someone else's. Choose another connection.",
      gone: "This workflow was deleted or is no longer shared with you, so you can't add a trigger to it. Close this and go back to your workflows.",
      demoted:
        "You can no longer build this workflow, so you can't add a trigger to it. Ask its owner to share it with you as a builder, or ask an admin if you can no longer build any workflows.",
    };
    const saidFor = async (name: string) => {
      await choose("Connection", name);
      const text = document.body.textContent;
      return {
        says: Object.entries(sentences)
          .filter(([, sentence]) => text.includes(sentence))
          .map(([cause]) => cause),
        issue: text.includes("config.connection"),
        tryAgain: buttons("Try again").length,
        events: choice("Event"),
      };
    };
    await shown(true);
    await openAdd("connector");
    const said = {
      microsoft: await saidFor("microsoft"),
      google: await saidFor("google"),
      crm: await saidFor("Acme CRM"),
    };

    const refused = { issue: false, tryAgain: 0, events: null };
    expect(said).toStrictEqual({
      microsoft: { says: ["disconnected"], ...refused },
      google: { says: ["gone"], ...refused },
      crm: { says: ["demoted"], ...refused },
    });
  });

  it("keeps the event chosen on a connection when an older read's answer comes in late, for another connection or for the same one chosen again", async () => {
    const asked = await shown(true);
    const answerFirstCrm = hold("connection-crm");
    const answerMicrosoft = hold("connection-ms");
    await openAdd("connector");
    await choose("Connection", "Acme CRM");
    await choose("Connection", "microsoft");
    // Chosen again: this read answers at once, the first one later, failing.
    heldFor.delete("connection-crm");
    await choose("Connection", "Acme CRM");
    await choose("Event", "A deal is won");
    unreadOnce.add("connection-crm");
    await answerFirstCrm();
    await answerMicrosoft();
    const chosen = choice("Event")?.textContent;
    await submit();

    expect({ chosen, asked }).toStrictEqual({
      chosen: "A deal is won",
      asked: [
        {
          create: {
            kind: "connector",
            workflowId: "workflow-1",
            config: {
              connection: { connectionId: "connection-crm" },
              event: "sample-deals/deal.won",
              input: { fields: {}, defaults: {} },
            },
          },
        },
      ],
    });
  });

  it("asks for an event before adding a connection's trigger, and reads its events again once core refuses one, dropping one it no longer reports", async () => {
    const asked = await shown(true, false, true);
    await openAdd("connector");
    await choose("Connection", "Acme CRM");
    await submit();
    const withoutEvent = {
      // Beside the button pressed, in view however far the form scrolled.
      says: buttons("Set up")[0]
        ?.closest('[data-slot="trigger-foot"]')
        ?.textContent.includes("Choose an event."),
      asked: asked.length,
    };
    await choose("Event", "A deal is won");
    // A release of the CRM's connector no longer declares it.
    reported["connection-crm"] = [pipelineDealWon];
    await submit();
    const left = await offeredIn("Event");
    const listed = left.map((each) => wordsOf(each));

    expect({
      withoutEvent,
      listed,
      chosen: choice("Event")?.textContent,
    }).toStrictEqual({
      withoutEvent: { says: true, asked: 0 },
      listed: ["A deal in a pipeline is won"],
      chosen: "Choose…",
    });
  });

  it("leads to Connectors in place of setting up when no connection can start a workflow, and sets nothing up while they can't be read", async () => {
    const down = await lackingWith("down");
    const noneConnected = await lackingWith([]);
    const slack = connection("connection-slack", "slack", "team@acme.test", {
      name: "Slack",
      source: "connector",
    });
    // Connected, but none can start one: an app whose server tells Grasp
    // nothing of what changes.
    const noneThatCan = await lackingWith([slack]);
    // One could, once its account is signed in to again.
    const signInAgain = await lackingWith([
      slack,
      {
        ...connection("connection-ms", "microsoft", "invoices@acme.test"),
        status: "needs_reauth",
      },
    ]);

    const nothing = { chooses: false, refuses: false, asked: 0 };
    const toConnectors = [
      ["Back", "on"],
      ["Open Connectors", "/connectors"],
    ];
    expect({ down, noneConnected, noneThatCan, signInAgain }).toStrictEqual({
      down: {
        ...nothing,
        says: "Grasp couldn't read your connections just now. Close this and try again in a moment.",
        foot: [
          ["Back", "on"],
          ["Set up", "off"],
        ],
      },
      noneConnected: {
        ...nothing,
        says: "You have no connected account that can start a workflow yet. Connect one under Connectors, then come back here.",
        foot: toConnectors,
      },
      noneThatCan: {
        ...nothing,
        says: "None of your connected accounts can start a workflow. Connect an account of an app that can under Connectors, then come back here.",
        foot: toConnectors,
      },
      signInAgain: {
        ...nothing,
        says: "An account that can start a workflow needs you to sign in to it again. Sign in again under Connectors, then come back here.",
        foot: toConnectors,
      },
    });
  });

  it("says a connection's trigger needs adding again once its connection reports its event otherwise, and nothing of its approvals", async () => {
    const refused = {
      ...othersMail,
      start: "requested" as const,
      events: "revoked" as const,
    };
    await shown(true, false, false, [
      { ...refused, id: "trigger-deaf", eventChanged: true },
    ]);
    const deaf = {
      badge: document.body.textContent.includes("Needs attention"),
      says: document.body.textContent.includes(
        "This connection no longer reports this event as it did when this was set up. If the connection still offers the event, add it again. Then delete this one."
      ),
      refused: document.body.textContent.includes("Not allowed"),
      askAgain: buttons("Request again").length,
    };
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await shown(true, false, false, [refused]);
    const hearing = {
      badge: document.body.textContent.includes("Needs attention"),
      refused: document.body.textContent.includes("Not allowed"),
      askAgain: buttons("Request again").length,
    };

    expect({ deaf, hearing }).toStrictEqual({
      deaf: { badge: true, says: true, refused: false, askAgain: 0 },
      hearing: { badge: false, refused: true, askAgain: 1 },
    });
  });

  it("shows an email trigger by its name and its whole address, to copy", async () => {
    await shown(true, false, false, [ownMail]);
    const says = document.body.textContent;
    const copies = document.querySelectorAll(
      'button[aria-label="Copy the address"]'
    ).length;

    expect({
      name: says.includes("Invoices"),
      address: says.includes(
        "acme+t-abcdefghijklmnopqrstuvwxyz@inbound.grasp.test"
      ),
      copies,
    }).toStrictEqual({ name: true, address: true, copies: 1 });
  });

  it("adds an email trigger with the name typed, trimmed, as its label, saying who can send to it and what starts nothing", async () => {
    const asked = await shown(true);
    await openAdd("email");
    await fill("Name (optional)", " Invoices ");
    const told = document.body.textContent.includes(
      "Anyone who has the address can send to it. Automatic messages, such as out-of-office replies, start nothing."
    );
    await submit();

    expect({ told, asked }).toStrictEqual({
      told: true,
      asked: [
        {
          create: {
            kind: "email",
            workflowId: "workflow-1",
            config: {
              input: { fields: {}, defaults: {} },
              name: "Invoices",
            },
          },
        },
      ],
    });
  });

  it("says plainly that no email reaches an email trigger while the organization has no inbox", async () => {
    await shown(true, false, false, [ownMail], [shop], null);
    const row = document.body.textContent;
    const copies = document.querySelectorAll(
      'button[aria-label="Copy the address"]'
    ).length;
    await openAdd("email");
    const dialog = document.querySelector("form")?.textContent ?? "";
    const unset =
      "Incoming email isn't set up for this company yet, so no email reaches it.";

    expect({
      row: row.includes(unset),
      address: row.includes("t-abcdefghijklmnopqrstuvwxyz"),
      copies,
      dialog: dialog.includes(unset),
      promised: dialog.includes("Anyone who has the address"),
    }).toStrictEqual({
      row: true,
      address: false,
      copies: 0,
      dialog: true,
      promised: false,
    });
  });

  it("offers someone who doesn't build the workflow nothing to add, nor to change on another's trigger", async () => {
    await shown(false);
    const changes = changeable();
    const items = await openMenu(changes[0] ?? "");

    expect({
      add: buttons("Add another way").length,
      changes,
      // Their own stopped schedule they may still turn off and delete, but
      // not change or turn on: core runs it only for someone who builds the
      // workflow.
      items: items.map((each) => wordsOf(each)),
      turnOnAgain: buttons("Turn on again").length,
    }).toStrictEqual({
      add: 0,
      changes: [expect.stringContaining("Every weekday at 09:00")],
      items: ["Turn off", "Delete"],
      turnOnAgain: 0,
    });
  });

  it("keeps what the builder picked while they look at the list and at another kind", async () => {
    await shown(true);
    await openAdd("schedule");
    await fill("Time", "07:30");
    await press("Back");
    await pickKind(kinds.email);
    await press("Back");
    await press("Back");
    const listed = changeable().length;
    await openAdd("schedule");

    expect({ listed, time: field("Time")?.value }).toStrictEqual({
      listed: 2,
      time: "07:30",
    });
  });

  it("offers what can start a workflow at once while nothing does, and tells an admin where to allow a trigger that waits", async () => {
    await shown(true, false, false, []);
    const offered = Object.values(kinds).filter((title) =>
      [...document.querySelectorAll("button")].some((each) =>
        wordsOf(each).startsWith(title)
      )
    );
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await shown(
      true,
      false,
      false,
      [{ ...ownMail, start: "requested" }],
      [shop],
      null,
      true
    );

    expect({
      offered,
      allow: document.querySelector('a[href="/inbox"]')?.textContent,
    }).toStrictEqual({ offered: Object.values(kinds), allow: "Allow it" });
  });

  it("still shows the triggers when Connect can't name the accounts, by connection id", async () => {
    await shown(true, true);
    const says = document.body.textContent;

    expect({
      schedule: says.includes("Every weekday at 09:00"),
      mail: says.includes("connection-ms"),
      why: says.includes("Connect isn't answering."),
      changes: changeable().length,
    }).toStrictEqual({ schedule: true, mail: true, why: true, changes: 2 });
  });

  it("offers to turn off a stopped schedule, which is still on in core", async () => {
    const asked = await shown(true);
    await chooseFor(changeable()[0] ?? "", "Turn off");

    expect(asked).toStrictEqual([
      { setEnabled: "trigger-stopped", enabled: false },
    ]);
  });

  it("reads the triggers again after a change that failed, as core may have made it", async () => {
    await shown(true, false, true);
    const before = listReads;
    await chooseFor(
      "New mail arrives in a mailbox, at invoices@acme.test",
      "Turn off"
    );
    const afterChange = listReads;
    // An added trigger too: one core saved shows, and isn't added twice.
    await openAdd("schedule");
    await submit();

    expect({
      readAgain: afterChange > before,
      readAfterAdding: listReads > afterChange,
      said: document.body.textContent.includes("couldn't be read back"),
      saidWhere: document.body.textContent.includes(
        "config.input.report: Expected a string."
      ),
    }).toStrictEqual({
      readAgain: true,
      readAfterAdding: true,
      said: true,
      saidWhere: true,
    });
  });

  it("adds a webhook trigger on the source and event type chosen, by the source's name", async () => {
    const asked = await shown(true, false, false, []);
    await pickKind(kinds.webhook);
    const sources = await offeredIn("Webhook");
    const offered = sources.map((each) => wordsOf(each));
    await pickFrom(sources, "Shop system");
    await fill("Event name", " order.paid ");
    await submit();

    expect({ offered, asked }).toStrictEqual({
      offered: ["Shop system"],
      asked: [
        {
          create: {
            kind: "webhook",
            workflowId: "workflow-1",
            config: { source: shop.id, type: "order.paid" },
          },
        },
      ],
    });
  });

  it("asks for a source before adding a webhook trigger", async () => {
    const asked = await shown(true);
    await openAdd("webhook");
    await submit();

    expect({
      said: document.body.textContent.includes("Choose a webhook."),
      asked,
    }).toStrictEqual({ said: true, asked: [] });
  });

  it("offers no way to set up a webhook trigger while there is no webhook, leading an admin to Webhooks", async () => {
    expect({
      admin: await lackingWebhook(true),
      builder: await lackingWebhook(false),
    }).toStrictEqual({
      admin: {
        says: "No webhook is set up yet. Add one under Workflows\u00A0›\u00A0Webhooks first, then come back here.",
        foot: [
          ["Back", "on"],
          ["Open Webhooks", "/workflows/webhooks"],
        ],
        asked: 0,
      },
      builder: {
        says: "No webhook is set up yet. Once one is added under Workflows\u00A0›\u00A0Webhooks, this workflow can start from it.",
        foot: [["Back", "on"]],
        asked: 0,
      },
    });
  });

  it("shows a webhook trigger by its source and event type, and says once its source was deleted", async () => {
    await shown(true, false, false, [
      ownWebhook,
      {
        ...ownWebhook,
        id: "trigger-gone",
        source: { id: shop.id, name: shop.name, deleted: true },
      },
    ]);
    const text = document.body.textContent;

    expect({
      named: text.includes("On order.paid events from Shop system"),
      deleted: text.includes("On order.paid events from a deleted webhook"),
      said: text.includes("Its webhook was deleted"),
    }).toStrictEqual({ named: true, deleted: true, said: true });
  });

  it("says a trigger waits for its approval and what mail sent to it meanwhile does, offering nothing to ask", async () => {
    await shown(true, false, false, [{ ...ownMail, start: "requested" }]);

    expect({
      waits: document.body.textContent.includes("Needs approval"),
      mail: document.body.textContent.includes(
        "Emails sent to it before it's approved start nothing."
      ),
      receiving: document.body.textContent.includes("Receiving email"),
      ask: buttons("Request again").length + buttons("Request").length,
    }).toStrictEqual({ waits: true, mail: true, receiving: false, ask: 0 });
  });

  it("asks again for a refused trigger's start, under the name it asked with, and reads the triggers again", async () => {
    const asked = await shown(true, false, false, [
      { ...ownMail, start: "revoked" },
    ]);
    const readsBefore = listReads;
    await press("Request again");

    expect({
      refused: document.body.textContent.includes("Not allowed"),
      asked,
      readAgain: listReads > readsBefore,
    }).toStrictEqual({
      refused: true,
      asked: [
        {
          request: {
            subject: { type: "trigger", triggerId: "trigger-email" },
            object: { type: "workflow", workflowId: "workflow-1" },
            actions: ["start"],
            binding: "START",
          },
        },
      ],
      readAgain: true,
    });
  });

  it("says a trigger that never asked to start was never asked about, not refused, and asks for it", async () => {
    const asked = await shown(true, false, false, [
      { ...ownMail, start: null },
    ]);
    const text = document.body.textContent;
    const again = buttons("Request again").length;
    await press("Request");

    expect({
      notYet: text.includes("Nobody has been asked to approve it yet"),
      refused: text.includes("Not allowed"),
      again,
      asked,
    }).toStrictEqual({
      notYet: true,
      refused: false,
      again: 0,
      asked: [
        {
          request: {
            subject: { type: "trigger", triggerId: "trigger-email" },
            object: { type: "workflow", workflowId: "workflow-1" },
            actions: ["start"],
            binding: "START",
          },
        },
      ],
    });
  });

  it("says a connection's trigger waits for its approval while only its events do, offering nothing to ask", async () => {
    await shown(true, false, false, [{ ...othersMail, events: "requested" }]);
    const text = document.body.textContent;

    expect({
      waits: text.includes("Needs approval"),
      why: text.includes("It starts nothing until it's approved."),
      listening: text.includes("Listening"),
      ask: buttons("Request again").length + buttons("Request").length,
    }).toStrictEqual({ waits: true, why: true, listening: false, ask: 0 });
  });

  it("asks again, at once, for everything a connection's trigger was refused, under the names it asked with", async () => {
    const asked = await shown(true, false, false, [
      {
        ...othersMail,
        config: {
          connection: {
            connectionId: connectionIdSchema.parse("connection-ms"),
            resource: "invoices",
          },
          event: "m365.mail.received",
          input: { fields: {}, defaults: {} },
        },
        start: "revoked",
        events: "revoked",
      },
      // Granted its start: only its events are asked for again.
      { ...othersMail, id: "trigger-mail-2", events: null },
    ]);
    const readsBefore = listReads;
    const refusals = document.body.textContent.split("Not allowed").length - 1;
    await press("Request again");
    await press("Request");

    expect({
      refusals,
      asked,
      readAgain: listReads > readsBefore,
    }).toStrictEqual({
      refusals: 1,
      asked: [
        {
          request: {
            subject: { type: "trigger", triggerId: "trigger-mail" },
            object: { type: "workflow", workflowId: "workflow-1" },
            actions: ["start"],
            binding: "START",
          },
        },
        {
          request: {
            subject: { type: "trigger", triggerId: "trigger-mail" },
            object: {
              type: "connection",
              connectionId: "connection-ms",
              resource: "invoices",
            },
            actions: ["users.messages.list"],
            binding: "EVENTS",
          },
        },
        {
          request: {
            subject: { type: "trigger", triggerId: "trigger-mail-2" },
            object: { type: "connection", connectionId: "connection-ms" },
            actions: ["users.messages.list"],
            binding: "EVENTS",
          },
        },
      ],
      readAgain: true,
    });
  });

  it("sets what starts a workflow up before it is published, by what its draft asks for, and says it starts nothing yet", async () => {
    live = null;
    startArgs = undefined;
    draftArgs = {
      type: "object",
      properties: { onderwerp: { type: "string" } },
      required: ["onderwerp"],
    };
    const asked = await shown(true, false, false, [
      {
        ...ownMail,
        start: "requested",
        config: {
          input: { fields: { onderwerp: "/subject" }, defaults: {} },
          name: "Invoices",
        },
      },
    ]);
    const text = document.body.textContent;
    await openAdd("email");
    await submit();

    expect({
      byHand: text.includes("Anyone it's shared with, once published."),
      stands: text.includes("Not published"),
      mail: text.includes(
        "It receives email once the workflow is published and this is approved. Emails sent to it before that start nothing."
      ),
      asked,
    }).toStrictEqual({
      byHand: true,
      stands: true,
      mail: true,
      asked: [
        {
          create: {
            kind: "email",
            workflowId: "workflow-1",
            config: {
              input: { fields: { onderwerp: "/subject" }, defaults: {} },
            },
          },
        },
      ],
    });
  });

  it("has a draft that takes in nothing take in the email it is set up for, before it maps it, and leaves a published workflow's inputs alone", async () => {
    live = null;
    const asked = await shown(true, false, false, []);
    await pickKind(kinds.email);
    await press("Set up email");
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    live = 2;
    const published = await shown(true, false, false, []);
    await pickKind(kinds.email);
    await press("Set up email");

    expect({ asked, published }).toStrictEqual({
      asked: [
        "takeIn",
        emailMade({
          fields: {
            sender: "/from/address",
            subject: "/subject",
            message: "/text",
            attachment: "/attachments/0/file",
          },
          defaults: {},
        }),
      ],
      published: [emailMade({ fields: {}, defaults: {} })],
    });
  });

  it("has the page's own fields wait while one is set up, and goes back to them to change which there are, keeping what was picked", async () => {
    live = null;
    startArgs = {
      type: "object",
      properties: { department: { type: "string" } },
      required: ["department"],
    };
    await shown(true, false, false, []);
    await pickKind(kinds.email);
    await choose("Department", "The same for every run");
    await fill("Value for Department", "Finance");
    await press("Edit fields");
    const listed = setsUp.at(-1);
    await pickKind(kinds.email);

    expect({
      heard: setsUp,
      listed,
      kept: field("Value for Department")?.value,
    }).toStrictEqual({
      heard: [false, true, false, true],
      listed: false,
      kept: "Finance",
    });
  });

  it("says a published version no longer takes what an email fills in, and leaves it out once saved", async () => {
    const asked = await shown(true, false, false, [
      {
        ...ownMail,
        config: {
          input: { fields: { subject: "/subject" }, defaults: {} },
        },
      },
    ]);
    const said = document.body.textContent.includes(
      "The workflow no longer takes Subject, so it can't start a run. Edit it and save to leave that out."
    );
    await press("Edit");
    await press("Save");

    expect({ said, asked }).toStrictEqual({
      said: true,
      asked: [
        {
          update: "trigger-email",
          config: { input: { fields: {}, defaults: {} } },
        },
      ],
    });
  });

  it("changes an email's name and what fills in each field, keeping its address", async () => {
    startArgs = {
      type: "object",
      properties: {
        subject: { type: "string" },
        department: { type: "string" },
        sender: { type: "string" },
      },
      required: ["subject", "department"],
    };
    const asked = await shown(true, false, false, [
      {
        ...ownMail,
        config: {
          input: {
            fields: { subject: "/subject" },
            defaults: { department: "Finance" },
          },
          name: "Invoices",
        },
      },
    ]);
    await chooseFor("Invoices", "Edit");
    const kept = {
      // The sender was left empty: not said to be filled in.
      filled: buttons("Filled in for you: Subject").length,
      name: field("Name (optional)")?.value,
      department: field("Value for Department")?.value,
      address: document.body.textContent.includes(
        "Its address stays the same."
      ),
    };
    await fill("Name (optional)", "Bills");
    await fill("Value for Department", "Sales");
    await submit();

    expect({ kept, asked }).toStrictEqual({
      kept: {
        filled: 1,
        name: "Invoices",
        department: "Finance",
        address: true,
      },
      asked: [
        {
          update: "trigger-email",
          config: {
            input: {
              fields: { subject: "/subject" },
              defaults: { department: "Sales" },
            },
            name: "Bills",
          },
        },
      ],
    });
  });

  it("keeps a trigger being changed as typed while what starts the workflow, or what it asks for, can't be read again", async () => {
    startArgs = {
      type: "object",
      properties: { subject: { type: "string" } },
    };
    const asked = await shown(true, false, true, [
      {
        ...ownMail,
        config: {
          input: { fields: {}, defaults: { subject: "Kept words" } },
          name: "Bills",
        },
      },
    ]);
    await chooseFor("Bills", "Edit");
    await fill("Name (optional)", "Invoices");
    // Saving fails, and so does the read after it.
    listUnread = true;
    const held = Promise.withResolvers<boolean>();
    listHeld = held.promise;
    await submit();
    await submit();
    await act(async () => {
      held.resolve(true);
      await settled();
    });
    // Not again before it is read: the first may have been made.
    await submit();
    const unread = {
      asked: asked.length,
      typed: field("Name (optional)")?.value,
      says: document.body.textContent.includes("Core isn't answering."),
    };
    listUnread = false;
    const args = startArgs;
    startArgs = undefined;
    await press("Try again");
    const asks = document.querySelector("form")?.textContent;
    startArgs = args;
    await press("Try again");

    expect({
      unread,
      asks: asks?.includes("Subject"),
      typed: field("Name (optional)")?.value,
      says: document.body.textContent.includes("Core isn't answering."),
      tryAgain: buttons("Try again").length,
    }).toStrictEqual({
      unread: { asked: 1, typed: "Invoices", says: true },
      asks: true,
      typed: "Invoices",
      says: false,
      tryAgain: 0,
    });
  });

  it("offers no change of a trigger until what the workflow asks for was read once", async () => {
    startArgs = undefined;
    await shown(true, false, false, [ownMail]);
    const [mail = ""] = changeable();
    await chooseFor(mail, "Edit");
    const unread = {
      fields: document.querySelectorAll("form").length,
      back: buttons("Back").length,
      tryAgain: buttons("Try again").length,
    };
    startArgs = { type: "object", properties: {} };
    await press("Try again");

    expect({
      unread,
      fields: document.querySelectorAll("form").length,
    }).toStrictEqual({
      unread: { fields: 0, back: 1, tryAgain: 1 },
      fields: 1,
    });
  });

  it("still says what a trigger can't fill in while what the workflow asks for can't be read again, and reads it again when asked", async () => {
    startArgs = {
      type: "object",
      properties: { reference: { type: "string" } },
      required: ["reference"],
    };
    await shown(true, false, false, [ownMail]);
    const before = lacks();
    const args = startArgs;
    startArgs = undefined;
    const [mail = ""] = changeable();
    await chooseFor(mail, "Turn off");
    const unread = { lacks: lacks(), tryAgain: buttons("Try again").length };
    startArgs = args;
    const [again] = buttons("Try again");
    act(() => {
      again?.focus();
    });
    await press("Try again");

    expect({
      before,
      unread,
      tryAgain: buttons("Try again").length,
      focused: document.activeElement !== document.body,
    }).toStrictEqual({
      before: true,
      unread: { lacks: true, tryAgain: 1 },
      tryAgain: 0,
      focused: true,
    });
  });

  it("changes a trigger from what it keeps, though what it asks for couldn't be read again as the change began", async () => {
    startArgs = {
      type: "object",
      properties: { subject: { type: "string" } },
    };
    const asked = await shown(true, false, false, [
      {
        ...ownMail,
        config: {
          input: { fields: {}, defaults: { subject: "Kept words" } },
          name: "Bills",
        },
      },
    ]);
    await chooseFor("Bills", "Edit");
    const args = startArgs;
    startArgs = undefined;
    // Saved, so all is read again, but not what it asks for.
    await submit();
    await chooseFor("Bills", "Edit");
    startArgs = args;
    const [again] = buttons("Try again");
    act(() => {
      again?.focus();
    });
    await press("Try again");
    const focused = document.activeElement !== document.body;
    await submit();

    expect({ focused, saved: asked.at(-1) }).toStrictEqual({
      focused: true,
      saved: asked[0],
    });
  });

  it("changes a schedule's input and a connection's mapping, never the connection or its event, and offers no change of a webhook", async () => {
    startArgs = {
      type: "object",
      properties: { subject: { type: "string" } },
      required: ["subject"],
    };
    // One there is keeps its connection, with none to choose for a new one.
    connectionsListed = [];
    const asked = await shown(true, false, false, [
      {
        ...stoppedSchedule,
        stopped: false,
        config: {
          schedule: { cron: "0 9 * * 1-5", timeZone: "Europe/Berlin" },
          input: { subject: "Weekly" },
          missedOccurrences: "coalesce",
        },
      },
      {
        ...othersMail,
        owner: "me",
        config: {
          connection: {
            connectionId: connectionIdSchema.parse("connection-ms"),
            resource: "invoices",
          },
          event: "m365.mail.received",
          input: { fields: { subject: "/payload/subject" }, defaults: {} },
        },
      },
      ownWebhook,
    ]);
    const [schedule = "", mail = "", webhook = ""] = changeable();
    await chooseFor(schedule, "Edit");
    await fill("Subject", "Monthly");
    await submit();
    await chooseFor(mail, "Edit");
    const picksConnection = choice("Connection") !== null;
    await submit();
    const items = await openMenu(webhook);

    expect({
      picksConnection,
      webhook: items.map((each) => wordsOf(each)),
      asked,
    }).toStrictEqual({
      picksConnection: false,
      webhook: ["Turn off", "Delete"],
      asked: [
        {
          update: "trigger-stopped",
          config: {
            schedule: { cron: "0 9 * * 1-5", timeZone: "Europe/Berlin" },
            input: { subject: "Monthly" },
            missedOccurrences: "coalesce",
          },
        },
        {
          update: "trigger-mail",
          config: {
            connection: { connectionId: "connection-ms", resource: "invoices" },
            event: "m365.mail.received",
            input: { fields: { subject: "/payload/subject" }, defaults: {} },
          },
        },
      ],
    });
  });

  it("says what a published version asks for that an email doesn't fill in, and before publishing what the draft will", async () => {
    const mapped: WorkflowTrigger = {
      ...ownMail,
      config: {
        input: { fields: { subject: "/subject" }, defaults: {} },
        name: "Invoices",
      },
    };
    startArgs = {
      type: "object",
      properties: { subject: { type: "string" } },
      required: ["subject"],
    };
    const more = {
      type: "object",
      properties: { subject: { type: "string" }, amount: { type: "number" } },
      required: ["subject", "amount"],
    };
    draftArgs = more;
    await shown(true, false, false, [mapped]);
    // Still said while neither can be read again.
    startArgs = undefined;
    draftArgs = undefined;
    await chooseFor("Invoices", "Turn off");
    const before = document.body.textContent;
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    startArgs = more;
    draftArgs = undefined;
    await shown(true, false, false, [mapped]);
    const after = document.body.textContent;

    expect({
      before: {
        receiving: before.includes("Receiving email"),
        warned: before.includes(
          "Your draft changes what a run starts with. Edit this once you publish it, or it stops starting runs."
        ),
      },
      after: {
        receiving: after.includes("Receiving email"),
        said: after.includes(
          "Nothing fills in Amount, so it can't start a run. Edit it to choose what does."
        ),
        edit: buttons("Edit").length,
      },
    }).toStrictEqual({
      before: { receiving: true, warned: true },
      after: { receiving: false, said: true, edit: 1 },
    });
  });

  it("leaves what a builder began themselves as it is, though a link's could be filled in since", async () => {
    startArgs = undefined;
    prefill = { kind: "schedule", cron: "0 9 * * 1", timeZone: "UTC" };
    await shown(true);
    await openAdd("email");
    await fill("Name (optional)", "Bills");
    startArgs = { type: "object", properties: {} };
    await press("Try again");

    expect(field("Name (optional)")?.value).toBe("Bills");
  });

  it("fills in what a link says for its builder to check, adding nothing until they do, and only once", async () => {
    startArgs = {
      type: "object",
      properties: { topic: { type: "string" }, note: { type: "string" } },
      required: ["topic", "note"],
    };
    prefill = {
      kind: "email",
      name: "Invoices",
      fields: { topic: "/text" },
    };
    // Not before what it fills in is known.
    const args = startArgs;
    startArgs = undefined;
    const asked = await shown(true);
    startArgs = args;
    await press("Try again");
    const filled = {
      told: document.body.textContent.includes(
        "This was filled in for you. Check it before you set it up."
      ),
      name: field("Name (optional)")?.value,
      asked: asked.length,
    };
    // What it left out is still the builder's to choose.
    await press("Set up email");
    const refused = asked.length;
    await choose("Note", "Subject");
    await press("Set up email");

    expect({
      filled,
      refused,
      asked,
      // Added: the list again, though the link's is still there.
      listed: changeable().length,
    }).toStrictEqual({
      filled: { told: true, name: "Invoices", asked: 0 },
      refused: 0,
      asked: [
        {
          create: {
            kind: "email",
            workflowId: "workflow-1",
            config: {
              input: {
                fields: { topic: "/text", note: "/subject" },
                defaults: {},
              },
              name: "Invoices",
            },
          },
        },
      ],
      listed: 2,
    });
  });

  it("fills in a link's connection and event only where the builder may choose them, and its webhook only where there is one", async () => {
    const known = await linked(mailLink("connection-ms"));
    const unknown = await linked(mailLink("connection-gone"));
    const webhook = await linked({
      kind: "webhook",
      source: "source-gone",
      type: "order.paid",
    });

    expect({
      known: known.asked,
      unknown: [unknown.asked, unknown.says.includes("Choose a connection.")],
      webhook: [webhook.asked, webhook.says.includes("Choose a webhook.")],
    }).toStrictEqual({
      known: [
        {
          create: {
            kind: "connector",
            workflowId: "workflow-1",
            config: {
              connection: { connectionId: "connection-ms" },
              event: "m365.mail.received",
              input: { fields: {}, defaults: {} },
            },
          },
        },
      ],
      unknown: [[], true],
      webhook: [[], true],
    });
  });

  it("lists what came in at an address only once asked, each with when and what came of it, giving no reason core didn't record", async () => {
    arrived = [
      { outcome: "started", at: "2026-12-22T09:00:00.000Z", reason: null },
      { outcome: "waiting", at: "2026-12-22T08:00:00.000Z", reason: null },
      {
        outcome: "refused",
        at: "2026-12-21T09:00:00.000Z",
        reason: "automatic",
      },
      { outcome: "refused", at: "2026-12-20T09:00:00.000Z", reason: null },
      {
        outcome: "waiting",
        at: "2026-12-19T09:00:00.000Z",
        reason: "cannot_start",
      },
      {
        outcome: "dropped",
        at: "2026-12-18T09:00:00.000Z",
        reason: "cannot_start",
      },
    ];
    await shown(true, false, false, [ownMail]);
    const before = arrivalReads.length;
    await press("Recent emails");
    const rows = [...document.querySelectorAll("time")].map((time) => ({
      at: time.dateTime,
      says: time.closest("li")?.textContent.slice(time.textContent.length),
    }));

    expect({
      before,
      reads: arrivalReads,
      rows,
    }).toStrictEqual({
      before: 0,
      reads: ["trigger-email"],
      rows: [
        { at: "2026-12-22T09:00:00.000Z", says: "Started a run" },
        {
          at: "2026-12-22T08:00:00.000Z",
          says: "Waiting: too many emails came in this hour. Grasp tries it again.",
        },
        {
          at: "2026-12-21T09:00:00.000Z",
          says: "Didn't start a run: it was an automatic message.",
        },
        { at: "2026-12-20T09:00:00.000Z", says: "Didn't start a run." },
        {
          at: "2026-12-19T09:00:00.000Z",
          says: "Waiting: the workflow can't start a run now. An approval or a setting may be missing, or too many runs haven't finished. Grasp tries it again.",
        },
        {
          at: "2026-12-18T09:00:00.000Z",
          says: "Didn't start a run: it waited a day, and the workflow still couldn't start one. An approval or a setting may be missing, or too many runs haven't finished.",
        },
      ],
    });
  });

  it("says what an empty list of emails leaves out, reads it again once it failed, and offers none to who no longer builds the workflow, before it is published or for another kind", async () => {
    arrived = undefined;
    await shown(true, false, false, [ownMail, ownWebhook]);
    const offered = buttons("Recent emails").length;
    await press("Recent emails");
    const failed = document.body.textContent.includes(
      "Grasp couldn't read the recent emails just now."
    );
    arrived = [];
    await press("Try again");
    const empty = document.body.textContent.includes(
      "Nothing recorded in the last 7 days. Emails returned to their sender aren't shown."
    );
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    // Its owner, who no longer builds the workflow.
    await shown(false, false, false, [ownMail]);
    const unbuilt = buttons("Recent emails").length;
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    live = null;
    await shown(true, false, false, [ownMail]);

    expect({
      offered,
      failed,
      empty,
      unbuilt,
      unpublished: buttons("Recent emails").length,
    }).toStrictEqual({
      offered: 1,
      failed: true,
      empty: true,
      unbuilt: 0,
      unpublished: 0,
    });
  });

  it("says nothing starts it while it is paused, by hand or by an email", async () => {
    paused = true;
    await shown(true, false, false, [ownMail]);
    const text = document.body.textContent;

    expect({
      byHand: text.includes("Nobody can start it while it's paused."),
      mail: text.includes(
        "Emails sent to it while the workflow is paused start nothing."
      ),
      receiving: text.includes("Receiving email"),
    }).toStrictEqual({ byHand: true, mail: true, receiving: false });
  });

  it("never says an address receives email while what the workflow uses isn't approved, or isn't known to be", async () => {
    expect({
      approved: await standsWhen(0),
      waiting: await standsWhen(1),
      unknown: await standsWhen(null),
    }).toStrictEqual({
      approved: { receiving: true, why: false, byHand: false },
      waiting: { receiving: false, why: true, byHand: true },
      unknown: { receiving: false, why: false, byHand: false },
    });
  });

  it("says a stopped trigger someone turned off is off", async () => {
    stoppedSchedule.enabled = false;
    try {
      await shown(true);
      const row = [...document.querySelectorAll("li")].find((item) =>
        item.textContent.includes("Every weekday at 09:00")
      );

      expect({
        off: row?.textContent.includes("Off"),
        stopped: row?.textContent.includes("Stopped"),
      }).toStrictEqual({ off: true, stopped: false });
    } finally {
      stoppedSchedule.enabled = true;
    }
  });
});
