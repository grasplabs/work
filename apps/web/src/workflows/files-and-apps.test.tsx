// @vitest-environment happy-dom
import { bindingErrors } from "@grasp-os/shared/binding-approvals";
import type {
  BindingTarget,
  ServedAsks,
  ListedBindingApproval,
  PendingBindings,
} from "@grasp-os/shared/binding-approvals";
import type { WorkflowResourceVersion } from "@grasp-os/shared/workflow-resources";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import type { Loaded } from "../core/load-from-core.tsx";
import { formatDateTime } from "../format.ts";
import { FilesAndApps } from "./files-and-apps.tsx";

// A workflow's What it may use dialog against core's RPC as the page reaches
// it, faked: core keeps what an admin approves and revokes, and lists as
// waiting only the bindings no active approval serves, so what the dialog
// shows after a change is what core holds. An admin approves a decision
// with the people and teams they pick, and a connector with the target
// core offers, each for the version listed, and revokes an approval once
// they confirm; anyone else sees what is approved, never what waits, and
// revokes nothing.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const workflow = "workflow-quotes";

const crmTarget: BindingTarget = {
  kind: "connector",
  permissionId: "permission-crm",
  contract: "connector.hubspot@1",
};

/** What version 2 declares that waits, before anything is approved. */
const waiting: PendingBindings["bindings"] = [
  {
    alias: "approval",
    kind: "decision",
    contractId: "grasp/approval",
    offered: [],
  },
  {
    alias: "crm",
    kind: "connector",
    contractId: "connector.hubspot@1",
    offered: [{ target: crmTarget, label: "HUBSPOT: connector.hubspot@1" }],
  },
];

/** Version 2, which declares `approval` and `crm` as catalog bindings. */
const versionTwo: WorkflowResourceVersion = {
  kind: "workflow",
  resourceId: workflow,
  version: 2,
  contractVersion: "1.0.0",
  label: "26.11.2",
  definitionHash: "definition",
  contractHash: "contract",
  manifestHash: "manifest",
  bindings: [
    {
      alias: "approval",
      kind: "decision",
      contractId: "grasp/approval",
      fingerprint: "fingerprint-approval",
    },
    {
      alias: "crm",
      kind: "connector",
      contractId: "connector.hubspot@1",
      fingerprint: "fingerprint",
    },
  ],
  modelSteeredWrites: [],
  build: { hash: "build" },
  author: "user-ada",
  createdAt: "2026-11-04T09:00:00.000Z",
};

/** The versions as the page usually reads them. */
const versionsRead: Loaded<WorkflowResourceVersion[]> = {
  state: "ready",
  data: [versionTwo],
};

/** How often the page around the dialog was read. */
const pageReads = { count: 0 };

/** What those a version may ask are called. */
const askedNames: Readonly<Record<string, string>> = {
  "person:user-ada": "Ada Lovelace",
  "team:team-finance": "Finance",
};

/** A binding a version declares. */
const declares = (
  alias: string,
  kind: WorkflowResourceVersion["bindings"][number]["kind"],
  contractId: string
) => ({ alias, kind, contractId, fingerprint: alias });

/** An admin's active approval of `crm` for version 2, as core lists it. */
const crmApproval = (id: string): ListedBindingApproval => ({
  id,
  subject: { type: "workflow", id: workflow },
  label: "HUBSPOT: connector.hubspot@1",
  alias: "crm",
  kind: "connector",
  contractId: "connector.hubspot@1",
  declarationHash: "fingerprint",
  fingerprint: null,
  target: crmTarget,
  reviewedVersion: 2,
  status: "active",
  approvedBy: "user-grace",
  approvedAt: "2026-11-04T09:00:00.000Z",
  revokedBy: null,
  revokedAt: null,
});

/** An admin's active approval of `approval` for `version`, answered by `deciders`. */
const decisionApproval = (
  version: number,
  deciders: string[]
): ListedBindingApproval => ({
  id: `approval-decision-${version}`,
  subject: { type: "workflow", id: workflow },
  label: "",
  alias: "approval",
  kind: "decision",
  contractId: "grasp/approval",
  declarationHash: "fingerprint-approval",
  fingerprint: null,
  target: { kind: "decision", deciders },
  reviewedVersion: version,
  status: "active",
  approvedBy: "user-grace",
  approvedAt: "2026-11-04T09:00:00.000Z",
  revokedBy: null,
  revokedAt: null,
});

/**
 * Core as the dialog reaches it, holding the active approvals `initial` and
 * keeping each approval and revocation asked of it; its first read of the
 * connections catalog answers only once `answerFirstCatalog` lets it, as a
 * cold catalog can take seconds.
 */
