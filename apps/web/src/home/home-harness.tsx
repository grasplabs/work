import { bindingErrors } from "@grasp-os/shared/binding-approvals";
import type { BindingSubject } from "@grasp-os/shared/binding-approvals";
import type {
  BrainContestedFact,
  BrainMemoryPageNext,
  BrainMemoryPlace,
} from "@grasp-os/shared/brain-memories";
import { brainGapErrors } from "@grasp-os/shared/brain-records";
import {
  homeBriefFormat,
  homePreferencesErrors,
} from "@grasp-os/shared/home-preferences";
import type {
  HomeBrief,
  HomeBriefEntry,
  HomePreferencesView,
} from "@grasp-os/shared/home-preferences";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import type {
  HomeItemStateEntry,
  WaitingFeed,
  WaitingItem,
  WaitingVerdict,
} from "@grasp-os/shared/waiting";
import { waitingErrors } from "@grasp-os/shared/waiting";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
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
import type { AnyRoute } from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { ChatFooter } from "../chat/chat-body.tsx";
import { GlobalChatProvider, useGlobalChat } from "../chat/global-chat.tsx";
import {
  useWaitingConflicts,
  useWaitingFeed,
} from "../inbox/sidebar-inbox.tsx";
import { Route as homeRoute } from "../routes/_shell.inbox.tsx";
import { tabOn } from "../test-core.ts";
import { untilShown } from "../test-dom.ts";
import { at, person } from "./home-fixtures.ts";
import { countOpenHomeItems } from "./home-items.ts";

// Home at its address in tests, under a frame that counts what waits as
// the sidebar's Home row does (`useWaitingFeed`) and holds Grasp's chat
// with its box, as the shell does (global-chat.tsx), over the tab's
// connection to a fake core at its RPC session: core's feed of what waits,
// which keeps what each verdict settles, and what the person snoozes,
// dismisses and reopens, as core does. Nothing of Home's own is faked.

// Home's component and loader share a split chunk. Load it with the
// harness so a cold transform can't outlive the first test and mount a
// second Home after teardown.
await homeRoute.options.component?.preload?.();

/** Whether `verdict` settles `item`, as core takes it by its kind's own ID. */
const settles = (item: WaitingItem, verdict: WaitingVerdict): boolean => {
  if (verdict.kind === "unknownOutcome") {
    return (
      item.kind === "unknownOutcome" &&
      item.outcome.key.idempotencyKey === verdict.key.idempotencyKey
    );
  }
  return item.id === `${verdict.kind}:${verdict.id}`;
};

let root: Root | undefined;

/** A read of connections core can be made to fail. */
type Unavailable = "list" | "catalog" | "appRequests" | "makeBrief";

/** Takes Home down after a test. */
export const closeHome = () => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
};

/** The chat's foot, as its panel shows it: the box, and a question offered above it. */
const ChatBox = () => <ChatFooter chat={useGlobalChat()} listening={false} />;

/** The frame's count of what waits, as the sidebar's Home row shows it, and the chat's box. */
const Frame = ({ who }: { who: Identity }) => {
  const feed = useWaitingFeed(who);
  const conflicts = useWaitingConflicts(who);
  return (
    <>
      {feed === undefined ? null : (
        <span data-sidebar-count="">{countOpenHomeItems(feed, conflicts)}</span>
      )}
      <Outlet />
      <ChatBox />
    </>
  );
};

/**
 * Home for `who`, with `items` waiting: what core was asked, and the
 * sidebar's count. `refuse` names the call core refuses, once.
 */
