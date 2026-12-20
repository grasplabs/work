import { bindingErrors } from "@grasp-os/shared/binding-approvals";
import type { BindingSubject } from "@grasp-os/shared/binding-approvals";
import { brainGapErrors } from "@grasp-os/shared/brain-records";
import {
  homePreferencesErrors,
  homePreferencesSchema,
  noHomePreferences,
} from "@grasp-os/shared/home-preferences";
import type {
  HomeApi,
  FilteredMail,
  HomePrepared,
  HomePreferences,
  OriginalEmail,
  PreparedCard,
} from "@grasp-os/shared/home-preferences";
import type { OpportunityDiscovery } from "@grasp-os/shared/opportunities";
import type { Identity } from "@grasp-os/shared/rpc";
import type {
  HomeItemStateEntry,
  WaitingBriefMeta,
  WaitingFeed,
  WaitingItem,
  WaitingVerdict,
} from "@grasp-os/shared/waiting";
import { waitingErrors } from "@grasp-os/shared/waiting";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { Toaster, toast } from "@grasp-os/ui/components/toast";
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
import type { z } from "zod";

import { ChatFooter } from "../chat/chat-body.tsx";
import { GlobalChatProvider, useGlobalChat } from "../chat/global-chat.tsx";
import { useWaitingFeed } from "../inbox/sidebar-inbox.tsx";
import { Route as homeRoute } from "../routes/_shell.inbox.tsx";
import { tabOn } from "../test-core.ts";
import { untilShown } from "../test-dom.ts";
import { useCore } from "../use-core.ts";
import { at, person } from "./home-fixtures.ts";
import { countOpenHomeItems } from "./home-items.ts";
import { useUnsentGuard } from "./home-unsent.ts";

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

/** A read core can be made to fail: of connections, or of what waits. */
type Unavailable =
  | "list"
  | "catalog"
  | "appRequests"
  | "waiting"
  | "prepareCards";

