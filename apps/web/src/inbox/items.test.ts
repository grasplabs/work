// @vitest-environment happy-dom
import type {
  BrainContestedFact,
  BrainMemoryShown,
} from "@grasp-os/shared/brain-memories";
import type { PendingAction, UnknownOutcome } from "@grasp-os/shared/connect";
import {
  appIdSchema,
  connectionIdSchema,
  permissionIdSchema,
  runIdSchema,
  triggerIdSchema,
  workflowIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import type { Permission } from "@grasp-os/shared/permissions";
import type {
  BindingApprovalItem,
  SignInAgainItem,
} from "@grasp-os/shared/waiting";
import { i18n } from "@lingui/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vite-plus/test";

import { messages as dutch } from "../locales/nl/messages.po";
import { inboxItems, unread } from "./items.ts";
import type { Target } from "./items.ts";
import { TargetLink } from "./target-link.tsx";
import type { Waiting } from "./waiting.ts";

// The inbox's items (items.ts), as the prototype derives them
// (`lib/inbox.test.ts`): each made from what core says waits now, in the
// inbox's own order, and filtered and ordered as the person asks.

const app = appIdSchema.parse("app-invoices");
const readAt = "2026-10-14T09:00:00.000Z";

const held = (id: string, requestedAt: string): PendingAction => ({
  id,
  subject: { type: "app", appId: app },
  appVersion: 3,
  mode: "interactive",
  context: { type: "app", appId: app },
  permissionId: "permission-1",
  connectionId: "connection-1",
  connectionName: "Microsoft 365 (anna@acme.test)",
  resource: null,
  action: "send_mail",
  description: { title: "Send an email", fields: [], complete: true },
  idempotencyKey: `key-${id}`,
  input: "{}",
  inputHash: "0".repeat(64),
  requestedAt,
  binding: null,
});

/** A mail Grasp sent for the person whose answer was lost. */
const outcome = (idempotencyKey: string, sentAt: string): UnknownOutcome => ({
  key: {
    subject: { type: "app", appId: app },
    connectionId: connectionIdSchema.parse("connection-1"),
    action: "send_mail",
    idempotencyKey,
  },
  connectionName: "Microsoft 365 (anna@acme.test)",
  resource: null,
  description: { title: "Send an email", fields: [], complete: true },
  input: "{}",
  sentAt,
  claim: 1,
  origin: {
    mode: "workflow",
    appVersion: 3,
    permissionId: "permission-1",
    context: { type: "app", appId: app },
  },
  cursor: "1.abc",
});

const request: Permission = {
  id: permissionIdSchema.parse("request-1"),
  subject: { type: "app", appId: app },
  object: {
    type: "connection",
    connectionId: connectionIdSchema.parse("invoices"),
  },
  actions: ["read"],
  binding: "invoices",
  status: "requested",
  requestedBy: "builder",
  requestedAt: "2026-10-12T08:00:00.000Z",
  grantedBy: null,
  grantedAt: null,
  revokedBy: null,
  revokedAt: null,
  requestedVia: null,
  chat: null,
};

/** The person's Microsoft 365 account, whose access ran out, as core's feed lists it. */
const signInAgain: SignInAgainItem = {
  kind: "signInAgain",
  id: "signInAgain:connection-1",
  at: null,
  urgent: true,
  waitsOn: { type: "person", userId: "me" },
  verdicts: [],
  connection: {
    id: "connection-1",
    source: "native",
    provider: "microsoft",
    name: "Microsoft 365",
    scope: "personal",
    status: "needs_reauth",
    ownerUserId: "me",
    connectedBy: "me",
    connectedByName: "Me",
    accountName: "anna@acme.test",
    createdAt: "2026-10-01T00:00:00.000Z",
  },
  integration: { source: "native", id: "microsoft", name: "Microsoft 365" },
};

const bindingApproval: BindingApprovalItem = {
  kind: "bindingApproval",
  id: "bindingApproval:workflow-quotes:2",
  at: null,
  urgent: true,
  waitsOn: { type: "admin" },
  verdicts: [],
  pending: {
    workflow: { id: "workflow-quotes", name: "Quotes" },
    version: 2,
    bindings: [
      {
        alias: "summary",
        kind: "model",
        contractId: "summary-v1",
        offered: [
          {
            target: { kind: "model", model: "openai/gpt-5" },
            label: "openai/gpt-5",
          },
        ],
      },
    ],
  },
};

/** What waits, every part read. */
const waiting = (ranOut = true) =>
  ({
    held: {
      state: "ready",
      data: [
        held("held-old", "2026-10-10T08:00:00.000Z"),
        held("held-new", "2026-10-13T08:00:00.000Z"),
      ],
    },
    outcomes: {
      state: "ready",
      data: [outcome("mail-1", "2026-10-12T08:00:00.000Z")],
    },
    notifications: {
      state: "ready",
      data: {
        page: {
          notifications: [
            {
              id: "asked-1",
              type: "gap_asked",
              gap: "gap-invoices",
              question: "How many invoices come in a month?",
              owner: "Head of finance",
              at: "2026-10-13T09:00:00.000Z",
              read: false,
            },
            {
              id: "stopped-1",
              type: "trigger_stopped",
              trigger: "trigger-1",
              workflow: "workflow-1",
              workflowName: "Nightly report",
              at: "2026-10-12T09:00:00.000Z",
              read: false,
            },
            {
              id: "changed-1",
              type: "trigger_workflow_changed",
              trigger: "trigger-1",
              workflow: "workflow-1",
              workflowName: "Nightly report",
              at: "2026-10-12T08:00:00.000Z",
              read: false,
            },
            {
              id: "revoked-1",
              type: "package_revoked",
              app: "app-invoices",
              appName: "Invoices",
              package: { name: "left-pad", version: "1.3.0" },
              advisory: "MAL-2026-1",
              at: "2026-10-12T10:00:00.000Z",
              read: false,
            },
            {
              id: "deaf-1",
              type: "events_stopped",
              connection: "connection-1",
              event: "m365.mail.received",
              resource: "invoices@acme.test",
              reason: "refused",
              at: "2026-10-12T10:00:00.000Z",
              read: false,
            },
            {
              id: "dropped-1",
              type: "events_dropped",
              connection: "connection-2",
              event: "sample-deals/deal.won",
              description: "A deal is won",
              resource: null,
              at: "2026-10-12T11:00:00.000Z",
              read: false,
            },
            {
              id: "dropped-2",
              type: "events_dropped",
              connection: "connection-2",
              event: "sample-deals/pipeline.deal.won",
              description: null,
              resource: "7",
              at: "2026-10-12T10:00:00.000Z",
              read: false,
            },
          ],
          unread: 4,
        },
        accounts: new Map([
          [
            "connection-1",
            { name: "Acme mail", source: "native", provider: "microsoft" },
          ],
          [
            "connection-2",
            { name: "Acme CRM", source: "native", provider: "sample-deals" },
          ],
        ]),
      },
    },
    reconnect: { state: "ready", data: ranOut ? [signInAgain] : [] },
    requests: {
      state: "ready",
      data: {
        requests: [request],
        directory: { people: new Map(), teams: new Map(), apps: new Map() },
      },
    },
    heldStarts: {
      state: "ready",
      data: [
        {
          id: "held-start-1",
          workflow: "greet",
          workflowName: "Greet",
          args: { who: "Ada" },
          argsHash: "hash-1",
          chatId: "chat-1",
          requestedAt: "2026-10-12T07:00:00.000Z",
          expiresAt: "2026-10-13T07:00:00.000Z",
        },
      ],
    },
    decisions: {
      state: "ready",
      data: [
        {
          id: "decision-1",
          workflowResource: {
            id: workflowResourceIdSchema.parse("approve"),
            name: "approve",
          },
          workflow: workflowIdSchema.parse("approve"),
          run: runIdSchema.parse("run-2"),
          description: "Approve this invoice?",
          input: { amount: 5000 },
          status: "open",
          expiresAt: "2026-10-20T08:00:00.000Z",
          revision: "revision-1",
        },
      ],
    },
    bindings: { state: "ready", data: [bindingApproval] },
  }) satisfies Waiting;

const admin = { role: "admin", name: "Ada Admin" } as const;
const member = { role: "user", name: "Max Member" } as const;

/** The item of a source of `event`, its part `deals`, stopped for `reason`. */
const stoppedItem = (
  reason:
    | "failed"
    | "service_off"
    | "org_blocked"
    | "source_failed"
    | "rate_limited",
  event = "m365.mail.received"
) => {
  const all = waiting();
  const { data } = all.notifications;
  const stopped = {
    id: "deaf-2",
    type: "events_stopped",
    connection: "connection-1",
    event,
    resource: "deals",
    reason,
    at: "2026-10-12T10:00:00.000Z",
    read: false,
  } as const;
  const one = {
    ...all,
    notifications: {
      ...all.notifications,
      data: { ...data, page: { ...data.page, notifications: [stopped] } },
    },
  } satisfies Waiting;
  return inboxItems(one, member, readAt).find(
    ({ id }) => id === "stoppedEvents:deaf-2"
  );
};

/** A source of `event` stopped: its title, and what its part is called. */
const named = (event: string) => {
  const item = stoppedItem("failed", event);
  return [item?.title, item?.facts[0]?.label];
};

/** A stopped source's item for `reason`: what it says, and where it leads. */
const stoppedFor = (reason: Parameters<typeof stoppedItem>[0]) => {
  const item = stoppedItem(reason);
  return { body: item?.body, about: item?.about };
};

const triggerAsks = (
  id: string,
  object: Permission["object"],
  actions: string[],
  trigger?: Permission["trigger"]
): Permission => ({
  ...request,
  id: permissionIdSchema.parse(id),
  subject: { type: "trigger", triggerId: triggerIdSchema.parse(id) },
  object,
  actions,
  ...(trigger === undefined ? {} : { trigger }),
});

const listing = (id: string, cursor: string, onBehalfOf: string) => ({
  effectKeyHash: `hash-${id}`,
  id,
  onBehalfOf,
  subject: { type: "app" as const, appId: app },
  connectionId: connectionIdSchema.parse("connection-1"),
  connectionName: "Slack (ops)",
  action: "post_message",
  title: "Post a message",
  resource: null,
  sentAt: "2026-10-13T08:00:00.000Z",
  cursor,
});

describe(inboxItems, () => {
  it("makes an item of everything that waits, each kind from what core lists", () => {
    const ids = inboxItems(waiting(), admin, readAt).map(({ id }) => id);
    expect(ids.toSorted()).toStrictEqual(
      [
        "asked:asked-1",
        "bindingApproval:workflow-quotes:2",
        "decision:decision-1",
        "heldStart:held-start-1",
        "held:held-new",
        "held:held-old",
        `outcome:${JSON.stringify([outcome("mail-1", readAt).key, 1])}`,
        "request:request-1",
        "packageNotice:revoked-1",
        "signIn:connection-1",
        "stopped:stopped-1",
        "stoppedEvents:deaf-1",
        "droppedEvents:dropped-1",
        "droppedEvents:dropped-2",
        "workflowChanged:changed-1",
      ].toSorted()
    );
  });

  it("tells of packages revoked as malware as urgent, with the package, its advisory and where it is fixed", () => {
    const revoked = inboxItems(waiting(), member, readAt).find(
      ({ id }) => id === "packageNotice:revoked-1"
    );
    expect({
      kind: revoked?.kind,
      title: revoked?.title,
      facts: revoked?.facts.slice(0, 2),
      about: revoked?.about,
      urgent: revoked?.urgent,
    }).toStrictEqual({
      kind: "packageNotice",
      title: "Packages of Invoices were revoked as malware",
      facts: [
        { label: "Package", value: "left-pad@1.3.0" },
        { label: "Advisory", value: "MAL-2026-1" },
      ],
      about: { kind: "app", app: "app-invoices" },
      urgent: true,
    });
  });

  it("tells of a mailbox connect stopped hearing as urgent, by its account, with a way to the connection", () => {
    const deaf = inboxItems(waiting(), member, readAt).find(
      ({ id }) => id === "stoppedEvents:deaf-1"
    );
    expect({
      title: deaf?.title,
      facts: deaf?.facts.slice(0, 1),
      about: deaf?.about,
      urgent: deaf?.urgent,
    }).toStrictEqual({
      title: "Your triggers stopped hearing new mail at Acme mail",
      facts: [{ label: "Mailbox", value: "invoices@acme.test" }],
      about: { kind: "integration", integration: "native:microsoft" },
      urgent: true,
    });
  });

  it("names what a stopped source's triggers heard by its event: mail, a drive's files, or any connector's changes", () => {
    expect({
      mail: named("m365.mail.received"),
      files: named("google.file.created"),
      changes: named("pipedrive/deals"),
    }).toStrictEqual({
      mail: ["Your triggers stopped hearing new mail at Acme mail", "Mailbox"],
      files: ["Your triggers stopped hearing new files at Acme mail", "Drive"],
      changes: [
        "Your triggers stopped hearing new changes at Acme mail",
        "Place",
      ],
    });
  });

  it("tells what to do of a stopped source for why it stopped, leading to the connection only where something there can help", () => {
    expect({
      failed: stoppedFor("failed"),
      serviceOff: stoppedFor("service_off"),
      orgBlocked: stoppedFor("org_blocked"),
      sourceFailed: stoppedFor("source_failed"),
      rateLimited: stoppedFor("rate_limited"),
    }).toStrictEqual({
      failed: {
        body: [
          "Reading it kept failing, so your triggers there start nothing new for now. Grasp keeps trying; if it doesn't come back, check the connection.",
        ],
        about: { kind: "integration", integration: "native:microsoft" },
      },
      // Nothing on the connection helps these: no way there.
      // Connecting again can't switch it on: the sync card's words.
      serviceOff: {
        body: [
          "This service isn't switched on for Grasp yet, so it couldn't be read. Connecting again won't fix it. Contact Grasp support.",
        ],
        about: undefined,
      },
      // Only the company lifts its own block: the sync card's words.
      orgBlocked: {
        body: [
          "Your company's settings for this service don't allow Grasp to read it. Connecting again won't fix it. Ask whoever manages it at your company to allow Grasp.",
        ],
        about: undefined,
      },
      sourceFailed: {
        body: [
          "The service couldn't reliably tell Grasp what changed, so your triggers there start nothing new for now. Grasp tries again once a day. Connecting again won't fix it. If it doesn't come back, contact Grasp support.",
        ],
        about: undefined,
      },
      // Only the vendor lifts its limit: Grasp waits, and nothing on the
      // connection helps.
      rateLimited: {
        body: [
          "The service has asked Grasp to wait on every read for more than a day, so nothing new arrives from there for now. Grasp waits as long as it asks and then reads on by itself. Connecting again won't change it.",
        ],
        about: undefined,
      },
    });
  });

  it("tells of a source whose events connect began leaving out as urgent, by its account, with the event in the connector's words, its type when the person has none, and a way to the connection", () => {
    const items = inboxItems(waiting(), member, readAt);
    const dropped = items.find(({ id }) => id === "droppedEvents:dropped-1");
    const unworded = items.find(({ id }) => id === "droppedEvents:dropped-2");
    expect({
      kind: dropped?.kind,
      title: dropped?.title,
      facts: dropped?.facts.slice(0, 1),
      unworded: unworded?.facts.slice(0, 2),
      about: dropped?.about,
      urgent: dropped?.urgent,
    }).toStrictEqual({
      kind: "droppedEvents",
      title: "Your triggers missed events at Acme CRM",
      facts: [{ label: "Event", value: "A deal is won" }],
      unworded: [
        { label: "Event", value: "sample-deals/pipeline.deal.won" },
        { label: "Where", value: "7" },
      ],
      about: { kind: "integration", integration: "native:sample-deals" },
      urgent: true,
    });
  });

  it("names one of Grasp's own events whose records were left out in the page's language", () => {
    const given: Waiting = waiting();
    if (given.notifications.state === "ready") {
      const { page } = given.notifications.data;
      page.notifications = page.notifications.map((each) =>
        each.id === "dropped-1" && each.type === "events_dropped"
          ? {
              ...each,
              event: "m365.mail.received",
              description: "New mail arrives in a mailbox",
            }
          : each
      );
    }
    i18n.loadAndActivate({ locale: "nl", messages: dutch });
    const dropped = inboxItems(given, member, readAt).find(
      ({ id }) => id === "droppedEvents:dropped-1"
    );
    i18n.loadAndActivate({ locale: "en", messages: {} });

    expect(dropped?.facts.slice(0, 1)).toStrictEqual([
      {
        label: "Gebeurtenis",
        value: "Er komt nieuwe e-mail binnen in een postvak",
      },
    ]);
  });

  it("names a trigger asking for a permission by its kind and what starts it", () => {
    const workflow = {
      type: "workflow",
      workflowId: workflowResourceIdSchema.parse("workflow-1"),
    } as const;
    const read = waiting();
    read.requests = {
      state: "ready",
      data: {
        requests: [
          triggerAsks("schedule-1", workflow, ["start"], {
            kind: "schedule",
            schedule: { cron: "0 9 * * 1-5", timeZone: "Europe/Berlin" },
            event: null,
            connection: null,
            source: null,
            eventAction: null,
            eventDescription: null,
          }),
          {
            ...triggerAsks(
              "mail-1",
              {
                type: "connection",
                connectionId: connectionIdSchema.parse("connection-1"),
              },
              ["users.messages.list"],
              {
                kind: "connector",
                schedule: null,
                event: "m365.mail.received",
                connection: { connectionId: "connection-1", resource: null },
                source: null,
                eventAction: "users.messages.list",
                eventDescription: "New mail arrives in a mailbox",
              }
            ),
            // Its connection as core labelled it for the admin.
            connectionLabels: {
              "connection-1": { kind: "named", name: "sales@acme.test" },
            },
          },
          triggerAsks("email-1", workflow, ["start"], {
            kind: "email",
            schedule: null,
            event: null,
            connection: null,
            source: null,
            eventAction: null,
            eventDescription: null,
          }),
          triggerAsks("webhook-1", workflow, ["start"], {
            kind: "webhook",
            schedule: null,
            event: "order.paid",
            connection: null,
            source: { id: "source-1", name: "Shop system", deleted: false },
            eventAction: null,
            eventDescription: null,
          }),
          // Listed without what it is: by its ID, as before.
          triggerAsks("unknown-1", workflow, ["start"]),
        ],
        directory: { people: new Map(), teams: new Map(), apps: new Map() },
      },
    };

    const titles = inboxItems(read, admin, readAt)
      .filter(({ kind }) => kind === "permissionRequest")
      .map(({ title }) => title);

    // A schedule says what it is, never its cron.
    const scheduled = titles.filter(
      (title): boolean => title === "Let workflow-1 start on its schedule?"
    );
    expect({
      scheduled: scheduled.length,
      cron: scheduled.some((title) => title.includes("* *")),
      others: titles.filter((title) => !scheduled.includes(title)).toSorted(),
    }).toStrictEqual({
      scheduled: 1,
      cron: false,
      others: [
        "Grant Connection trigger (New mail arrives in a mailbox, at sales@acme.test): users.messages.list on Connection sales@acme.test?",
        "Let workflow-1 start when an email arrives?",
        "Let workflow-1 start when its webhook is called?",
        "Grant Trigger unknown-1: start on Workflow workflow-1?",
      ].toSorted(),
    });
  });

  it("puts what blocks something first, then the newest", () => {
    const items = inboxItems(waiting(), admin, readAt);
    const firstCalm = items.findIndex((item) => !item.urgent);
    expect(firstCalm).toBeGreaterThan(0);
    expect(items.slice(firstCalm).every((item) => !item.urgent)).toBeTruthy();
    for (const part of [items.slice(0, firstCalm), items.slice(firstCalm)]) {
      const dates = part.map(({ date }) => date);
      expect(dates).toStrictEqual(dates.toSorted().toReversed());
    }
  });

  it("leaves the permission requests and the bindings to approve to admins, who decide them", () => {
    const kinds = inboxItems(waiting(), member, readAt).map(({ kind }) => kind);
    expect(kinds).not.toContain("permissionRequest");
    expect(kinds).not.toContain("bindingApproval");
  });

  it("lists everyone's open changes of unknown outcome for the organization's admin to follow up, by whose they are", () => {
    const read = {
      ...waiting(),
      everyonesOutcomes: {
        state: "ready",
        data: {
          listed: [listing("theirs", "2.def", "user-bo")],
          people: new Map([["user-bo", "Bo Berg"]]),
        },
      },
    } satisfies Waiting;
    const followed = (viewer: typeof admin | typeof member) =>
      inboxItems(read, viewer, readAt)
        .filter(({ kind }) => kind === "everyonesOutcome")
        .map(({ id, face, summary, urgent }) => ({
          id,
          face,
          summary,
          urgent,
        }));

    expect({
      admin: followed(admin),
      member: followed(member),
    }).toStrictEqual({
      admin: [
        {
          id: "everyonesOutcome:theirs",
          face: "Bo Berg",
          summary: "Bo Berg · Slack (ops)",
          urgent: false,
        },
      ],
      member: [],
    });
  });

  it("lets go of an item once what it is about is settled", () => {
    const settled = {
      ...waiting(false),
      held: { state: "ready", data: [] },
      outcomes: { state: "ready", data: [] },
    } satisfies Waiting;
    const kinds = inboxItems(settled, admin, readAt).map(({ kind }) => kind);
    expect(kinds).not.toContain("signInAgain");
    expect(kinds).not.toContain("heldWrite");
    expect(kinds).not.toContain("unknownOutcome");
  });

  it("makes nothing of a part that couldn't be read, and says which", () => {
    const offline = { ...waiting(), held: { state: "offline" } } as const;
    const kinds = inboxItems(offline, admin, readAt).map(({ kind }) => kind);
    expect(kinds).not.toContain("heldWrite");
    expect(unread(offline)).toStrictEqual([{ state: "offline" }]);
    expect(unread(waiting())).toStrictEqual([]);
  });
});

describe("a stopped schedule and a changed workflow", () => {
  const items = inboxItems(waiting(), admin, readAt);

  it("lead to their workflow's Triggers", () => {
    const stopped = items.find(({ kind }) => kind === "stoppedSchedule");
    expect({ title: stopped?.title, about: stopped?.about }).toStrictEqual({
      title: "The schedule of Nightly report stopped",
      // Its workflow's Triggers, where it is turned on again.
      about: {
        kind: "independentWorkflow",
        workflow: "workflow-1",
        section: "triggers",
      },
    });
    const changed = items.find(({ kind }) => kind === "workflowChanged");
    expect({ title: changed?.title, about: changed?.about }).toStrictEqual({
      title: "Your triggers start a new version of Nightly report",
      // Its workflow's Triggers, where they are turned off.
      about: {
        kind: "independentWorkflow",
        workflow: "workflow-1",
        section: "triggers",
      },
    });
  });
});

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** Where the inbox's link to `about` leads, as the page renders it. */
const hrefOf = async (about: Target | undefined): Promise<string | null> => {
  if (about === undefined) {
    return null;
  }
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => createElement(TargetLink, { destination: about }),
    }),
    history: createMemoryHistory(),
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(createElement(RouterProvider, { router }));
    await router.load();
  });
  const href = host.querySelector("a")?.getAttribute("href") ?? null;
  act(() => {
    root.unmount();
  });
  host.remove();
  return href;
};