export const openHome = async ({
  items,
  accounts = [],
  apps = [],
  requests = [],
  providers = ["google", "microsoft"],
  who = person,
  refuse,
  item,
  setAside = {},
  unread = [],
  models,
  contested = [],
  emptyBrief = false,
  briefReads = [],
  briefGap,
  briefRead,
}: {
  items: WaitingItem[];
  /** Whether the brief core makes has nothing left to show, each of its sentences having named an address. */
  emptyBrief?: boolean;
  /** The connections the person's brief reads, as chosen in Home's setup before Home opens. */
  briefReads?: string[];
  /** What the brief core makes couldn't read: two chosen apps, its apps Grasp hasn't synced yet, or any app at all. */
  briefGap?: "unreachable" | "unsynced" | "sourceless";
  /** How core answers the first read of the brief: it fails once, waits for `releaseBrief`, or says one is being made. */
  briefRead?: "failsOnce" | "held" | "making";
  /** The facts sources disagree on that core lists, each settled once a side is kept. */
  contested?: BrainContestedFact[];
  /** The models core offers the chat; `[]` while no AI provider is connected. Unread without. */
  models?: readonly string[];
  /**
   * The person's connections, as core lists them: to Google Workspace
   * unless `provider` names another app, by `source` (native unless given).
   */
  accounts?: {
    scope: "personal" | "shared";
    status: "active" | "needs_reauth" | "disconnected";
    provider?: string;
    source?: "native" | "composio" | "connector";
    accountName?: string;
  }[];
  /** Apps besides the two suites in core's catalog, offered unless said. */
  apps?: {
    id: string;
    name: string;
    source: "native" | "composio" | "connector";
    auth: "managed" | "key";
    offered?: boolean;
  }[];
  /** The apps people asked for, by name, each by one person. */
  requests?: string[];
  providers?: string[];
  unread?: WaitingFeed["unread"];
  /** What the person set aside already, by item ID. */
  setAside?: Record<string, HomeItemStateEntry>;
  who?: Identity;
  refuse?:
    | "settle"
    | "reopen"
    | "approveBinding"
    | "brain.gap_invalid"
    | "brain.gap_closed";
  /** The card picked by the address (`?item=`). */
  item?: string;
}) => {
  let listed = items;
  let disagreeing = contested;
  let failing = false;
  const states = new Map<string, HomeItemStateEntry>(Object.entries(setAside));
  let refusing = refuse;
  let briefFirst = briefRead;
  const briefHeld = Promise.withResolvers<boolean>();
  // A brief being made, held until let go (`holdMake`).
  let making: Promise<unknown> = Promise.resolve();
  // Who is signed in, and their connections: another may sign in meanwhile.
  let current = who;
  let listing = accounts;
  // The reads of connections core fails from now on.
  const unavailable = new Set<Unavailable>();
  const refuseIf = (call: Unavailable) => {
    if (unavailable.has(call)) {
      throw new Error("Connections unavailable");
    }
  };
  let reads = 0;
  const settled: WaitingVerdict[] = [];
  const snoozed: unknown[] = [];
  const dismissed: unknown[] = [];
  const reopened: unknown[] = [];
  const approved: { subject: BindingSubject; input: unknown }[] = [];
  const answers: string[] = [];
  const markRead: { ids: string[]; upTo: string }[] = [];
  const sent: string[] = [];
  // The models core offers now: an admin may connect a provider meanwhile.
  let offering = models ?? [];
  const starts: unknown[] = [];
  // The person's Home choices and brief, as core keeps them.
  let chosen: HomePreferencesView = {
    preferences: {
      enabledConnectionIds: briefReads.map((id) =>
        connectionIdSchema.parse(id)
      ),
      focusRules: [],
      muteRules: [],
    },
    version: 0,
  };
  let brief: HomeBrief | null = null;
  const saves: unknown[] = [];
  const asked = {
    starts,
    saves,
    answers,
    sent,
    settle: settled,
    snooze: snoozed,
    dismiss: dismissed,
    reopen: reopened,
    approveBinding: approved,
    markRead,
  };
  const feed = (): WaitingFeed => ({
    readAt: `2026-11-17T09:${String((reads += 1) % 60).padStart(2, "0")}:00.000Z`,
    items: [...listed],
    itemStates: Object.fromEntries(
      [...states].filter(
        ([, state]) =>
          state.status !== "snoozed" ||
          Date.parse(state.snoozeUntil) > Date.now()
      )
    ),
    unread,
    unreadNotifications: 0,
  });
  /** Keeps what the person set aside, as core answers it. */
  const keep = async (id: string, state: HomeItemStateEntry) => {
    states.set(id, state);
    return await Promise.resolve(state);
  };
  const core = tabOn({
    whoami: async () => await Promise.resolve(current),
    connections: {
      list: async () => {
        await Promise.resolve();
        refuseIf("list");
        return listing.map(
          (
            {
              provider = "google",
              source = "native",
              accountName = null,
              ...account
            },
            index
          ) => ({
            ...account,
            id: `connection-${index}`,
            provider,
            source,
            accountName,
            createdAt: at,
            ...(source === "native" &&
              (provider === "google" || provider === "microsoft") && {
                suite: true,
              }),
          })
        );
      },
      catalog: async () => {
        await Promise.resolve();
        refuseIf("catalog");
        return {
          entries: [
            ...["google", "microsoft"].map((id) => ({
              id,
              source: "native",
              suite: true,
              auth: "managed",
              name: id === "google" ? "Google Workspace" : "Microsoft 365",
              offered: providers.includes(id),
              logo: null,
              categories: [],
              group: "Other",
            })),
            ...apps.map(({ offered = true, ...app }) => ({
              ...app,
              offered,
              logo: null,
              categories: [],
              group: "Other",
            })),
          ],
        };
      },
      appRequests: async () => {
        await Promise.resolve();
        refuseIf("appRequests");
        return requests.map((name, index) => ({
          id: `request-${index}`,
          name,
          why: null,
          url: null,
          requestedBy: { userId: `asker-${index}`, name: null },
          requestedAt: at,
          askers: [{ userId: `asker-${index}`, askedAt: at }],
        }));
      },
      start: async (request: unknown) => {
        starts.push(request);
        await Promise.resolve();
        throw new Error("Sign-in unavailable");
      },
    },
    home: {
      preferences: async () => await Promise.resolve(chosen),
      choosable: async () => {
        await Promise.resolve();
        refuseIf("list");
        return listing.flatMap(
          ({ status, provider = "google", accountName = null }, index) =>
            status === "active"
              ? [
                  {
                    id: `connection-${index}`,
                    name: provider,
                    account: accountName,
                  },
                ]
              : []
        );
      },
      setPreferences: async (
        preferences: HomePreferencesView["preferences"],
        version: number
      ) => {
        saves.push({ preferences, version });
        chosen = { preferences, version: version + 1 };
        return await Promise.resolve(chosen);
      },
      // Without models given, as if a provider were connected.
      brief: async () => {
        const beingMade = briefFirst === "making";
        if (beingMade) {
          briefFirst = undefined;
        }
        if (briefFirst === "failsOnce") {
          briefFirst = undefined;
          throw new Error("Core couldn't read the brief.");
        }
        if (briefFirst === "held") {
          briefFirst = undefined;
          await briefHeld.promise;
        }
        return {
          brief,
          making: beingMade,
          canMake: models === undefined || offering.length > 0,
        };
      },
      makeBrief: async () => {
        await Promise.resolve();
        if (unavailable.has("makeBrief")) {
          throw homePreferencesErrors.create("home.brief_failed");
        }
        // Made from the apps chosen when it was asked for.
        const from =
          briefGap === "sourceless"
            ? []
            : chosen.preferences.enabledConnectionIds;
        await making;
        // Made now, with a meeting later today and one tomorrow morning.
        const now = new Date();
        const today = new Date(now);
        today.setHours(23, 30, 0, 0);
        const tomorrow = new Date(now);
        tomorrow.setDate(now.getDate() + 1);
        tomorrow.setHours(9, 0, 0, 0);
        const cites = from.map((connectionId) => ({
          key: `sync:${connectionId}/1/a`,
          connectionId,
        }));
        const entries: HomeBriefEntry[] = [
          {
            kind: "reply",
            text: "Lena asks for the signed contract",
            at: null,
            cites,
          },
          {
            kind: "meeting",
            text: "Planning with Acme",
            at: tomorrow.toISOString(),
            cites,
          },
          {
            kind: "meeting",
            text: "Quarterly review with Acme",
            at: today.toISOString(),
            cites,
          },
          { kind: "other", text: "Invoices are due Friday", at: null, cites },
        ];
        brief = {
          format: homeBriefFormat,
          madeAt: now.toISOString(),
          since: at,
          entries: emptyBrief ? [] : entries,
          sources: from.map((connectionId) => ({
            connectionId,
            // As connect names the person's own work accounts.
            name: connectionId.endsWith("-1")
              ? "Microsoft 365"
              : "Google Workspace",
            items: briefGap === "unsynced" ? 0 : 1,
            synced: briefGap !== "unsynced",
            more: false,
          })),
          unreachable: briefGap === "unreachable" ? 2 : 0,
        };
        return await Promise.resolve({ brief, making: false, canMake: true });
      },
    },
    waiting: {
      list: async () => await Promise.resolve(feed()),
      settle: async (verdict: WaitingVerdict) => {
        asked.settle.push(verdict);
        await Promise.resolve();
        if (refusing === "settle") {
          refusing = undefined;
          throw waitingErrors.create("waiting.invalid_item");
        }
        listed = listed.filter((each) => !settles(each, verdict));
        return { kind: verdict.kind };
      },
      snooze: async (input: { itemId: string; snoozeUntil: string }) => {
        asked.snooze.push(input);
        const { itemId, snoozeUntil } = input;
        return await keep(itemId, {
          status: "snoozed",
          snoozeUntil,
          updatedAt: at,
        });
      },
      dismiss: async (input: { itemId: string }) => {
        asked.dismiss.push(input);
        return await keep(input.itemId, { status: "dismissed", updatedAt: at });
      },
      reopen: async (input: { itemId: string }) => {
        asked.reopen.push(input);
        await Promise.resolve();
        if (refusing === "reopen") {
          refusing = undefined;
          throw waitingErrors.create("waiting.invalid_item");
        }
        states.delete(input.itemId);
      },
    },
    bindingApprovals: {
      approve: async (subject: BindingSubject, input: { alias: string }) => {
        asked.approveBinding.push({ subject, input });
        await Promise.resolve();
        if (refusing === "approveBinding") {
          refusing = undefined;
          throw bindingErrors.create("binding.conflict");
        }
        // The binding approved waits no more; the version, while one does.
        listed = listed.flatMap((each): WaitingItem[] => {
          if (
            each.kind !== "bindingApproval" ||
            each.pending.subject.type !== subject.type ||
            each.pending.subject.id !== subject.id
          ) {
            return [each];
          }
          const bindings = each.pending.bindings.filter(
            ({ alias }) => alias !== input.alias
          );
          return bindings.length === 0
            ? []
            : [{ ...each, pending: { ...each.pending, bindings } }];
        });
        return {};
      },
    },
    brain: {
      answerGap: async (id: string, text: string) => {
        answers.push(text);
        await Promise.resolve();
        if (
          refusing === "brain.gap_invalid" ||
          refusing === "brain.gap_closed"
        ) {
          const code = refusing;
          refusing = undefined;
          throw brainGapErrors.create(code);
        }
        listed = listed.filter(
          (each) => each.kind !== "openQuestion" || each.notification.gap !== id
        );
        return {};
      },
    },
    notifications: {
      markRead: async (ids: string[], upTo: string) => {
        asked.markRead.push({ ids, upTo });
        await Promise.resolve();
      },
    },
    unknownOutcomes: { listAll: async () => await Promise.resolve([]) },
    brainMemories: {
      // Once `failsOnPageTwo`, a first page that points at a second, which fails.
      contested: async (next?: BrainMemoryPageNext | null) => {
        if (failing && next !== null && next !== undefined) {
          throw new Error("Core couldn't read the second page.");
        }
        return await Promise.resolve({
          facts: [...disagreeing],
          next: failing
            ? { store: "shared" as const, after: { page: "2" } }
            : null,
        });
      },
      // As core keeps a side: `nothing` once nothing contests it any more.
      confirm: async ({ store, memory }: BrainMemoryPlace) => {
        const of = (fact: BrainContestedFact) =>
          fact.sides.some((side) => side.store === store && side.id === memory);
        const was = disagreeing.length;
        disagreeing = disagreeing.filter((fact) => !of(fact));
        return await Promise.resolve(
          disagreeing.length < was ? "done" : "nothing"
        );
      },
      ownEntity: async () => await Promise.resolve(null),
    },
    apps: { list: async () => await Promise.resolve([]) },
    members: {
      list: async () => await Promise.resolve([]),
      teams: async () => await Promise.resolve([]),
    },
    workflows: { overview: async () => await Promise.resolve([]) },
    ...(models === undefined
      ? {}
      : {
          chats: {
            offered: async () =>
              await Promise.resolve({ models: [...offering], efforts: {} }),
            // A question sent from the box: its words, taken.
            send: async (_chatId: string, question: { text: string }) => {
              sent.push(question.text);
              await Promise.resolve();
            },
            // The chat a question made: it never ends, and sends nothing.
            watch: async () => await Promise.withResolvers<never>().promise,
          },
        }),
  });
  const top = createRootRoute({ component: Outlet });
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: current }),
    component: () => (
      <GlobalChatProvider>
        <Frame who={current} />
      </GlobalChatProvider>
    ),
  });
  // SAFETY: Home's place in the tree, as routeTree.gen.ts gives it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const home = homeRoute.update({
    id: "/inbox",
    path: "/inbox",
    getParentRoute: () => shell,
  } as never) as AnyRoute;
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([home])]),
    history: createMemoryHistory({
      initialEntries: [item === undefined ? "/inbox" : `/inbox?item=${item}`],
    }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <SidebarProvider>
          <RouterProvider router={router} />
        </SidebarProvider>
      </I18nProvider>
    );
    await router.load();
  });
  await untilShown("[data-sidebar-count]");
  return {
    asked,
    /** Core answers the brief's first read, held until now (`briefRead: "held"`). */
    releaseBrief: async () => {
      await act(async () => {
        briefHeld.resolve(true);
        await Promise.resolve();
      });
    },
    /** Holds the next brief being made until the returned call lets it go. */
    holdMake: () => {
      const held = Promise.withResolvers<boolean>();
      making = held.promise;
      return async () => {
        await act(async () => {
          held.resolve(true);
          await Promise.resolve();
        });
      };
    },
    /** Someone else settled every disagreement meanwhile: core lists none. */
    settledElsewhere: () => {
      disagreeing = [];
    },
    /** Core's disagreements fail from their second page on, which their first now names. */
    failsOnPageTwo: () => {
      failing = true;
    },
    /** Home reads what waits again, the sidebar's count with it, as after an act. */
    readAgain: async () => {
      await act(async () => {
        await router.invalidate({ sync: true });
      });
    },
    /** Core fails `call` from now on. */
    fail: (call: Unavailable) => {
      unavailable.add(call);
    },
    /** Core answers `call` again. */
    mend: (call: Unavailable) => {
      unavailable.delete(call);
    },
    /** `next` signs in in this tab, with their own connections, and Home reads again. */
    become: async (next: Identity, theirs: typeof accounts = []) => {
      current = next;
      listing = theirs;
      await act(async () => {
        await router.invalidate({ sync: true });
      });
    },
    /** Core offers `next` from now on, as once an admin connected a provider. */
    offer: (next: readonly string[]) => {
      offering = next;
    },
  };
};