/** Takes Home down after a test. */
export const closeHome = () => {
  act(() => {
    toast.dismiss();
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
  useUnsentGuard(useCore());
  return (
    <>
      {feed === undefined ? null : (
        <span data-sidebar-count="">{countOpenHomeItems(feed)}</span>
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
  filtered,
  accounts = [],
  apps = [],
  requests = [],
  providers = ["google", "microsoft"],
  who = person,
  discovery,
  refuse,
  item,
  setAside = {},
  unread = [],
  models,
  preferences = noHomePreferences,
  unreadableAt,
  holdSaves = false,
  holdRefresh = false,
  failReads = 0,
  brief,
  writtenOnRefresh,
  drafts = {},
  paused = false,
  down,
  unmade = {},
  sendRefusals = [],
  originals,
  signature = null,
  rewriteDraft,
  beforeDismiss,
  beforeSnooze,
  beforeReopen,
  beforeFollowUp,
  beforeSend,
  beforeUpload,
  beforePrepare,
}: {
  items: WaitingItem[];
  discovery?: () => Promise<OpportunityDiscovery>;
  filtered?: FilteredMail[];
  /** What core waits for before it marks an item done, by its ID. */
  beforeDismiss?: (itemId: string) => Promise<null>;
  beforeSnooze?: Promise<null>;
  beforeReopen?: Promise<null>;
  beforeFollowUp?: Promise<null>;
  beforeSend?: Promise<null>;
  beforeUpload?: Promise<null>;
  beforePrepare?: Promise<null>;
  /** Optional Home brief metadata on the feed. */
  brief?: Partial<WaitingBriefMeta>;
  /** Items added when Look again (`home.makeBrief`) runs. */
  writtenOnRefresh?: WaitingItem[];
  /** What core prepares for a mail, by its item, once asked. */
  drafts?: Record<string, HomePrepared>;
  /** Home spent its share of the day: nothing more is prepared ahead. */
  paused?: boolean;
  /** The calls core fails from the start. */
  down?: readonly Unavailable[];
  /** What core says of a mail it has no draft for yet, the first times it is asked. */
  unmade?: Record<string, ("preparing" | "retryable" | "unavailable")[]>;
  /** Why core refuses each send, the first ones; the ones after go out. */
  sendRefusals?: (
    | "home.slot_taken"
    | "home.times_changed"
    | "home.thread_moved"
    | "home.send_unknown"
  )[];
  /** The whole of a mail as its mailbox gives it, by its item; another can't be read. */
  originals?: Record<string, OriginalEmail>;
  /** The signature of the mailbox a reply goes out from. */
  signature?: string | null;
  rewriteDraft?: HomeApi["rewriteDraft"];
  /** Each Look again waits until the test lets it through (`letRefreshThrough`). */
  holdRefresh?: boolean;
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
    source?: "native" | "connector";
    accountName?: string;
  }[];
  /** Apps besides the two suites in core's catalog, offered unless said. */
  apps?: {
    id: string;
    name: string;
    source: "native" | "connector";
    auth: "managed" | "key";
    offered?: boolean;
    /** Only an admin connects it, for everyone. */
    sharedOnly?: boolean;
  }[];
  /** The apps people asked for, by name, each by one person. */
  requests?: string[];
  providers?: string[];
  unread?: WaitingFeed["unread"];
  /** What the person set aside already, by item ID. */
  setAside?: Record<string, HomeItemStateEntry>;
  who?: Identity;
  refuse?:
    | "restoreFiltered"
    | "settle"
    | "reopen"
    | "approveBinding"
    | "brain.gap_invalid"
    | "brain.gap_closed";
  /** The card picked by the address (`?item=`). */
  item?: string;
  /** What the person chose for Home, as core keeps it: saved once already. */
  preferences?: z.input<typeof homePreferencesSchema>;
  /** The saved choices can't be read, kept at this version, until a save replaces them. */
  unreadableAt?: number;
  /** Each save waits until the test lets it through (`letSavesThrough`). */
  holdSaves?: boolean;
  /**
   * The reads of Home's choices that fail, the first ones; each read after
   * them waits until the test lets it through (`letReadsThrough`).
   */
  failReads?: number;
}) => {
  let listed = items;
  const states = new Map<string, HomeItemStateEntry>(Object.entries(setAside));
  let refusing = refuse;
  // Who is signed in, and their connections: another may sign in meanwhile.
  let current = who;
  let listing = accounts;
  // The reads of connections core fails from now on.
  const unavailable = new Set<Unavailable>(down);
  const refuseIf = (call: Unavailable) => {
    if (unavailable.has(call)) {
      throw new Error("Core unavailable");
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
  // Home's choices as core keeps them, and which save they are.
  let kept = {
    preferences: homePreferencesSchema.parse(preferences),
    version: 1,
  };
  const saves: { preferences: HomePreferences; version: number }[] = [];
  const muted: { itemId: string }[] = [];
  const prepares: Parameters<HomeApi["prepareCards"]>[0][] = [];
  const uploads: Parameters<HomeApi["uploadAttachment"]>[0][] = [];
  const removed: Parameters<HomeApi["removeAttachment"]>[0][] = [];
  const replies: Parameters<HomeApi["sendReply"]>[0][] = [];
  const followUps: Parameters<HomeApi["followUp"]>[0][] = [];
  const opened: Parameters<HomeApi["originalEmail"]>[0][] = [];
  const refusals = [...sendRefusals];
  const unmadeYet = new Map(
    Object.entries(unmade).map(([id, statuses]) => [id, [...statuses]])
  );
  let refreshes = 0;
  let spent = paused;
  let unreadable = unreadableAt;
  // The saves held, each let through when the test says.
  let held = Promise.withResolvers<null>();
  // The Look again calls held, each let through when the test says.
  let heldRefresh = Promise.withResolvers<null>();
  // The reads of Home's choices still to fail, and the reads held after them.
  let failing = failReads;
  let heldReads = Promise.withResolvers<null>();
  const restores: string[] = [];
  const signed: string[] = [];
  const asked = {
    restores,
    starts,
    saves,
    muted,
    prepares,
    replies,
    uploads,
    removed,
    followUps,
    opened,
    signed,
    get refreshes() {
      return refreshes;
    },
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
    ...(brief === undefined
      ? {}
      : {
          brief: {
            making: false,
            canMake: true,
            madeAt: at,
            muteRuleCount: kept.preferences.muteRules.length,
            syncIssues: [],
            ...brief,
          },
        }),
  });
  /** Keeps what the person set aside, as core answers it. */
  const keep = async (id: string, state: HomeItemStateEntry) => {
    states.set(id, state);
    return await Promise.resolve(state);
  };
  const core = tabOn({
    opportunities: { discovery },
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
              products:
                id === "google"
                  ? ["Gmail", "Google Calendar", "Google Drive"]
                  : ["Outlook", "OneDrive", "SharePoint"],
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
    waiting: {
      list: async () => {
        await Promise.resolve();
        refuseIf("waiting");
        return feed();
      },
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
        await beforeSnooze;
        const { itemId, snoozeUntil } = input;
        return await keep(itemId, {
          status: "snoozed",
          snoozeUntil,
          updatedAt: at,
        });
      },
      dismiss: async (input: { itemId: string }) => {
        asked.dismiss.push(input);
        await beforeDismiss?.(input.itemId);
        return await keep(input.itemId, { status: "dismissed", updatedAt: at });
      },
      reopen: async (input: { itemId: string }) => {
        asked.reopen.push(input);
        await beforeReopen;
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
    home: {
      filtered: async () =>
        await Promise.resolve(
          (filtered ?? []).filter((message) => !restores.includes(message.id))
        ),
      restoreFiltered: async (id: string) => {
        await Promise.resolve();
        if (refusing === "restoreFiltered") {
          refusing = undefined;
          throw homePreferencesErrors.create("home.filtered_unavailable");
        }
        restores.push(id);
      },
      preferences: async () => {
        await Promise.resolve();
        if (failReads > 0) {
          if (failing > 0) {
            failing -= 1;
            throw new Error("Core unavailable");
          }
          await heldReads.promise;
        }
        if (unreadable !== undefined) {
          throw homePreferencesErrors.create("home.preferences_unreadable", {
            version: unreadable,
          });
        }
        return kept;
      },
      // Each active connection the person may choose, by its app's name.
      choosable: async () =>
        await Promise.resolve(
          listing.flatMap(
            ({ status, provider = "google", accountName = null }, index) =>
              status === "active"
                ? [
                    {
                      id: `connection-${index}`,
                      name: provider === "google" ? "Gmail" : "Outlook",
                      account: accountName,
                    },
                  ]
                : []
          )
        ),
      setPreferences: async (next: HomePreferences, version: number) => {
        saves.push({ preferences: next, version });
        await (holdSaves ? held.promise : Promise.resolve(null));
        // As core: a save names the version kept, else another saved since.
        if (version !== (unreadable ?? kept.version)) {
          throw homePreferencesErrors.create("home.preferences_changed");
        }
        kept = { preferences: next, version: version + 1 };
        unreadable = undefined;
        return kept;
      },
      brief: async () =>
        await Promise.resolve({
          brief: null,
          making: brief?.making ?? false,
          canMake: brief?.canMake ?? true,
        }),
      makeBrief: async () => {
        refreshes += 1;
        await (holdRefresh ? heldRefresh.promise : Promise.resolve(null));
        if (writtenOnRefresh !== undefined) {
          listed = [...writtenOnRefresh, ...listed];
        }
        return { brief: null, making: false, canMake: true };
      },
      prepareCards: async (input: (typeof prepares)[number]) => {
        prepares.push(input);
        await beforePrepare;
        refuseIf("prepareCards");
        return {
          cards: Object.fromEntries(
            input.itemIds.map((id): [string, PreparedCard] => {
              if (input.ahead && spent) {
                return [id, { status: "paused" }];
              }
              const status = unmadeYet.get(id)?.shift();
              const prepared = drafts[id];
              return [
                id,
                status !== undefined || prepared === undefined
                  ? { status: status ?? "retryable" }
                  : { status: "ready", prepared },
              ];
            })
          ),
        };
      },
      uploadAttachment: async (input: (typeof uploads)[number]) => {
        uploads.push(input);
        const attachmentId = `file-${String(uploads.length)}`;
        await beforeUpload;
        return { attachmentId, name: input.name };
      },
      removeAttachment: async (input: (typeof removed)[number]) => {
        removed.push(input);
        await Promise.resolve();
      },
      originalEmail: async (input: (typeof opened)[number]) => {
        opened.push(input);
        await Promise.resolve();
        const mail = originals?.[input.itemId];
        if (mail === undefined) {
          throw new Error("Mailbox unavailable");
        }
        return mail;
      },
      rewriteDraft,
      signature: async ({ itemId }: { itemId: string }) => {
        signed.push(itemId);
        return await Promise.resolve(signature);
      },
      sendReply: async (input: (typeof replies)[number]) => {
        replies.push(input);
        await beforeSend;
        const refusal = refusals.shift();
        if (refusal !== undefined) {
          throw homePreferencesErrors.create(refusal);
        }
        await keep(input.itemId, { status: "dismissed", updatedAt: at });
        return { updatedAt: at };
      },
      // As core: done, the card says so from then on.
      followUp: async (input: (typeof followUps)[number]) => {
        followUps.push(input);
        await beforeFollowUp;
        listed = listed.map((each) =>
          each.kind === "brief" &&
          each.id === input.itemId &&
          each.prepared !== null
            ? {
                ...each,
                prepared: {
                  ...each.prepared,
                  followUps: each.prepared.followUps.map((action, index) =>
                    index === input.index ? { ...action, done: true } : action
                  ),
                },
              }
            : each
        );
      },
      muteSimilar: async (input: { itemId: string }) => {
        muted.push(input);
        await Promise.resolve();
        const found = listed.find(
          (each) => each.kind === "brief" && each.id === input.itemId
        );
        if (found?.kind !== "brief") {
          throw waitingErrors.create("waiting.invalid_item");
        }
        if (found.entry.kind !== "reply") {
          throw homePreferencesErrors.create("home.mute_not_supported");
        }
        const clean = found.entry.text
          .replaceAll(
            /[\p{Cc}\p{Cf}\p{Pi}\p{Pf}\u2028\u2029"'`\u201A\u201E\u275B-\u2760\u300C-\u300F\u301D-\u301F\uFF02\uFF07\uFF40<>\\]/gu,
            " "
          )
          .replaceAll(/\s+/gu, " ")
          .trim();
        const rule =
          found.source?.name === undefined
            ? `Things like “${clean}”`
            : `Things like “${clean}” from ${found.source.name}`;
        const lower = rule.toLowerCase();
        const exists = kept.preferences.muteRules.some(
          (each) => each.toLowerCase() === lower
        );
        if (!exists && kept.preferences.muteRules.length >= 20) {
          throw homePreferencesErrors.create("home.rules_limit_reached");
        }
        if (!exists) {
          kept = {
            preferences: {
              ...kept.preferences,
              muteRules: [...kept.preferences.muteRules, rule],
            },
            version: kept.version + 1,
          };
        }
        await keep(input.itemId, { status: "dismissed", updatedAt: at });
        return {
          rule,
          preferences: kept.preferences,
          version: kept.version,
          added: !exists,
          updatedAt: at,
        };
      },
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
  const elsewhere = createRoute({
    getParentRoute: () => shell,
    path: "/elsewhere",
  });
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([home, elsewhere])]),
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
        <Toaster />
      </I18nProvider>
    );
    await router.load();
  });
  await untilShown("[data-sidebar-count]");
  return {
    asked,
    /** Home reads what waits again, the sidebar's count with it, as after an act. */
    readAgain: async () => {
      await act(async () => {
        await router.invalidate({ sync: true });
      });
    },
    /** Core lists `next` from now on, and Home reads it. */
    change: async (next: WaitingItem[]) => {
      listed = next;
      await act(async () => {
        await router.invalidate({ sync: true });
      });
    },
    /** The person comes back to Home. */
    comeBack: async () => {
      await act(async () => {
        await router.navigate({ href: "/inbox" });
      });
    },
    /** The person goes to another page of Grasp. */
    leave: async () => {
      await act(async () => {
        await router.navigate({ href: "/elsewhere" });
      });
    },
    /** Home has its share of the day again. */
    resume: () => {
      spent = false;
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
    /** The person connects `theirs` in another tab: Home doesn't read again for it. */
    connectElsewhere: (theirs: typeof accounts) => {
      listing = theirs;
    },
    /** Core offers `next` from now on, as once an admin connected a provider. */
    offer: (next: readonly string[]) => {
      offering = next;
    },
    /** Another window saves `next` as Home's choices, a version on. */
    saveElsewhere: (next: z.input<typeof homePreferencesSchema>) => {
      kept = {
        preferences: homePreferencesSchema.parse(next),
        version: (unreadable ?? kept.version) + 1,
      };
      unreadable = undefined;
    },
    /** Lets the reads of Home's choices held so far through, and what they read settle. */
    letReadsThrough: async () => {
      await act(async () => {
        heldReads.resolve(null);
        heldReads = Promise.withResolvers<null>();
        await Promise.resolve();
      });
    },
    /** Lets the saves held so far through, and what core answers settle. */
    letSavesThrough: async () => {
      await act(async () => {
        held.resolve(null);
        held = Promise.withResolvers<null>();
        await Promise.resolve();
      });
    },
    /** Lets the Look again calls held so far through, and what core answers settle. */
    letRefreshThrough: async () => {
      await act(async () => {
        heldRefresh.resolve(null);
        heldRefresh = Promise.withResolvers<null>();
        await Promise.resolve();
      });
    },
  };
};

/** The card looked at: the one whose row is lit. */
export const staged = (): HTMLElement => {
  const id = document
    .querySelector('[data-home-row] [aria-current="page"]')
    ?.closest<HTMLElement>("[data-home-row]")?.dataset.homeRow;
  const card = document.querySelector<HTMLElement>(
    `[data-home-item="${CSS.escape(id ?? "")}"]`
  );
  if (card === null) {
    throw new Error("No card looked at");
  }
  return card;
};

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

/** The mail of `id`, in the card of all mail. */
export const mailOf = (id: string): HTMLElement => {
  const mail = document.querySelector<HTMLElement>(`[data-home-mail="${id}"]`);
  if (mail === null) {
    throw new Error(`No mail ${id}`);
  }
  return mail;
};

/**
 * Goes to `id` as a person does: to its card by its row, or, a mail among
 * others, by opening it where it is folded. Gives that card, or that mail.
 */
export const pickRow = async (id: string): Promise<HTMLElement> => {
  const toggle = document.querySelector<HTMLElement>(
    `[data-home-mail="${id}"] h3 button[aria-expanded]`
  );
  if (toggle === null) {
    // With the mouse: from the keyboard (`press`), focus goes to the card too.
    await act(async () => {
      document.querySelector(`[data-home-row="${id}"] a`)?.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          detail: 1,
        })
      );
      await Promise.resolve();
    });
    return staged();
  }
  if (toggle.getAttribute("aria-expanded") === "false") {
    await press(toggle);
  }
  return mailOf(id);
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

/** Opens a mail's rarer actions, as a person does, and gives the one called `name`. */
export const rareAction = async (
  within: ParentNode,
  name: string
): Promise<HTMLElement | undefined> => {
  const more = buttonIn(within, "More actions");
  more?.focus();
  await press(more);
  await untilShown('[role="menuitem"]');
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.textContent.trim() === name
  );
};

export const homeMenu = async (name: string) => {
  const trigger = buttonIn(document, "Home menu");
  trigger?.focus();
  await press(trigger);
  await untilShown('[role="menuitem"]');
  await press(
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent.trim() === name
    )
  );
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
  } else if (text.includes("You're all caught up.")) {
    home = 0;
  }
  const sidebar = document.querySelector("[data-sidebar-count]")?.textContent;
  return { home, sidebar: sidebar === undefined ? undefined : Number(sidebar) };
};

/** What Home said was done, for a screen reader. */
export const said = (): string =>
  document.querySelector("output[aria-live]")?.textContent ?? "";
