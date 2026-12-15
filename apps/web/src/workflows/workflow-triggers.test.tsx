// @vitest-environment happy-dom
import type {
  ConnectionEvent,
  ListedConnection,
} from "@grasp-os/shared/connect";
import type { EventSource } from "@grasp-os/shared/event-sources";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { roleErrors } from "@grasp-os/shared/roles";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import type { WorkflowTrigger } from "@grasp-os/shared/workflow-triggers";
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
// deletes it only once they confirm; a builder adds a schedule, and a
// connection's event, from the events its connection reports, with
// exactly the configuration typed; anyone else is offered nothing to
// change.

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
  inbox: string | null = "acme@inbound.grasp.test"
): Promise<unknown[]> => {
  const asked: unknown[] = [];
  listReads = 0;
  const triggers = {
    list: async () => {
      listReads += 1;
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
  };
  // Its versions, as `versions` lists a workflow's: newest first.
  const versions = {
    list: async () =>
      await Promise.resolve(
        [2, 1].map((version) => ({
          kind: "workflow",
          resourceId: "workflow-1",
          version,
          label: `26.11.${version}`,
        }))
      ),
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
            source: "composio",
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
        versions: typeof versions;
        connections: typeof connections;
        permissions: typeof permissions;
        organization: typeof organization;
      }) => Promise<T>
    ): Promise<T> =>
      await action({
        workflowResources,
        versions,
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
      <WorkflowTriggers builder={builder} me="me" workflow="workflow-1" />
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

/** Opens the dialog that adds a trigger. */
const openAdd = async (): Promise<void> => {
  await press("Add a trigger");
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
 * What the Add dialog says under a connection's trigger's choice of
 * connection, and how many it offers, with Connect listing `listed`, or
 * down; the page is gone after.
 */
const saysWith = async (
  listed: ListedConnection[] | "down"
): Promise<{ offered: number; says: string | undefined }> => {
  connectionsListed = listed === "down" ? undefined : listed;
  await shown(true, listed === "down");
  await openAdd();
  await choose("What starts it", "An event at a connection");
  const offered = await offeredIn("Connection");
  // The line in the connection's own field, under its choice.
  const says = [...document.querySelectorAll("label")]
    .find((label) => wordsOf(label) === "Connection")
    ?.parentElement?.querySelector(
      '[data-slot="field-description"]'
    )?.textContent;
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
  return { offered: offered.length, says };
};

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
    // The other's trigger: the second Turn off, after the stopped one's.
    await press("Turn off", 1);
    // The second trigger's Delete, then the dialog's.
    await press("Delete", 1);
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

  it("adds a schedule with exactly what the builder typed", async () => {
    const asked = await shown(true);
    await openAdd();
    await fill("When, as a cron expression", "30 7 * * *");
    await fill("Time zone", "Europe/Amsterdam");
    await fill(
      "The input each run starts with, as JSON",
      '{"report": "daily"}'
    );
    await submit();

    expect(asked).toStrictEqual([
      {
        create: {
          kind: "schedule",
          workflowId: "workflow-1",
          config: {
            schedule: { cron: "30 7 * * *", timeZone: "Europe/Amsterdam" },
            input: { report: "daily" },
            missedOccurrences: "coalesce",
          },
        },
      },
    ]);
  });

  it("adds a connection's event from those its connection reports, asking for a part only where the event takes one", async () => {
    const asked = await shown(true);
    await openAdd();
    await choose("What starts it", "An event at a connection");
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
    await fill(
      "What each run gets from the event",
      '{"deal": "/payload/title"}'
    );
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
              input: { fields: { deal: "/payload/title" }, defaults: {} },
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
    await press("Een trigger toevoegen");
    await choose("Waarmee het begint", "Een gebeurtenis bij een verbinding");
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
    await openAdd();
    await choose("What starts it", "An event at a connection");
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
    await openAdd();
    await choose("What starts it", "An event at a connection");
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
    // The workflow was deleted or unshared, it was never published, or the
    // reader stopped building it, each meanwhile.
    refusedFor["connection-google"] = workflowResourceErrors.create(
      "workflow.resource_unavailable"
    );
    refusedFor["connection-notion"] = workflowResourceErrors.create(
      "workflow.version_not_found"
    );
    refusedFor["connection-crm"] = roleErrors.create("role.forbidden");
    const sentences = {
      disconnected:
        "You can't use this connection any more: it was disconnected, or it's someone else's. Choose another connection.",
      gone: "This workflow was deleted or is no longer shared with you, so you can't add a trigger to it. Close this and go back to your workflows.",
      unpublished:
        "This workflow hasn't been published yet, so nothing can start it. Publish it, then add the trigger.",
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
    await openAdd();
    await choose("What starts it", "An event at a connection");
    const said = {
      microsoft: await saidFor("microsoft"),
      google: await saidFor("google"),
      notion: await saidFor("Notion"),
      crm: await saidFor("Acme CRM"),
    };

    const refused = { issue: false, tryAgain: 0, events: null };
    expect(said).toStrictEqual({
      microsoft: { says: ["disconnected"], ...refused },
      google: { says: ["gone"], ...refused },
      notion: { says: ["unpublished"], ...refused },
      crm: { says: ["demoted"], ...refused },
    });
  });

  it("keeps the event chosen on a connection when an older read's answer comes in late, for another connection or for the same one chosen again", async () => {
    const asked = await shown(true);
    const answerFirstCrm = hold("connection-crm");
    const answerMicrosoft = hold("connection-ms");
    await openAdd();
    await choose("What starts it", "An event at a connection");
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
    await openAdd();
    await choose("What starts it", "An event at a connection");
    await choose("Connection", "Acme CRM");
    await submit();
    const withoutEvent = {
      says: document.body.textContent.includes("Choose an event."),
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

  it("offers no connection to choose from when there is none that can start a workflow, and says how to get one", async () => {
    const down = await saysWith("down");
    const noneConnected = await saysWith([]);
    const slack = connection("connection-slack", "slack", "team@acme.test", {
      name: "Slack",
      source: "composio",
    });
    // Connected, but none can start one: an app whose server tells Grasp
    // nothing of what changes.
    const noneThatCan = await saysWith([slack]);
    // One could, once its account is signed in to again.
    const signInAgain = await saysWith([
      slack,
      {
        ...connection("connection-ms", "microsoft", "invoices@acme.test"),
        status: "needs_reauth",
      },
    ]);

    expect({ down, noneConnected, noneThatCan, signInAgain }).toStrictEqual({
      down: {
        offered: 0,
        says: "Grasp couldn't read your connections just now. Close this and try again in a moment.",
      },
      noneConnected: {
        offered: 0,
        says: "You have no connected account that can start a workflow yet. Connect one under Connectors, then come back here.",
      },
      noneThatCan: {
        offered: 0,
        says: "None of your connected accounts can start a workflow. Connect an account of an app that can under Connectors, then come back here.",
      },
      signInAgain: {
        offered: 0,
        says: "An account that can start a workflow needs you to sign in to it again. Sign in again under Connectors, then come back here.",
      },
    });
  });

  it("says a connection's trigger no longer listens once its connection reports its event otherwise, and nothing of what it waits for or asks an admin", async () => {
    const refused = {
      ...othersMail,
      start: "requested" as const,
      events: "revoked" as const,
    };
    await shown(true, false, false, [
      { ...refused, id: "trigger-deaf", eventChanged: true },
    ]);
    const deaf = {
      badge: document.body.textContent.includes("Not listening"),
      says: document.body.textContent.includes(
        "This connection no longer reports this event as it did when the trigger was added, so the trigger no longer reacts to it. If the connection still offers the event, add the trigger again. Then delete this one."
      ),
      waits: document.body.textContent.includes("Waiting for an admin"),
      askAgain: buttons("Request again").length,
    };
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await shown(true, false, false, [refused]);
    const hearing = {
      badge: document.body.textContent.includes("Not listening"),
      waits: document.body.textContent.includes("Waiting for an admin"),
      askAgain: buttons("Request again").length,
    };

    expect({ deaf, hearing }).toStrictEqual({
      deaf: { badge: true, says: true, waits: false, askAgain: 0 },
      hearing: { badge: false, waits: true, askAgain: 1 },
    });
  });

  it("adds an email trigger with the mapping typed, and shows one by its name and its whole address, to copy", async () => {
    const asked = await shown(true, false, false, [ownMail]);
    const says = document.body.textContent;
    const copies = document.querySelectorAll(
      'button[aria-label="Copy the address"]'
    ).length;
    await openAdd();
    await choose("What starts it", "An email to its own address");
    await fill(
      "What each run gets from the message",
      '{"subject": "/subject"}'
    );
    await submit();

    expect({
      name: says.includes("Invoices"),
      address: says.includes(
        "acme+t-abcdefghijklmnopqrstuvwxyz@inbound.grasp.test"
      ),
      copies,
      asked,
    }).toStrictEqual({
      name: true,
      address: true,
      copies: 1,
      asked: [
        {
          create: {
            kind: "email",
            workflowId: "workflow-1",
            config: {
              input: { fields: { subject: "/subject" }, defaults: {} },
            },
          },
        },
      ],
    });
  });

  it("adds an email trigger with the name typed, trimmed, as its label, saying what its address will look like", async () => {
    const asked = await shown(true);
    await openAdd();
    await choose("What starts it", "An email to its own address");
    await fill("Name", " Invoices ");
    const preview = document.body.textContent.includes(
      "Its address is made when you add it: acme+t-…@inbound.grasp.test, with a code nobody can guess."
    );
    await submit();

    expect({ preview, asked }).toStrictEqual({
      preview: true,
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
    await openAdd();
    await choose("What starts it", "An email to its own address");
    await fill("Name", "Invoices");
    const dialog = document.querySelector("[role=dialog]")?.textContent ?? "";
    const unset =
      "Incoming email isn't set up for this organization, so no email reaches it.";

    expect({
      row: row.includes(unset),
      address: row.includes("t-abcdefghijklmnopqrstuvwxyz"),
      copies,
      dialog: dialog.includes(unset),
      preview: dialog.includes("Its address is made"),
    }).toStrictEqual({
      row: true,
      address: false,
      copies: 0,
      dialog: true,
      preview: false,
    });
  });

  it("offers someone who doesn't build the workflow nothing to add, nor to change on another's trigger", async () => {
    await shown(false);

    expect({
      add: buttons("Add a trigger").length + buttons("Add the trigger").length,
      turnOff: buttons("Turn off").length,
      // Their own stopped schedule they may still turn off and delete, but
      // not turn on: core runs it only for someone who builds the workflow.
      turnOnAgain: buttons("Turn on again").length,
      deletes: buttons("Delete").length,
    }).toStrictEqual({ add: 0, turnOff: 1, turnOnAgain: 0, deletes: 1 });
  });

  it("keeps what the builder typed to add while they change another trigger", async () => {
    const asked = await shown(true);
    await openAdd();
    await fill("When, as a cron expression", "30 7 * * *");
    await press("Turn off", 1);

    expect({
      asked,
      cron: field("When, as a cron expression")?.value,
    }).toStrictEqual({
      asked: [{ setEnabled: "trigger-mail", enabled: false }],
      cron: "30 7 * * *",
    });
  });

  it("still shows the triggers when Connect can't name the accounts, by connection id", async () => {
    await shown(true, true);
    const says = document.body.textContent;

    expect({
      schedule: says.includes("0 9 * * 1-5"),
      mail: says.includes("connection-ms"),
      why: says.includes("Connect isn't answering."),
      turnOff: buttons("Turn off").length,
    }).toStrictEqual({ schedule: true, mail: true, why: true, turnOff: 2 });
  });

  it("offers to turn off a stopped schedule, which is still on in core", async () => {
    const asked = await shown(true);
    // The stopped schedule's Turn off comes first.
    await press("Turn off");

    expect(asked).toStrictEqual([
      { setEnabled: "trigger-stopped", enabled: false },
    ]);
  });

  it("reads the triggers again after a change that failed, as core may have made it", async () => {
    await shown(true, false, true);
    const before = listReads;
    await press("Turn off", 1);
    const afterChange = listReads;
    // An added trigger too: one core saved shows, and isn't added twice.
    await openAdd();
    await fill("When, as a cron expression", "30 7 * * *");
    await fill("Time zone", "Europe/Amsterdam");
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
    await openAdd();
    await choose("What starts it", "An event from a webhook source");
    const sources = await offeredIn("Source");
    const offered = sources.map((each) => wordsOf(each));
    await pickFrom(sources, "Shop system");
    await fill("Event type", " order.paid ");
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

  it("asks for a source before adding a webhook trigger, and says where sources come from when there are none", async () => {
    const asked = await shown(true, false, false, [], []);
    await openAdd();
    await choose("What starts it", "An event from a webhook source");
    const text = document.body.textContent;
    await submit();

    expect({
      where: text.includes("an admin adds one in Settings"),
      said: document.body.textContent.includes("Choose a source."),
      asked,
    }).toStrictEqual({ where: true, said: true, asked: [] });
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
      deleted: text.includes(
        "On order.paid events from a deleted webhook source"
      ),
      said: text.includes("Its source was deleted"),
    }).toStrictEqual({ named: true, deleted: true, said: true });
  });

  it("says a trigger waits for an admin to let it start, offering nothing to ask", async () => {
    await shown(true, false, false, [{ ...ownMail, start: "requested" }]);

    expect({
      waits: document.body.textContent.includes("Waiting for an admin"),
      ask: buttons("Request again").length + buttons("Ask an admin").length,
    }).toStrictEqual({ waits: true, ask: 0 });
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

  it("says a trigger that never asked to start isn't requested yet, not refused, and asks for it", async () => {
    const asked = await shown(true, false, false, [
      { ...ownMail, start: null },
    ]);
    const text = document.body.textContent;
    const again = buttons("Request again").length;
    await press("Request");

    expect({
      notYet: text.includes("Not requested yet"),
      refused: text.includes("refused"),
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

  it("says a connection's trigger waits to read its events, beside its start, offering nothing to ask", async () => {
    await shown(true, false, false, [{ ...othersMail, events: "requested" }]);
    const text = document.body.textContent;

    expect({
      waits: text.includes("Waiting for an admin"),
      events: text.includes(
        "It hears nothing until an admin allows it to read these events on its connection."
      ),
      start: text.includes("allows it to start this workflow"),
      ask: buttons("Request again").length + buttons("Request").length,
    }).toStrictEqual({ waits: true, events: true, start: false, ask: 0 });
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
      refusals: 2,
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

  it("says a stopped trigger someone turned off is off", async () => {
    stoppedSchedule.enabled = false;
    try {
      await shown(true);
      const row = [...document.querySelectorAll("li")].find((item) =>
        item.textContent.includes("0 9 * * 1-5")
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