/** The button in `within` whose name is `name`: its label, else its words. */
export const buttonIn = (
  within: ParentNode,
  name: string
): HTMLButtonElement | undefined =>
  [...within.querySelectorAll("button")].find(
    (each) =>
      (each.getAttribute("aria-label") ?? each.textContent.trim()) === name
  );

/** Presses `button` as a person does, and lets what it starts settle. */
export const press = async (button: HTMLElement | undefined) => {
  if (button === undefined) {
    throw new Error("Nothing to press");
  }
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
};

/** What Home's greeting says waits, and the sidebar's count. */
export const counts = () => {
  const text = document.body.textContent;
  const many = /(?<count>\d+) things are waiting for you\./u.exec(text);
  let home: number | undefined;
  if (many?.groups?.count !== undefined) {
    home = Number(many.groups.count);
  } else if (text.includes("One thing is waiting for you.")) {
    home = 1;
  } else if (text.includes("There are no open tasks at the moment.")) {
    home = 0;
  }
  const sidebar = document.querySelector("[data-sidebar-count]")?.textContent;
  return { home, sidebar: sidebar === undefined ? undefined : Number(sidebar) };
};

/** What Home said was done, for a screen reader. */
export const said = (): string =>
  [...document.querySelectorAll("output[aria-live]")].find(
    // The brief's section says its own.
    (each) => each.closest("[aria-labelledby$='-title']") === null
  )?.textContent ?? "";