describe(TargetLink, () => {
  it("opens the section of an App's settings where what it is about is decided, and its page otherwise", async () => {
    const items = inboxItems(waiting(), admin, readAt);
    const about = (id: string) => items.find((item) => item.id === id)?.about;

    expect({
      revoked: await hrefOf(about("packageNotice:revoked-1")),
      request: await hrefOf(about("request:request-1")),
      app: await hrefOf({ kind: "app", app }),
    }).toStrictEqual({
      revoked: `/apps/${app}`,
      request: `/apps/${app}/settings?section=connections`,
      app: `/apps/${app}`,
    });
  });
});

/** A side of Acme's status, as the person may read it. */
const side = (id: string, learnedAt: string): BrainMemoryShown => ({
  store: "shared",
  id,
  about: "e-acme",
  attribute: "status",
  object: null,
  value: id,
  type: "fact",
  statement: `Acme is ${id}`,
  quote: null,
  source: null,
  yours: false,
  learnedAt,
  endedAt: null,
  confirmed: null,
  contested: true,
  validFrom: null,
  validUntil: null,
});

/** Sources disagree on Acme's status, and on something of the person's own about themselves. */
const contested: BrainContestedFact[] = [
  {
    about: {
      entity: { store: "shared", id: "e-acme" },
      kind: "customer",
      name: "Acme",
      unreadable: false,
      borrowed: false,
    },
    attribute: "status",
    sides: [
      side("Renewing", "2026-10-11T09:00:00.000Z"),
      side("Churned", "2026-10-13T10:00:00.000Z"),
    ],
    more: false,
  },
  {
    about: {
      entity: { store: "own", id: "e-me" },
      kind: "person",
      name: null,
      unreadable: false,
      borrowed: false,
    },
    attribute: "preference",
    sides: [side("Short", "2026-10-01T09:00:00.000Z")],
    more: false,
  },
];