const fakeCore = (
  initial: ListedBindingApproval[] = [],
  people = [
    { userId: "user-ada", name: "Ada Lovelace", email: "ada@acme.test" },
  ]
) => {
  const approved: {
    subject: unknown;
    input: { alias: string; target: BindingTarget };
  }[] = [];
  const revoked: { subject: unknown; approval: string }[] = [];
  const active = [...initial];
  /**
   * Whom the live version asks through its decision, with whom an approval
   * of it covers: by its own name, or `through` a role they have.
   */
  const asks: {
    deciders: string[];
    through: Readonly<Record<string, string>>;
    chosenByRun: boolean;
    fails: boolean;
    /** The live version and the approval core compared them with. */
    version: number;
    approval?: string;
  } = {
    deciders: [],
    through: {},
    chosenByRun: false,
    fails: false,
    version: 2,
  };
  const askedNow = (): ServedAsks => {
    const serving = active.find(({ alias }) => alias === "approval");
    const target = serving?.target;
    const covered = target?.kind === "decision" ? target.deciders : [];
    return {
      alias: "approval",
      version: asks.version,
      approval: asks.approval ?? serving?.id ?? null,
      asked: asks.deciders.map((decider) => ({
        decider,
        name: askedNames[decider] ?? null,
        state:
          covered.includes(decider) ||
          covered.includes(asks.through[decider] ?? "")
            ? "covered"
            : "uncovered",
      })),
      chosenByRun: asks.chosenByRun,
    };
  };
  const asked: string[] = [];
  /** What was read of core, in turn, the live version by itself among it. */
  const reads: string[] = [];
  /** Its live version read by itself: whether that fails, or waits. */
  const live: { fails: boolean; until?: Promise<unknown> } = { fails: false };
  const firstCatalog = Promise.withResolvers<boolean>();
  let catalogReads = 0;
  const workflowResources = {
    // Whom its builders may name: names alone, for no one else.
    members: {
      candidates: async () => {
        reads.push("names");
        return await Promise.resolve({
          people: people.map(({ userId, name }) => ({ id: userId, name })),
          teams: [{ id: "team-finance", name: "Finance" }],
        });
      },
    },
    knowledge: async () => await Promise.resolve([]),
    files: async () => {
      reads.push("files");
      return await Promise.resolve([]);
    },
  };
  const bindingApprovals = {
    // The list includes active approvals for every version.
    asks: async () => {
      await Promise.resolve();
      reads.push("asks");
      if (asks.fails) {
        throw new Error("Core isn't answering.");
      }
      return [askedNow()];
    },
    list: async () => {
      reads.push("approvals");
      return await Promise.resolve([...active]);
    },
    pendingOf: async (subject: {
      type: "workflow";
      id: string;
    }): Promise<PendingBindings[]> => {
      await Promise.resolve();
      asked.push("pendingOf");
      const done = new Set(
        active
          .filter(
            ({ kind, reviewedVersion }) =>
              kind !== "connector" || reviewedVersion === 2
          )
          .map(({ alias }) => alias)
      );
      const left = waiting
        .filter(({ alias }) => !done.has(alias))
        .map((each) =>
          each.kind === "decision" && asks.deciders.length > 0
            ? { ...each, asks: askedNow() }
            : each
        );
      return left.length === 0
        ? []
        : [
            {
              subject: { ...subject, name: "Quotes" },
              version: 2,
              bindings: left,
            },
          ];
    },
    approve: async (
      subject: unknown,
      input: {
        alias: string;
        target: BindingTarget;
        reviewed: { version: number; approval?: string | null };
      }
    ) => {
      await Promise.resolve();
      const serving = active.find(({ alias }) => alias === input.alias);
      if (input.reviewed.approval !== (serving?.id ?? null)) {
        throw bindingErrors.create("binding.conflict");
      }
      approved.push({ subject, input });
      const approval =
        input.target.kind === "decision"
          ? {
              ...decisionApproval(2, input.target.deciders),
              id: `approval-${input.alias}-${approved.length}`,
            }
          : crmApproval(`approval-${input.alias}-${approved.length}`);
      // In place of the one its declaration had, as core replaces it.
      const was = active.findIndex(({ alias }) => alias === input.alias);
      if (was !== -1) {
        active.splice(was, 1);
      }
      active.push(approval);
      return approval;
    },
    revoke: async (subject: unknown, approval: string) => {
      await Promise.resolve();
      revoked.push({ subject, approval });
      const at = active.findIndex((each) => each.id === approval);
      if (at !== -1) {
        active.splice(at, 1);
      }
    },
  };
  const session = {
    versions: {
      get: async (_item: unknown, version: number) => {
        await Promise.resolve();
        reads.push(`version ${version}`);
        await live.until;
        if (live.fails) {
          throw new Error("Core isn't answering.");
        }
        return versionTwo;
      },
    },
    workflowResources,
    bindingApprovals,
    connections: {
      catalog: async () => {
        catalogReads += 1;
        if (catalogReads === 1) {
          await firstCatalog.promise;
        }
        return { entries: [] };
      },
      list: async () => await Promise.resolve([]),
    },
    workflows: {
      byConnection: async () => await Promise.resolve([]),
    },
    organization: {
      teams: async () =>
        await Promise.resolve([{ id: "team-finance", name: "Finance" }]),
    },
    members: {
      list: async () => await Promise.resolve(people),
    },
  };
  return {
    session,
    approved,
    revoked,
    asked,
    reads,
    live,
    asks,
    /** Another admin approves `with_` in place of what serves its binding. */
    approvedByOther: (with_: ListedBindingApproval) => {
      const at = active.findIndex(({ alias }) => alias === with_.alias);
      active.splice(at === -1 ? active.length : at, 1, with_);
    },
    answerFirstCatalog: () => {
      firstCatalog.resolve(true);
    },
  };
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

/** The tab on `session`, for an admin who approves when `approves`. */
const shown = async (
  session: ReturnType<typeof fakeCore>["session"],
  approves: boolean,
  people: ReadonlyMap<string, string> = new Map([
    ["user-grace", "Grace Hopper"],
  ]),
  versions: Loaded<WorkflowResourceVersion[]> = versionsRead,
  builds = true
): Promise<void> => {
  const core = {
    connected: false,
    onConnected: () => () => {
      // It never comes back by itself here.
    },
    withSession: async <T,>(
      action: (reached: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  const rootRoute = createRootRoute({
    loader: () => {
      pageReads.count += 1;
      return null;
    },
    component: () => (
      <FilesAndApps
        approves={approves}
        builds={builds}
        currentVersion={2}
        names={{ people, me: "user-ada" }}
        versions={versions}
        workflow={workflow}
      />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory(),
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
  await settled();
};

/** Closes the dialog's page. */
const leave = (): void => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.innerHTML = "";
};

const press = async (element: Element | null | undefined) => {
  if (!(element instanceof HTMLElement)) {
    throw new TypeError("Nothing to press");
  }
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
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

const buttons = (name: string): HTMLButtonElement[] =>
  [...document.querySelectorAll("button")].filter(
    (each) => each.getAttribute("aria-label") === name || wordsOf(each) === name
  );

const button = (name: string): HTMLButtonElement | undefined =>
  buttons(name)[0];

/** What a listed permission is for, as its row leads with it. */
const titleOf = (row: Element): string | undefined =>
  row.querySelector('[data-slot="item-title"]')?.textContent.trim();

/**
 * What the live version's permission titled `title` says, each piece of
 * text apart, without what its closed details hold.
 */
const listed = (title: string): string[] | undefined => {
  const row = [
    ...document.querySelectorAll(
      '[aria-label="Permissions of version 26.11.2"] > li'
    ),
  ].find((each) => titleOf(each) === title);
  return row === undefined
    ? undefined
    : [...row.querySelectorAll("*")]
        .filter(
          (each) =>
            each.children.length === 0 &&
            each.closest("[aria-hidden='true'], [hidden]") === null
        )
        .map((each) => each.textContent.trim());
};

/** Everything the page says now. */
const textNow = (): string => document.body.textContent;

/** What the dialog says it did, each message apart. */
const saidNow = (): string[] =>
  [...document.querySelectorAll("output")].map((each) => each.textContent);

/** The open list's search field. */
const searchField = (): HTMLInputElement => {
  const field = document.querySelector(
    'input[aria-label="Search people, teams and roles"]'
  );
  if (!(field instanceof HTMLInputElement)) {
    throw new TypeError("No search field");
  }
  return field;
};

/** Types `words` into `field`, in place of what it held, as a person does. */
const typeInto = async (field: HTMLInputElement, words: string) => {
  await act(async () => {
    field.focus();
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(field, words);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await settled();
};

/** Opens the list of who answers and picks `name` from it. */
const pick = async (name: string) => {
  await press(button("Add who answers"));
  await press(
    [...document.querySelectorAll('[role="option"]')].find((each) =>
      each.textContent.trim().endsWith(name)
    )
  );
};

const found = async (words: string): Promise<string[]> => {
  await typeInto(searchField(), words);
  return [...document.querySelectorAll('[role="option"]')].map((each) =>
    wordsOf(each)
  );
};

describe("a workflow's What it may use dialog", () => {
  afterEach(leave);

  it("lets an admin approve a decision with the people, teams and roles they pick, and a connector with the target offered, until nothing waits, saying once what they did last", async () => {
    const { session, approved, answerFirstCatalog } = fakeCore();
    answerFirstCatalog();
    await shown(session, true);
    const unpicked = button(
      "Approve permission for “Ask for approval”"
    )?.disabled;

    await pick("Ada Lovelace");
    await pick("Finance");
    await pick("Everyone with the Admin role");
    await press(button("Approve permission for “Ask for approval”"));
    await press(button("Approve permission for “Use HubSpot”"));
    const waits = document.body.textContent.includes(
      "Waiting for your approval"
    );
    const said = saidNow();
    await press(button("Revoke permission for “Use HubSpot”"));
    // The dialog's own button, after the row's.
    await press(buttons("Revoke").at(-1));

    expect({
      unpicked,
      approved,
      waits,
      said,
      saidAfterRevoking: saidNow(),
    }).toStrictEqual({
      unpicked: true,
      approved: [
        {
          subject: { type: "workflow", id: workflow },
          input: {
            alias: "approval",
            target: {
              kind: "decision",
              deciders: ["person:user-ada", "team:team-finance", "role:admin"],
            },
            reviewed: { version: 2, approval: null },
          },
        },
        {
          subject: { type: "workflow", id: workflow },
          input: {
            alias: "crm",
            target: crmTarget,
            reviewed: { version: 2, approval: null },
          },
        },
      ],
      waits: false,
      said: ["Approved: “Use HubSpot”."],
      saidAfterRevoking: ["Revoked: “Use HubSpot”."],
    });
  });

  it("tells apart deciders of the same name by the end of their ID, picked and to remove", async () => {
    const { session, approved, answerFirstCatalog } = fakeCore(
      [],
      [
        { userId: "user-111111", name: "Ada Lovelace", email: "ada@acme.test" },
        {
          userId: "user-222222",
          name: "Ada Lovelace",
          email: "a.lovelace@acme.test",
        },
      ]
    );
    answerFirstCatalog();
    await shown(
      session,
      true,
      new Map([
        ["user-111111", "Ada Lovelace"],
        ["user-222222", "Ada Lovelace"],
      ])
    );

    await pick("ID …222222");
    // The other Ada is still told apart from the one picked.
    await pick("ID …111111");
    const removable = [
      button("Remove Ada Lovelace (ID …222222)") !== undefined,
      button("Remove Ada Lovelace (ID …111111)") !== undefined,
    ];
    await press(button("Approve permission for “Ask for approval”"));

    expect({
      removable,
      deciders: approved.map(({ input }) =>
        "target" in input ? input.target : undefined
      ),
    }).toStrictEqual({
      removable: [true, true],
      deciders: [
        {
          kind: "decision",
          deciders: ["person:user-222222", "person:user-111111"],
        },
      ],
    });
  });

  it("finds whom to add by what was typed, as typed, in a name, an email or what tells a namesake apart, and adds the row Enter is on", async () => {
    const { session, approved, answerFirstCatalog } = fakeCore(
      [],
      [
        { userId: "user-111111", name: "Ada Lovelace", email: "ada@acme.test" },
        {
          userId: "user-222222",
          name: "Ada Lovelace",
          email: "a.lovelace@acme.test",
        },
        { userId: "user-eva", name: "Eva Bakker", email: "eva@acme.test" },
        {
          userId: "user-wouter",
          name: "Wouter van den Berg",
          email: "w.berg@acme.test",
        },
      ]
    );
    answerFirstCatalog();
    await shown(session, true);
    await press(button("Add who answers"));

    const byName = await found("Eva");
    const byEmail = await found("w.berg");
    const byHint = await found("222222");
    await act(async () => {
      searchField().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      );
      await Promise.resolve();
    });
    await settled();
    await press(button("Approve permission for “Ask for approval”"));

    expect({
      byName,
      byEmail,
      byHint,
      deciders: approved.map(({ input }) =>
        "target" in input ? input.target : undefined
      ),
    }).toStrictEqual({
      byName: ["Eva Bakker"],
      byEmail: ["Wouter van den Berg"],
      byHint: ["Ada LovelaceID …222222"],
      deciders: [{ kind: "decision", deciders: ["person:user-222222"] }],
    });
  });

  it("lists an approved decision's deciders of the same name apart", async () => {
    const { session, answerFirstCatalog } = fakeCore([
      decisionApproval(2, ["person:user-222222", "person:user-111111"]),
    ]);
    answerFirstCatalog();
    await shown(
      session,
      true,
      new Map([
        ["user-111111", "Ada Lovelace"],
        ["user-222222", "Ada Lovelace"],
      ])
    );

    expect(listed("Ask for approval")).toContain(
      "Answered by Ada Lovelace (ID …222222) and Ada Lovelace (ID …111111)"
    );
  });

  it("keeps a connector approved once the dialog's first, slower read of its apps lands after the approval", async () => {
    const { session, answerFirstCatalog } = fakeCore();
    await shown(session, true);
    await press(button("Approve permission for “Use HubSpot”"));
    const afterApproval = document.body.textContent.includes("Not connected");
    answerFirstCatalog();
    await settled();

    expect({
      afterApproval,
      afterFirstRead: document.body.textContent.includes("Not connected"),
    }).toStrictEqual({ afterApproval: false, afterFirstRead: false });
  });

  it("revokes the selected older connector by approval ID and keeps the current account available", async () => {
    const { session, revoked, answerFirstCatalog } = fakeCore([
      {
        ...crmApproval("former-crm"),
        reviewedVersion: 1,
      },
      crmApproval("live-crm"),
    ]);
    answerFirstCatalog();
    await shown(session, true);
    const current = listed("Use HubSpot");
    expect(document.body.textContent).toContain("Not used by the live version");
    await press(button("Revoke permission for “Use HubSpot” in version 1"));
    expect(document.body.textContent).toContain(
      "Runs on version 1 will fail the next time they use “Use HubSpot”."
    );
    await press(buttons("Revoke").at(-1));
    expect({
      revoked,
      said: saidNow(),
      remaining: listed("Use HubSpot"),
      currentAction: buttons("Revoke permission for “Use HubSpot”").length,
    }).toStrictEqual({
      revoked: [
        { subject: { type: "workflow", id: workflow }, approval: "former-crm" },
      ],
      said: ["Revoked “Use HubSpot” for version 1."],
      remaining: current,
      currentAction: 1,
    });
    expect(document.body.textContent).not.toContain(
      "Not used by the live version"
    );
  });

  it("lists each binding of the version that runs now with what an admin approved and who, and lets an admin revoke one once they confirm, after which it waits again", async () => {
    // The decision still serves this unchanged declaration after publication.
    const { session, revoked, answerFirstCatalog } = fakeCore([
      crmApproval("approval-crm-first"),
      decisionApproval(1, ["role:admin"]),
    ]);
    answerFirstCatalog();
    await shown(session, true);
    const before = {
      crm: listed("Use HubSpot"),
      approval: listed("Ask for approval"),
    };

    await press(button("Revoke permission for “Use HubSpot”"));
    // The dialog's own button, after the row's.
    await press(buttons("Revoke").at(-1));

    expect({
      before,
      revoked,
      after: listed("Use HubSpot"),
      waitsAgain: button("Approve permission for “Use HubSpot”") !== undefined,
    }).toStrictEqual({
      before: {
        crm: [
          "Use HubSpot",
          "HUBSPOT: connector.hubspot@1",
          `Approved by Grace Hopper on ${formatDateTime("2026-11-04T09:00:00.000Z")}`,
          "Revoke",
          "Technical details",
        ],
        approval: [
          "Ask for approval",
          "Answered by Admin",
          `Approved by Grace Hopper on ${formatDateTime("2026-11-04T09:00:00.000Z")}`,
          "Revoke",
          "Technical details",
        ],
      },
      revoked: [
        {
          subject: { type: "workflow", id: workflow },
          approval: "approval-crm-first",
        },
      ],
      after: [
        "Use HubSpot",
        "Waiting for an admin's approval",
        "Technical details",
      ],
      waitsAgain: true,
    });
  });

  it("shows anyone else what is approved, a decision's deciders by name, but never a way to revoke it", async () => {
    const { session, answerFirstCatalog } = fakeCore([
      crmApproval("approval-crm-first"),
      {
        ...crmApproval("former-crm"),
        reviewedVersion: 1,
        label: "Former account",
      },
      decisionApproval(2, [
        "person:user-grace",
        "team:team-finance",
        "role:admin",
      ]),
    ]);
    answerFirstCatalog();
    await shown(session, false);

    expect({
      approval: listed("Ask for approval")?.[1],
      crm: listed("Use HubSpot"),
      revoke: buttons("Revoke").length,
      formerAccount: document.body.textContent.includes("Former account"),
    }).toStrictEqual({
      approval: "Answered by Grace Hopper, Finance, and Admin",
      crm: [
        "Use HubSpot",
        "HUBSPOT: connector.hubspot@1",
        `Approved by Grace Hopper on ${formatDateTime("2026-11-04T09:00:00.000Z")}`,
        "Technical details",
      ],
      revoke: 0,
      formerAccount: false,
    });
  });

  it("leads each permission with what it is for, two alike told apart, and keeps its name and contract under its details", async () => {
    const { session, answerFirstCatalog } = fakeCore();
    answerFirstCatalog();
    await shown(session, false, new Map(), {
      state: "ready",
      data: [
        {
          ...versionTwo,
          bindings: [
            declares("ai", "model", "grasp/model-step"),
            declares("review", "decision", "grasp/approval"),
            declares("signoff", "decision", "grasp/approval"),
            declares("replies", "event", "grasp/email-reply"),
            declares("payments", "event", "acme/payments"),
            declares("own", "connector", "crm/contacts"),
          ],
        },
      ],
    });
    const rows = [
      ...document.querySelectorAll(
        '[aria-label="Permissions of version 26.11.2"] > li'
      ),
    ];
    const before = listed("Use AI");
    await press(rows[0]?.querySelector("button"));

    expect({
      titles: rows.map((row) => titleOf(row)),
      live: document.body.textContent.includes("Live version 26.11.2"),
      before,
      opened: listed("Use AI"),
    }).toStrictEqual({
      titles: [
        "Use AI",
        "Ask for approval: review",
        "Ask for approval: signoff",
        "Wait for email replies",
        "Wait for something to happen",
        "Use a connected app",
      ],
      live: true,
      before: [
        "Use AI",
        "Waiting for an admin's approval",
        "Technical details",
      ],
      opened: [
        "Use AI",
        "Waiting for an admin's approval",
        "Technical details",
        "Name in the workflow",
        "ai",
        "Contract",
        "model: grasp/model-step",
      ],
    });
  });

  it("shows a builder what the live version needs where the page's versions lack it or failed, reading that version once and nothing else again for it", async () => {
    const shows: unknown[] = [];
    for (const versions of [
      { state: "ready", data: [{ ...versionTwo, version: 1, bindings: [] }] },
      { state: "offline" },
    ] satisfies Loaded<WorkflowResourceVersion[]>[]) {
      const { session, reads, answerFirstCatalog } = fakeCore();
      answerFirstCatalog();
      // oxlint-disable-next-line no-await-in-loop -- one page after another
      await shown(session, false, new Map(), versions);
      shows.push({
        crm: listed("Use HubSpot"),
        approval: listed("Ask for approval"),
        unconnected: document.body.textContent.includes("Not connected"),
        reads: reads.toSorted(),
      });
      leave();
    }

    const needs = {
      crm: [
        "Use HubSpot",
        "Waiting for an admin's approval",
        "Technical details",
      ],
      approval: [
        "Ask for approval",
        "Waiting for an admin's approval",
        "Technical details",
      ],
      unconnected: true,
      // Its approvals for what is approved, and again for its apps.
      reads: ["approvals", "approvals", "asks", "files", "names", "version 2"],
    };
    expect(shows).toStrictEqual([needs, needs]);
  });

  it("says it couldn't read the live version, and shows its needs once asked again", async () => {
    const { session, live, answerFirstCatalog } = fakeCore();
    answerFirstCatalog();
    live.fails = true;
    await shown(session, false, new Map(), { state: "ready", data: [] });
    const failed = {
      retries: buttons("Try again").length,
      crm: listed("Use HubSpot"),
      noApps: document.body.textContent.includes("It works in no app."),
    };
    live.fails = false;
    await press(button("Try again"));

    expect({
      failed,
      crm: listed("Use HubSpot"),
      retries: buttons("Try again").length,
      unconnected: document.body.textContent.includes("Not connected"),
    }).toStrictEqual({
      // Its permissions and its apps, never that it has none.
      failed: { retries: 2, crm: undefined, noApps: false },
      crm: [
        "Use HubSpot",
        "Waiting for an admin's approval",
        "Technical details",
      ],
      retries: 0,
      unconnected: true,
    });
  });

  it("lets an admin approve while the live version is still read, and shows its permissions and apps once it lands", async () => {
    const { session, live, answerFirstCatalog } = fakeCore();
    answerFirstCatalog();
    const landed = Promise.withResolvers<boolean>();
    live.until = landed.promise;
    await shown(session, true, new Map(), { state: "offline" });
    await press(button("Approve permission for “Use HubSpot”"));
    const said = saidNow().includes("Approved: “Use HubSpot”.");
    landed.resolve(true);
    await settled();

    expect({
      said,
      approved: listed("Use HubSpot")?.includes("HUBSPOT: connector.hubspot@1"),
      loading: document.querySelectorAll('[aria-busy="true"]').length,
    }).toStrictEqual({ said: true, approved: true, loading: 0 });
  });

  it("tells an admin whom the workflow asks, adds them in one press but approves only as they say, and warns whom that leaves out", async () => {
    const { session, asks, approved, answerFirstCatalog } = fakeCore();
    answerFirstCatalog();
    asks.deciders = ["role:admin", "team:team-finance"];
    asks.chosenByRun = true;
    await shown(session, true);
    const opened = {
      asks: textNow().includes(
        "This workflow asks: Everyone with the Admin role and Finance"
      ),
      byRun: textNow().includes("Some people are chosen only as it runs."),
      // Nobody is chosen for them.
      approve: button("Approve permission for “Ask for approval”")?.disabled,
    };
    await pick("Ada Lovelace");
    const partly = textNow().includes(
      "Not included: Everyone with the Admin role and Finance."
    );
    const allowed =
      button("Approve permission for “Ask for approval”")?.disabled === false;
    await press(button("Add everyone it asks"));
    const all = {
      left: textNow().includes("Not included:"),
      offered: button("Add everyone it asks") !== undefined,
      approvedYet: approved.length,
    };
    await press(button("Approve permission for “Ask for approval”"));

    expect({
      opened,
      partly,
      allowed,
      all,
      deciders: approved.map(({ input }) => input.target),
      warned: textNow().includes("This approval leaves someone out"),
    }).toStrictEqual({
      opened: { asks: true, byRun: true, approve: true },
      partly: true,
      allowed: true,
      all: { left: false, offered: false, approvedYet: 0 },
      deciders: [
        {
          kind: "decision",
          deciders: ["person:user-ada", "role:admin", "team:team-finance"],
        },
      ],
      warned: false,
    });
  });

  it("warns that an approval leaves out whom the live version asks, and lets an admin approve again with them, keeping whom they had", async () => {
    const { session, asks, approved, revoked, answerFirstCatalog } = fakeCore([
      decisionApproval(1, ["person:user-ada"]),
    ]);
    answerFirstCatalog();
    asks.deciders = ["person:user-ada", "role:admin"];
    await shown(session, true, new Map([["user-ada", "Ada Lovelace"]]));
    const before = listed("Ask for approval")?.join(" ");
    await press(button("Change who answers"));
    await press(button("Add everyone it asks"));
    await press(button("Approve permission for “Ask for approval”"));

    expect(before).toContain("This approval leaves someone out");
    expect(before).toContain("Everyone with the Admin role");
    expect({
      approved: approved.map(({ input }) => input),
      // Core replaces it: starts are never refused in between.
      revoked,
      after: listed("Ask for approval")?.join(" ").includes("leaves someone"),
      said: saidNow(),
    }).toStrictEqual({
      approved: [
        {
          alias: "approval",
          target: {
            kind: "decision",
            deciders: ["person:user-ada", "role:admin"],
          },
          reviewed: { version: 2, approval: "approval-decision-1" },
        },
      ],
      revoked: [],
      after: false,
      said: ["Approved: “Ask for approval”."],
    });
  });

  it("adds back everyone the workflow asks once an admin took out who was approved, by themselves or by their role, inferring nobody", async () => {
    const seen: unknown[] = [];
    for (const { had, name, through } of [
      { had: "person:user-ada", name: "Ada Lovelace", through: {} },
      {
        had: "role:admin",
        name: "Admin",
        through: { "person:user-ada": "role:admin" },
      },
    ]) {
      const { session, asks, approved, answerFirstCatalog } = fakeCore([
        decisionApproval(1, [had]),
      ]);
      answerFirstCatalog();
      asks.deciders = ["person:user-ada", "team:team-finance"];
      asks.through = through;
      /* oxlint-disable no-await-in-loop -- one page after another */
      await shown(session, true, new Map([["user-ada", "Ada Lovelace"]]));
      await press(button("Change who answers"));
      // Covered as approved: only the team is missing.
      const before = textNow().includes("Not included: Finance.");
      await press(button(`Remove ${name}`));
      await pick("Everyone with the User role");
      const role = textNow().includes("Not included: Finance.");
      await press(button("Remove User"));
      await press(button("Add everyone it asks"));
      await press(button("Approve permission for “Ask for approval”"));
      /* oxlint-enable no-await-in-loop */
      seen.push({ before, role, deciders: approved.map(({ input }) => input) });
      leave();
    }

    const both = {
      before: true,
      // Someone with the role may be Ada: only the team is surely left out.
      role: true,
      deciders: [
        {
          alias: "approval",
          target: {
            kind: "decision",
            deciders: ["person:user-ada", "team:team-finance"],
          },
          reviewed: { version: 2, approval: "approval-decision-1" },
        },
      ],
    };
    expect(seen).toStrictEqual([both, both]);
  });

  it("says someone taken out is no longer included, and offers to add everyone only where all of them fit", async () => {
    const others = Array.from(
      { length: 14 },
      (_, index) => `person:user-${String(index)}`
    );
    const { session, asks, answerFirstCatalog } = fakeCore(
      [decisionApproval(1, ["person:user-ada", ...others])],
      [
        { userId: "user-ada", name: "Ada Lovelace", email: "" },
        { userId: "user-0", name: "Bea Jansen", email: "" },
      ]
    );
    answerFirstCatalog();
    asks.deciders = ["person:user-ada", "team:team-finance", "role:admin"];
    await shown(session, true, new Map([["user-ada", "Ada Lovelace"]]));
    await press(button("Change who answers"));
    // 15 answer, 2 more are asked, and one approval takes 16.
    const full = {
      offered: button("Add everyone it asks") !== undefined,
      byHand: button("Add who answers")?.disabled,
    };
    await press(button("Remove Ada Lovelace"));
    const removed = {
      missing: textNow().includes(
        "Not included: Ada Lovelace, Finance, and Everyone with the Admin role."
      ),
      offered: button("Add everyone it asks") !== undefined,
    };
    await press(button("Remove Bea Jansen"));

    expect({
      full,
      removed,
      fits: button("Add everyone it asks") !== undefined,
    }).toStrictEqual({
      full: { offered: false, byHand: false },
      removed: { missing: true, offered: false },
      fits: true,
    });
  });

  it("lets an admin leave who answers as it was, and never replaces an approval with the same one, which would stop the runs that wait under it", async () => {
    const { session, asks, approved, answerFirstCatalog } = fakeCore([
      decisionApproval(1, ["person:user-ada", "role:user"]),
    ]);
    answerFirstCatalog();
    asks.deciders = ["role:admin"];
    await shown(session, true);
    const approve = () => button("Approve permission for “Ask for approval”");
    await press(button("Change who answers"));
    const opened = approve()?.disabled;
    await press(button("Remove Ada Lovelace"));
    const changed = approve()?.disabled;
    // The same people again, in another order.
    await pick("Ada Lovelace");
    const same = approve()?.disabled;
    await press(button("Add everyone it asks"));
    const added = approve()?.disabled;
    await press(button("Cancel"));
    const left = { approve: approve() !== undefined, approved };
    await press(button("Change who answers"));

    expect({ opened, changed, same, added, left }).toStrictEqual({
      opened: true,
      changed: false,
      same: true,
      added: false,
      left: { approve: false, approved: [] },
    });
    // What was picked before is gone with it.
    expect(button("Remove Admin")).toBeUndefined();
  });

  it("names who answers and who approved to a builder who is no admin, and shows no ID where there is no name", async () => {
    const seen: (string | undefined)[] = [];
    for (const builds of [true, false]) {
      const { session, answerFirstCatalog } = fakeCore(
        [
          decisionApproval(2, [
            "person:user-ada",
            "team:team-finance",
            "person:user-left",
          ]),
        ],
        [
          { userId: "user-ada", name: "Ada Lovelace", email: "" },
          { userId: "user-grace", name: "Grace Hopper", email: "" },
        ]
      );
      answerFirstCatalog();
      // oxlint-disable-next-line no-await-in-loop -- one page after another
      await shown(session, false, new Map(), versionsRead, builds);
      seen.push(listed("Ask for approval")?.slice(1, 3).join(" | "));
      leave();
    }
    const at = formatDateTime("2026-11-04T09:00:00.000Z");

    expect(seen).toStrictEqual([
      `Answered by Ada Lovelace, Finance, and Someone whose name isn't shown here | Approved by Grace Hopper on ${at}`,
      `Answered by Someone whose name isn't shown here, A team whose name isn't shown here, and Someone whose name isn't shown here | Approved by Someone else on ${at}`,
    ]);
  });

  it("never shows whom another version asks, or against another approval, and reads the page again once another version is live", async () => {
    const seen: unknown[] = [];
    for (const other of [{ version: 3 }, { approval: "replaced" }]) {
      const { session, asks, answerFirstCatalog } = fakeCore([
        decisionApproval(2, ["person:user-ada"]),
      ]);
      answerFirstCatalog();
      asks.deciders = ["role:admin"];
      Object.assign(asks, other);
      pageReads.count = 0;
      // oxlint-disable-next-line no-await-in-loop -- one page after another
      await shown(session, true);
      seen.push({
        warned: textNow().includes("This approval leaves someone out"),
        pageReads: pageReads.count,
      });
      leave();
    }

    expect(seen).toStrictEqual([
      { warned: false, pageReads: 2 },
      { warned: false, pageReads: 1 },
    ]);
  });

  it("never approves over what another admin approved since, and shows that instead, whether a decision waited or was approved", async () => {
    const theirs = {
      ...decisionApproval(2, ["team:team-finance"]),
      id: "approval-theirs",
    };
    const seen: unknown[] = [];
    for (const initial of [[], [decisionApproval(1, ["person:user-ada"])]]) {
      const { session, asks, approved, approvedByOther, answerFirstCatalog } =
        fakeCore(initial);
      answerFirstCatalog();
      asks.deciders = ["role:admin"];
      pageReads.count = 0;
      /* oxlint-disable no-await-in-loop -- one page after another */
      await shown(session, true);
      if (initial.length > 0) {
        await press(button("Change who answers"));
      }
      await press(button("Add everyone it asks"));
      approvedByOther(theirs);
      await press(button("Approve permission for “Ask for approval”"));
      /* oxlint-enable no-await-in-loop */
      seen.push({
        approved,
        said: saidNow(),
        shown: listed("Ask for approval")?.includes("Answered by Finance"),
        // Picked for what is gone: nothing of it is left to send again.
        approve: button("Approve permission for “Ask for approval”"),
        pageReads: pageReads.count,
      });
      leave();
    }

    const refused = {
      approved: [],
      said: [
        "Someone else changed this at the same time. Check how it is now before you approve it again.",
      ],
      shown: true,
      approve: undefined,
      pageReads: 2,
    };
    expect(seen).toStrictEqual([refused, refused]);
  });

  it("lets an admin find and revoke an active approval the live version no longer uses, of any kind, apart from what serves it, and tells nobody else of it", async () => {
    const earlier: ListedBindingApproval[] = [
      {
        ...crmApproval("earlier-ai"),
        alias: "ai",
        kind: "model",
        contractId: "grasp/model-step",
        label: "openai/gpt-5",
        target: { kind: "model", model: "openai/gpt-5" },
        reviewedVersion: 1,
      },
      // The live decision's name, for what an earlier version declared by it.
      {
        ...decisionApproval(1, ["role:user"]),
        id: "earlier-decision",
        declarationHash: "fingerprint-earlier",
      },
    ];
    // What serves the live version is found first, as the fake looks by name.
    const serving = [decisionApproval(1, ["role:admin"]), crmApproval("crm")];
    const { session, revoked, answerFirstCatalog } = fakeCore([
      ...serving,
      ...earlier,
    ]);
    answerFirstCatalog();
    await shown(session, true);
    const live = [listed("Use HubSpot"), listed("Ask for approval")];
    const names = [
      "Revoke earlier permission for “Use AI”",
      "Revoke earlier permission for “Ask for approval”",
      "Revoke permission for “Ask for approval”",
      "Revoke permission for “Use HubSpot”",
    ];
    const offered = names.map((name) => buttons(name).length);
    await press(button("Revoke earlier permission for “Use AI”"));
    const asked = textNow().includes(
      "The live version doesn't use this. Runs of earlier versions that rely on it will fail the next time they use it, and a later version that asks for it needs a new approval."
    );
    // The dialog's own button, after the rows'.
    await press(buttons("Revoke").at(-1));
    const after = names.map((name) => buttons(name).length);
    const said = saidNow();
    const kept = [listed("Use HubSpot"), listed("Ask for approval")];
    leave();
    const other = fakeCore([...serving, ...earlier]);
    other.answerFirstCatalog();
    await shown(other.session, false);

    expect({ offered, asked, revoked, after, said }).toStrictEqual({
      offered: [1, 1, 1, 1],
      asked: true,
      revoked: [
        { subject: { type: "workflow", id: workflow }, approval: "earlier-ai" },
      ],
      after: [0, 1, 1, 1],
      said: ["Revoked: “Use AI”."],
    });
    expect(kept).toStrictEqual(live);
    expect(textNow()).not.toContain("Not used by the live version");
    expect(textNow()).not.toContain("openai/gpt-5");
  });

  it("tells a builder who is no admin whom an approval leaves out and who can change it, and someone who only uses the workflow nothing of it", async () => {
    const seen: unknown[] = [];
    for (const builds of [true, false]) {
      const { session, asks, reads, answerFirstCatalog } = fakeCore([
        decisionApproval(2, ["person:user-ada"]),
      ]);
      answerFirstCatalog();
      asks.deciders = ["role:admin"];
      // oxlint-disable-next-line no-await-in-loop -- one page after another
      await shown(session, false, new Map(), versionsRead, builds);
      const text = document.body.textContent;
      seen.push({
        warned: text.includes("This approval leaves someone out"),
        told: text.includes("Ask an admin to include them"),
        change: button("Change who answers") !== undefined,
        asked: reads.includes("asks"),
      });
      leave();
    }

    expect(seen).toStrictEqual([
      { warned: true, told: true, change: false, asked: true },
      { warned: false, told: false, change: false, asked: false },
    ]);
  });

  it("shows what is approved, and that it couldn't check whom the workflow asks, when only that can't be read", async () => {
    const { session, asks, answerFirstCatalog } = fakeCore([
      decisionApproval(2, ["role:admin"]),
    ]);
    answerFirstCatalog();
    asks.fails = true;
    await shown(session, false);
    const row = listed("Ask for approval")?.join(" ");

    expect(row).toContain("Answered by Admin");
    expect(row).toContain("Grasp couldn't check whom this workflow asks.");
  });

  it("never asks core what waits for someone who doesn't approve", async () => {
    const { session, asked, answerFirstCatalog } = fakeCore();
    answerFirstCatalog();
    await shown(session, false);

    expect({
      asked,
      waits: document.body.textContent.includes("Waiting for your approval"),
    }).toStrictEqual({ asked: [], waits: false });
  });
});
