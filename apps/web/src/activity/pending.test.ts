import type { App } from "@grasp-os/shared/apps";
import {
  agentIdSchema,
  appIdSchema,
  connectionIdSchema,
  permissionIdSchema,
  triggerIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import type { ConnectionLabel, Permission } from "@grasp-os/shared/permissions";
import { i18n } from "@lingui/core";
import { describe, expect, it } from "vite-plus/test";

import { messages as dutch } from "../locales/nl/messages.po";
import {
  objectOf,
  requestAsker,
  requestNextRun,
  requestWords,
  reviewedVersionText,
  subjectOf,
} from "./pending.tsx";
import type { NotOnConnection } from "./pending.tsx";

const app = "11111111-1111-4111-8111-111111111111";

/** An agent's request to call `app`'s functions with `actions`. */
const onApp = (actions: string[]): NotOnConnection => ({
  id: permissionIdSchema.parse(crypto.randomUUID()),
  subject: { type: "agent", agentId: agentIdSchema.parse("agent") },
  object: { type: "app", appId: appIdSchema.parse(app) },
  actions,
  binding: "APP",
  status: "requested",
  requestedBy: "person",
  requestedAt: "2026-10-22T00:00:00.000Z",
  grantedBy: null,
  grantedAt: null,
  revokedBy: null,
  revokedAt: null,
  requestedVia: null,
  chat: null,
});

const directory = { people: new Map(), teams: new Map(), apps: new Map() };

describe("a pending request on an App", () => {
  it("says which of the App's functions each action calls, and no more", () => {
    expect(
      [["read"], ["write"], ["read", "write"]].map((actions) =>
        objectOf(onApp(actions), directory)
      )
    ).toStrictEqual([
      expect.stringMatching(/^Queries of /u),
      expect.stringMatching(/^Mutations and actions of /u),
      expect.stringMatching(/^Queries, mutations and actions of /u),
    ]);
  });

  it("names the one function a workflow asks to call by its path, and what it may do", () => {
    const asked: NotOnConnection = {
      ...onApp(["call"]),
      subject: {
        type: "workflow",
        workflowId: workflowResourceIdSchema.parse(
          "55555555-5555-4555-8555-555555555555"
        ),
      },
      object: { type: "app", appId: appIdSchema.parse(app), function: "f1" },
    };

    expect([
      objectOf({ ...asked, functionName: "notes.create" }, directory),
      objectOf(asked, directory),
    ]).toStrictEqual([
      expect.stringMatching(/^Calls notes\.create of .+ read or change/u),
      // Its ID, once no current version gives it a path.
      expect.stringMatching(/^Calls f1 of /u),
    ]);
  });
});

/** App `app`, live at version 3. */
const liveApp: App = {
  id: appIdSchema.parse(app),
  name: "Pipeline",
  description: "",
  owner: "person",
  responsible: "person",
  audience: null,
  blueprint: null,
  currentVersion: 3,
  liveLabel: "26.12.1",
  archived: false,
  link: null,
  process: null,
  createdAt: "2026-10-01T09:00:00.000Z",
};

describe("the version an admin reviews", () => {
  it("is the live one of the App whose function a workflow asks to call, as of an App that asks", () => {
    const calls: Permission = {
      ...onApp(["call"]),
      subject: {
        type: "workflow",
        workflowId: workflowResourceIdSchema.parse(
          "55555555-5555-4555-8555-555555555555"
        ),
      },
      object: { type: "app", appId: appIdSchema.parse(app), function: "f1" },
    };
    const live = { ...directory, apps: new Map([[app, liveApp]]) };
    const unpublished = {
      ...directory,
      apps: new Map([
        [app, { ...liveApp, currentVersion: null, liveLabel: null }],
      ]),
    };

    expect({
      live: reviewedVersionText(calls, live),
      unpublished: reviewedVersionText(calls, unpublished),
    }).toStrictEqual({ live: "26.12.1", unpublished: "None live" });
  });
});

/** A workflow's request to read a connection. */
const onConnection = (): Permission => ({
  ...onApp([]),
  subject: {
    type: "workflow",
    workflowId: workflowResourceIdSchema.parse(
      "33333333-3333-4333-8333-333333333333"
    ),
  },
  object: {
    type: "connection",
    connectionId: connectionIdSchema.parse(
      "22222222-2222-4222-8222-222222222222"
    ),
  },
  actions: ["read"],
});

const workflow = workflowResourceIdSchema.parse(
  "44444444-4444-4444-8444-444444444444"
);

/** A trigger's request to start `workflow`, with the names core gave. */
const startRequest = (
  workflowNames?: Record<string, string>
): NotOnConnection => ({
  ...onApp(["start"]),
  subject: {
    type: "trigger",
    triggerId: triggerIdSchema.parse("55555555-5555-4555-8555-555555555555"),
  },
  object: { type: "workflow", workflowId: workflow },
  ...(workflowNames === undefined ? {} : { workflowNames }),
});

/** `onConnection`, its connection labelled `label` by core. */
const labelled = (label: ConnectionLabel): Permission => {
  const asked = onConnection();
  const id =
    asked.object.type === "connection" ? asked.object.connectionId : "";
  return { ...asked, connectionLabels: { [id]: label } };
};
const hubspot = (account: string | null): ConnectionLabel => ({
  kind: "named",
  provider: "hubspot",
  account,
});

describe("a pending request for a connection", () => {
  const listed = {
    ...directory,
    integrations: new Map([["hubspot", "HubSpot"]]),
  };

  it("names a shared connection by its integration and its account, and by its integration alone without an account", () => {
    const words = [
      requestWords(labelled(hubspot("sales@acme.test")), listed),
      requestWords(labelled(hubspot(null)), listed),
    ];

    expect({
      words,
      provider: words.some((each) => each.includes("hubspot")),
    }).toStrictEqual({
      words: [
        expect.stringMatching(
          /: read on Connection HubSpot · sales@acme\.test$/u
        ),
        expect.stringMatching(/: read on Connection HubSpot$/u),
      ],
      // Its provider's ID, never: the catalog names it.
      provider: false,
    });
  });

  it("names an integration the catalog no longer lists by its provider's ID", () => {
    expect(
      requestWords(labelled(hubspot("sales@acme.test")), directory)
    ).toMatch(/: read on Connection hubspot · sales@acme\.test$/u);
  });
});

describe("a pending request of an agent", () => {
  it("names the agent by the name core gave it, and by its ID only where core couldn't", () => {
    const asked = onApp(["read"]);

    expect({
      named: subjectOf(
        { ...asked, agentNames: { agent: "Stephen" } },
        directory
      ),
      unnamed: subjectOf(asked, directory),
    }).toStrictEqual({ named: "Agent Stephen", unnamed: "Agent agent" });
  });
});

describe("a pending request that names a workflow", () => {
  it("names the workflow a trigger starts, and by its ID only where core couldn't name it", () => {
    expect({
      named: objectOf(
        startRequest({ [workflow]: "invoice-approval" }),
        directory
      ),
      unnamed: objectOf(startRequest(), directory),
    }).toStrictEqual({
      named: "Workflow invoice-approval",
      unnamed: `Workflow ${workflow}`,
    });
  });

  it("names the workflow that asks", () => {
    const asking = onConnection();
    const { subject } = asking;
    const id = subject.type === "workflow" ? subject.workflowId : "";

    expect({
      named: subjectOf(
        { ...asking, workflowNames: { [id]: "nightly-report" } },
        directory
      ),
      unnamed: subjectOf(asking, directory),
    }).toStrictEqual({
      named: "Workflow nightly-report",
      unnamed: `Workflow ${id}`,
    });
  });
});

/**
 * `startRequest` from a trigger of `kind`, on weekdays at 09:00 in
 * Amsterdam where it is a schedule, on a CRM's won deals where it is a
 * connection's.
 */
const triggered = (kind: "schedule" | "email" | "connector"): Permission => ({
  ...startRequest({ [workflow]: "invoice-approval" }),
  trigger: {
    kind,
    schedule:
      kind === "schedule"
        ? { cron: "0 9 * * 1-5", timeZone: "Europe/Amsterdam" }
        : null,
    event: kind === "connector" ? "sample-deals/deal.won" : null,
    connection:
      kind === "connector"
        ? { connectionId: "connection-crm", resource: null }
        : null,
    source: null,
    eventAction: kind === "connector" ? "deals.list" : null,
    eventDescription: kind === "connector" ? "A deal is won" : null,
  },
});

describe("a schedule trigger asking to start its workflow", () => {
  // A Tuesday at noon in Amsterdam: the next run is Wednesday at 09:00 there.
  const now = new Date("2026-11-17T11:00:00.000Z");

  it("says what it is and when it next runs, in the schedule's own zone, any other trigger by its kind and workflow, and a connection's by its event too", () => {
    const scheduled = requestWords(triggered("schedule"), directory, now);
    const other = requestWords(triggered("email"), directory, now);

    const next = requestNextRun(triggered("schedule"), now) ?? "";

    expect({
      scheduled,
      next: next.startsWith("Next run "),
      day: next.includes("18"),
      hour: next.includes("09:00"),
      cron: next.includes("* *"),
      otherNext: requestNextRun(triggered("email"), now),
      other: other.endsWith(": start on Workflow invoice-approval"),
      asker: requestAsker(triggered("schedule"), directory, now),
      otherAsker: requestAsker(triggered("email"), directory, now),
      connectionAsker: requestAsker(triggered("connector"), directory, now),
    }).toStrictEqual({
      scheduled: "Schedule for invoice-approval",
      next: true,
      day: true,
      hour: true,
      cron: false,
      otherNext: undefined,
      other: true,
      asker: "Schedule for invoice-approval",
      otherAsker: "Email trigger for invoice-approval",
      connectionAsker:
        "Connection trigger for invoice-approval (A deal is won)",
    });
  });

  it("names a connection's trigger by Grasp's own event in the page's language, and by any other as the trigger kept it", () => {
    const declared = triggered("connector");
    const mail: Permission = {
      ...declared,
      trigger: {
        kind: "connector",
        schedule: null,
        event: "m365.mail.received",
        connection: { connectionId: "connection-ms", resource: null },
        source: null,
        eventAction: "users.messages.list",
        eventDescription: "New mail arrives in a mailbox",
      },
    };
    i18n.loadAndActivate({ locale: "nl", messages: dutch });
    const askers = [mail, declared].map((each) =>
      requestAsker(each, directory, now)
    );
    i18n.loadAndActivate({ locale: "en", messages: {} });

    expect(askers).toStrictEqual([
      "Verbindingstrigger voor invoice-approval (Er komt nieuwe e-mail binnen in een postvak)",
      "Verbindingstrigger voor invoice-approval (A deal is won)",
    ]);
  });

  it("names a webhook trigger by the event type its source sends, even one that reads as Grasp's own", () => {
    const declared = triggered("connector");
    const webhook: Permission = {
      ...declared,
      trigger: {
        kind: "webhook",
        schedule: null,
        event: "m365.mail.received",
        connection: null,
        source: { id: "source-shop", name: "Shop", deleted: false },
        eventAction: null,
        eventDescription: null,
      },
    };
    i18n.loadAndActivate({ locale: "nl", messages: dutch });
    const asker = requestAsker(webhook, directory, now);
    i18n.loadAndActivate({ locale: "en", messages: {} });

    expect(asker).toBe(
      "Webhooktrigger voor invoice-approval (Bij m365.mail.received-gebeurtenissen van Shop)"
    );
  });
});