describe("a fact sources disagree on", () => {
  const items = inboxItems(
    {
      ...waiting(),
      conflicts: { state: "ready", data: contested },
      ownEntity: "e-me",
    },
    member,
    readAt
  ).filter(({ kind }) => kind === "conflict");

  it("asks which is right, by what it is about and what it is filed under, dated by its newest side, and leads to its document", async () => {
    expect({
      items: items.map(
        ({ id, title, context, summary, date, urgent, facts }) => ({
          id,
          title,
          context,
          summary,
          date,
          urgent,
          facts,
        })
      ),
      href: await hrefOf(items[0]?.about),
    }).toStrictEqual({
      items: [
        {
          id: "conflict:shared:e-acme#status",
          title: "Which is right about Acme?",
          context: "Acme",
          summary: "Status · Sources disagree",
          date: "2026-10-13T10:00:00.000Z",
          urgent: false,
          facts: [
            { label: "Subject", value: "Acme" },
            { label: "Topic", value: "Status" },
            { label: "Scope", value: "Shared" },
          ],
        },
        {
          id: "conflict:own:e-me#preference",
          title: "Which is right about You?",
          context: "You",
          summary: "Preference · Sources disagree",
          date: "2026-10-01T09:00:00.000Z",
          urgent: false,
          facts: [
            { label: "Subject", value: "You" },
            { label: "Topic", value: "Preference" },
            { label: "Scope", value: "Only you" },
          ],
        },
      ],
      href: "/brain/memories?store=shared&entity=e-acme",
    });
  });

  it("says when they couldn't be read", () => {
    expect(
      unread({ ...waiting(), conflicts: { state: "offline" } })
    ).toStrictEqual([{ state: "offline" }]);
  });
});
