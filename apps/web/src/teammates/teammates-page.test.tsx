// @vitest-environment happy-dom
import { setTimeout } from "node:timers/promises";

import type { ListedConnection } from "@grasp-os/shared/connections";
import type { OfferedCatalog } from "@grasp-os/shared/connector-catalog";
import { internalErrors } from "@grasp-os/shared/errors";
import { homePreferencesErrors } from "@grasp-os/shared/home-preferences";
import {
  blueprintIdSchema,
  chatIdSchema,
  connectionIdSchema,
} from "@grasp-os/shared/ids";
import type { BlueprintId } from "@grasp-os/shared/ids";
import type { Routine } from "@grasp-os/shared/routines";
import type { ChatSkill } from "@grasp-os/shared/skills";
import type {
  Card,
  Input,
  List,
  Mailbox,
  Profile,
  Public,
  Request,
  Suggested,
  TeammatesApi,
} from "@grasp-os/shared/teammates";
import {
  teammateErrors,
  teammateIdSchema,
  teammateInputs,
} from "@grasp-os/shared/teammates";
import type { WaitingFeed } from "@grasp-os/shared/waiting";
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
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { draftKeyOf } from "../chat/composer/drafts.ts";
import { SoulBar } from "../chat/soul-bar.tsx";
import { typeInPrompt } from "../chat/test-typing.ts";
import { CoreTimeoutError } from "../core/core.ts";
import { PageWithPanel } from "../frame/page-panel.tsx";
import { person } from "../home/test-fixtures.ts";
import { Route as teammatesRoute } from "../routes/_shell.teammates.tsx";
import { tabOn } from "../testing/test-core.ts";
import { tellDesks, waitingMs, writingMs } from "./sync.ts";
import { forget } from "./unsent-drafts.ts";

// Teammates at its address, over the tab's connection to a fake core at its
// RPC session, which keeps two drafts as core does: what a draft says of
// the clipboard, who copied it and what may be done with it then, whose
// words an undo brings back, and what each page reads, one of its lists
// failing.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The page's code comes as the page is first opened, as long as that takes:
// before the tests, not on the first one's time.
await teammatesRoute.options.component?.preload?.();

const teammateId =
  // SAFETY: an ID of the form core gives them, which only core makes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  "tm_0b5d2bd2-7b07-402d-8000-000000000001" as Public["teammateId"];
const idOf = (n: number) => `tmdraft_0b5d2bd2-7b07-402d-8000-00000000000${n}`;
const at = "2026-12-19T20:00:00.000Z";
const later = "2026-12-19T20:05:00.000Z";
const anna = { userId: person.userId, name: person.name };
const olga = { userId: "user-2", name: "Olga Park" };

const ada: Public = {
  teammateId,
  name: "Ada",
  role: "Customer questions",
  hue: "leaf",
  shape: "oval",
  variant: null,
  starter: "answers",
  ownerId: anna.userId,
  ownerName: anna.name,
  offersTimes: false,
  state: "active",
  shared: null,
};
const editionId = (n: number): BlueprintId =>
  blueprintIdSchema.parse(`0b5d2bd2-7b07-402d-8000-00000000000${n}`);
/** A colleague's, beside the person's own, which everyone can get their own copy of. */
const finn: Public = {
  ...ada,
  // SAFETY: an ID of the form core gives them, which only core makes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  teammateId: "tm_0b5d2bd2-7b07-402d-8000-000000000002" as Public["teammateId"],
  name: "Finn",
  ownerId: olga.userId,
  ownerName: olga.name,
  shared: {
    id: editionId(1),
    description: "Finds the answer in your own words",
  },
};
/** Another of hers. */
const another = (n: number, name: string): Public => ({
  ...finn,
  teammateId: teammateIdSchema.parse(
    `tm_0b5d2bd2-7b07-402d-8000-00000000001${n}`
  ),
  name,
});
const profile: Profile = {
  ...ada,
  generation: 1,
  rights: ["threads", "playbook", "assign", "delete"],
  calendar: null,
  management: {
    blueprintId: null,
    backupId: null,
    backupName: null,
    outsideMail: "review",
  },
};

const draftOf = (n: number, who: string): Card => ({
  teammateId,
  generation: 1,
  draftId: idOf(n),
  revision: 3,
  threadId: `thread-${n}`,
  state: "review",
  to: `${who.toLowerCase()}@client.example`,
  subject: `${who}’s question`,
  task: `${who} asks`,
  body: `Hello ${who}`,
  block: "",
  lines: [],
  questions: [],
  uncounted: [],
  unmatched: [],
  priceFiles: [],
  unreadableFiles: [],
  missing: null,
  noReplyReason: null,
  reasons: [],
  failure: null,
  failureCode: null,
  sources: [],
  slots: [],
  notes: [],
  timesUntil: null,
  mailsRead: [],
  actions: ["dismissDraft", "finishDraft", "redraft", "copyDraft"],
  updatedAt: at,
  outside: false,
  requester: anna,
  requestedAt: at,
  copied: null,
  settled: null,
});

/** What may be done with one that can be sent from here. */
const sendable: Card["actions"] = [...draftOf(1, "").actions, "approveSend"];
/** Anna's own mailboxes. */
const boxes: Mailbox[] = ["anna@acme.test", "sales@acme.test"].map(
  (from, n) => ({
    connectionId: connectionIdSchema.parse(
      `0b5d2bd2-7b07-402d-8000-00000000002${n}`
    ),
    provider: "google",
    from,
    ...(n === 0 ? { signature: "Anna Berg\nAcme" } : {}),
  })
);

/** What waits on Anna: the draft to `who`, as Home's feed gives it. */
const waitingOn = (n: number, who: string): WaitingFeed => {
  const { to: contact, state: _, ...card } = draftOf(n, who);
  return {
    readAt: at,
    items: [
      {
        kind: "teammateDraft",
        id: `teammateDraft:${card.draftId}`,
        at,
        urgent: false,
        waitsOn: { type: "person", userId: anna.userId },
        verdicts: [],
        draft: {
          ...ada,
          ...card,
          contact,
          outside: false,
          state: "review",
          reviewerRole: "owner",
        },
      },
    ],
    itemStates: {},
    unread: [],
    unreadNotifications: 0,
  };
};

/** A piece of work the person asked of `soul`, which it writes. */
const requestOf = (soul: Public, n: number): Request => ({
  ...soul,
  id: `${soul.name}-${n}`,
  to: "kim@client.example",
  subject: `${soul.name}’s piece ${n}`,
  at,
  state: "writing",
  checker: null,
});

const listOf = <T,>(items: T[]): List<T> => ({ items, next: null });

const connectionOf = (
  id: string,
  provider: string,
  more: Partial<ListedConnection> = {}
): ListedConnection => ({
  id,
  source: "connector",
  provider,
  name: provider,
  scope: "personal",
  status: "active",
  ownerUserId: anna.userId,
  connectedBy: anna.userId,
  connectedByName: anna.name,
  accountName: null,
  createdAt: at,
  ...more,
});

const catalogEntryOf = (id: string, name: string, offered = true) => ({
  source: "connector" as const,
  id,
  name,
  categories: [],
  toolCount: 2,
  logo: null,
  group: "Other" as const,
  auth: "managed" as const,
  offered,
});

type Call = keyof TeammatesApi;

/** Core takes all they say for what they want, and nothing back. */
const takesAll = async ({ said: answer }: Input<"suggest">) =>
  await Promise.resolve({ question: null, changes: {}, answer });
/** Core's teammates, with Jess's draft and Liv's, and what was asked of it. */
const fakeCore = () => {
  const cards = new Map(
    [draftOf(1, "Jess"), draftOf(2, "Liv")].map((card) => [card.draftId, card])
  );
  const asked: Call[] = [];
  const failing = new Set<Call>();
  /** What a call waits for before it answers, where a test holds it. */
  const held = new Map<Call, Promise<null>>();
  const redrafts: Pick<
    Parameters<TeammatesApi["redraft"]>[0],
    "body" | "draftId" | "files" | "removeFiles"
  >[] = [];
  /** The person's own mailboxes, off where none may send, and what they had core send. */
  let own: readonly Mailbox[] | "off" = boxes;
  const sends: Input<"approveSend">[] = [];
  const updates: Input<"update">[] = [];
  const called = async (call: Call) => {
    asked.push(call);
    await held.get(call);
    if (failing.has(call)) {
      throw internalErrors.create("internal.unexpected");
    }
  };
  const cardOf = (draftId: Card["draftId"]): Card => {
    const card = cards.get(draftId);
    if (card === undefined) {
      throw new Error("No such draft");
    }
    return card;
  };
  const change = (draftId: Card["draftId"], changed: Partial<Card>): Card => {
    const card = { ...cardOf(draftId), ...changed };
    cards.set(draftId, card);
    return card;
  };
  /** Refuses where someone else copied it since the copy the person saw. */
  const unseen = (draftId: Card["draftId"], seen: string | null) => {
    const { copied } = cardOf(draftId);
    if (
      copied !== null &&
      copied.by.userId !== anna.userId &&
      copied.at !== seen
    ) {
      throw teammateErrors.create("teammate.copied_by_other");
    }
  };
  /** Finished by `by`, or opened again: a revision on, either way. */
  const settle = (draftId: Card["draftId"], by: typeof anna | null): Card => {
    const { revision } = cardOf(draftId);
    return change(draftId, {
      revision: revision + 1,
      state: by === null ? "review" : "done",
      settled: by === null ? null : { by, at },
      actions: by === null ? draftOf(1, "").actions : ["undoDraft"],
    });
  };
  /** The person's own routines, whichever teammate they ask. */
  const routines: Routine[] = [];
  /** Refuses what was decided of another version than the one there is. */
  const fresh = (draftId: Card["draftId"], revision: number): Card => {
    const card = cardOf(draftId);
    if (card.revision !== revision) {
      throw teammateErrors.create("teammate.conflict");
    }
    return card;
  };
  /** Where an approved reply is by now: a revision on. */
  const move = (
    draftId: Card["draftId"],
    delivery: Card["delivery"],
    changed: Partial<Card> = {}
  ): Card => {
    const { delivery: _, ...card } = cardOf(draftId);
    cards.set(draftId, card);
    return change(draftId, {
      revision: card.revision + 1,
      approvedBy: anna,
      actions: [],
      ...(delivery === undefined ? {} : { delivery }),
      ...changed,
    });
  };
  const { promise: never } = Promise.withResolvers<never>();
  const blueprints: TeammatesApi["blueprints"] = {
    mark: async () => await never,
    unmark: async () => await never,
    create: async () => await never,
  };
  const teammates: Partial<TeammatesApi> &
    Pick<TeammatesApi, "blueprints" | "routines"> = {
    blueprints,
    routines: {
      // A copy, as core answers over the wire.
      list: async () => await Promise.resolve(structuredClone(routines)),
      save: async (input) => {
        await called("routines");
        const before = routines.findIndex(({ id }) => id === input.id);
        const { on = true, lastChatId = null } = routines[before] ?? {};
        const kept = { ...input, on, lastChatId };
        if (before === -1) {
          routines.push(kept);
        } else {
          routines[before] = kept;
        }
      },
      switch: async ({ id, on }) => {
        await Promise.resolve();
        const its = routines.find((routine) => routine.id === id);
        if (its !== undefined) {
          its.on = on;
        }
      },
      run: async () => await never,
      delete: async ({ id }) => {
        await Promise.resolve();
        routines.splice(
          routines.findIndex((routine) => routine.id === id),
          1
        );
      },
    },
    capabilities: async () => {
      await called("capabilities");
      return { canCreate: true };
    },
    suggest: takesAll,
    list: async ({ view }) => {
      await called("list");
      return listOf(view === "mine" ? [ada] : [ada, finn]);
    },
    people: async () => {
      await called("people");
      return listOf([]);
    },
    requests: async () => {
      await called("requests");
      return listOf([]);
    },
    get: async () => {
      await called("get");
      return profile;
    },
    threads: async ({ state }) => {
      await called("threads");
      return listOf(
        [...cards.values()]
          .filter((card) => (card.state === "done") === (state === "closed"))
          .map(({ to, ...card }) => ({
            ...card,
            contact: to,
            ...(card.state === "writing" && card.failureCode !== null
              ? { waiting: true as const }
              : {}),
          }))
      );
    },
    playbook: async () => {
      await called("playbook");
      return listOf([{ version: 1, body: "Be kind.", createdAt: at }]);
    },
    draft: async ({ draftId }) => {
      await called("draft");
      return cardOf(draftId);
    },
    copyDraft: async ({ draftId, revision, body, seenCopy }) => {
      await called("copyDraft");
      fresh(draftId, revision);
      unseen(draftId, seenCopy);
      return { text: body, seenCopy: cardOf(draftId).copied?.at ?? null };
    },
    confirmCopy: async ({ draftId, text, seenCopy }) => {
      await called("confirmCopy");
      const { body, block, copied, subject } = cardOf(draftId);
      if ((copied?.at ?? null) !== seenCopy) {
        throw teammateErrors.create("teammate.copied_by_other");
      }
      const edited = text !== [body, block].filter(Boolean).join("\n\n");
      return change(draftId, {
        copied: { by: anna, at, edited },
        edit: edited ? { subject, text, copied: true } : undefined,
      });
    },
    finishDraft: async ({ draftId }) => {
      await called("finishDraft");
      return settle(draftId, anna);
    },
    redraft: async ({ body, draftId, files, removeFiles, instruction }) => {
      await called("redraft");
      redrafts.push({ body, draftId, files, removeFiles });
      const { revision, remarks = [] } = cardOf(draftId);
      return change(draftId, {
        state: "writing",
        ...(instruction === undefined
          ? {}
          : { remarks: [...remarks, { by: anna, text: instruction }] }),
        revision: revision + 1,
        copied: null,
        edit: undefined,
      });
    },
    dismissDraft: async ({ draftId }) => {
      await called("dismissDraft");
      return change(draftId, {
        state: "dismissed",
        settled: { by: anna, at },
        actions: ["undoDraft"],
      });
    },
    undoDraft: async ({ draftId }) => {
      await called("undoDraft");
      return settle(draftId, null);
    },
    mailboxes: async () => {
      await called("mailboxes");
      if (own === "off") {
        throw homePreferencesErrors.create("home.sending_off");
      }
      return [...own];
    },
    approveSend: async (input) => {
      const { draftId, revision, seenCopy, subject, text } = input;
      await called("approveSend");
      const card = fresh(draftId, revision);
      if ((card.copied?.at ?? null) !== seenCopy) {
        throw teammateErrors.create("teammate.copied_by_other");
      }
      sends.push(input);
      return move(
        draftId,
        { state: "queued", sendAt: "2026-12-19T20:00:05.000Z" },
        { edit: { subject, text }, actions: ["undoSend"] }
      );
    },
    undoSend: async ({ draftId, revision }) => {
      await called("undoSend");
      fresh(draftId, revision);
      return move(draftId, undefined, { actions: sendable });
    },
    resolveSend: async ({ draftId, revision, outcome }) => {
      await called("resolveSend");
      const { delivery } = fresh(draftId, revision);
      if (outcome === "not_sent") {
        throw teammateErrors.create("teammate.send_unknown");
      }
      return move(
        draftId,
        { ...(delivery?.edited ? { edited: true } : {}), state: "sent" },
        { state: "done", settled: { by: anna, at } }
      );
    },
    update: async (input) => {
      await called("update");
      updates.push(input);
      return profile;
    },
  };
  return {
    teammates,
    routines,
    asked,
    failing,
    held,
    redrafts,
    sends,
    updates,
    change,
    settle,
    move,
    cardOf,
    connect: (mailboxes: readonly Mailbox[] | "off") => {
      own = mailboxes;
    },
  };
};

let root: Root | undefined;
/** The tab's connection to core, which what a person writes is kept by. */
let tab: ReturnType<typeof tabOn> | undefined;
const pageText = (): string => document.body.textContent;
/** Once `shown` holds: React shows what came in as each `act` ends. */
const until = async (shown: () => void): Promise<void> => {
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    shown();
  });
};
const buttonsNamed = (name: string): HTMLButtonElement[] =>
  [...document.querySelectorAll("button")].filter(
    (button) => button.textContent.trim() === name
  );
/** What a card with a question on it has stand out. */
const standsOut = (): string[] =>
  [
    "Write it with this",
    "Send",
    "Copy",
    "Redraft",
    "Write it again",
    "Add a price list",
  ].filter((name) => buttonsNamed(name)[0]?.dataset.variant === "default");
/** Whether Send is there and can be pressed. */
const canSend = (): boolean =>
  buttonsNamed("Send").some(
    (button) => button.getAttribute("aria-disabled") !== "true"
  );
/** Whether Send anyway waits. */
const anywayWaits = (): boolean =>
  buttonsNamed("Send anyway")[0]?.getAttribute("aria-disabled") === "true";
/** What each that `selector` finds is called. */
const namesOf = (selector: string): string[] =>
  [...document.querySelectorAll(selector)].map(
    (each) => each.getAttribute("aria-label") ?? each.textContent
  );
const linksTo = (name: string): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>("h3 a")].filter(
    ({ textContent }) => textContent === name
  );
const press = async (name: string): Promise<void> => {
  await act(async () => {
    buttonsNamed(name)[0]?.click();
    await Promise.resolve();
  });
};
/** Presses Delete in the dialog that asks first. */
const confirmDelete = async (): Promise<void> => {
  await act(async () => {
    [...document.querySelectorAll("[role='alertdialog'] button")]
      .filter((each) => each instanceof HTMLButtonElement)
      .find((each) => each.textContent === "Delete")
      ?.click();
    await Promise.resolve();
  });
};
/** Presses the page's one switch. */
const flip = async (): Promise<void> => {
  await act(async () => {
    document.querySelector<HTMLElement>('[role="switch"]')?.click();
    await Promise.resolve();
  });
};
/** What is said once the reply to `who` is on the clipboard. */
const said = (who: string): string => `Copied for ${who}@client.example.`;
const field = (): HTMLTextAreaElement | null =>
  document.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="The reply"]'
  );
const howItWorks = (): HTMLTextAreaElement | null =>
  document.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="How Ada works"]'
  );
const subjectField = (): HTMLInputElement | null =>
  document.querySelector<HTMLInputElement>('input[aria-label="Subject"]');
const writeIn = async (
  into: HTMLInputElement | HTMLTextAreaElement | null,
  text: string
): Promise<void> => {
  await act(async () => {
    if (into !== null) {
      Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(into),
        "value"
      )?.set?.call(into, text);
      into.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await Promise.resolve();
  });
};
const write = async (text: string): Promise<void> => {
  await writeIn(field(), text);
};
/** Adds a file called `name` to the box that gives a teammate work. */
const addFile = async (name: string): Promise<void> => {
  await act(async () => {
    const picker = document.querySelector('input[aria-label="Add files"]');
    if (picker !== null) {
      Object.defineProperty(picker, "files", {
        configurable: true,
        value: [new File(["Oak desk"], name)],
      });
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    }
    await Promise.resolve();
  });
};
/** Whether it says what a price list looks like. */
const saysColumns = (): boolean =>
  pageText().includes("Each line of a price list has");
/** Opens what is behind the teammate, beside its page. */
const openDetails = async (): Promise<void> => {
  await until(() => {
    expect(buttonsNamed("Details")).toHaveLength(1);
  });
  await press("Details");
};
/** The field a label with these words names. */
const labelled = (words: string): Element | null => {
  const label = [...document.querySelectorAll("label")].find(
    ({ textContent }) => textContent.trim() === words
  );
  return label === undefined
    ? null
    : document.querySelector(`[id="${label.htmlFor}"]`);
};
const inputOf = (words: string): HTMLInputElement | null => {
  const found = labelled(words);
  return found instanceof HTMLInputElement ? found : null;
};
/** All that is said in the field with `words` on it. */
const fieldOf = (words: string): string | null | undefined =>
  inputOf(words)?.closest('[data-slot="field"]')?.textContent;
const areaOf = (words: string): HTMLTextAreaElement | null => {
  const found = labelled(words);
  return found instanceof HTMLTextAreaElement ? found : null;
};
/** Each thing that was asked of the open piece of work, after who did, and where the reply to it stands. */
const conversation = (): string[] =>
  [...document.querySelectorAll("section[aria-label], article")].flatMap(
    (each) => {
      const who = each.getAttribute("aria-label") ?? "";
      if (each.tagName === "ARTICLE") {
        return ["the reply"];
      }
      return /asked/iu.test(who) ? [`${who}: ${each.textContent}`] : [];
    }
  );
/** Whether the browser would ask before this page goes. */
const asksToLeave = (): boolean =>
  !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

/** Teammates at `search`, over `core`, with what `waits` on the person if core says. */
const open = async (
  { teammates }: Pick<ReturnType<typeof fakeCore>, "teammates">,
  search: string,
  waits?: WaitingFeed,
  extra?: {
    connections?: {
      list: () => Promise<ListedConnection[]>;
      catalog: () => Promise<OfferedCatalog>;
    };
    skills?: { forChat: () => Promise<ChatSkill[]> };
    chats?: { listForSubject: () => Promise<[]> };
    soul?: typeof finn;
    chatBarOnChat?: boolean;
  }
) => {
  const core = tabOn({
    teammates,
    ...(waits === undefined
      ? {}
      : { waiting: { list: async () => await Promise.resolve(waits) } }),
    connections: extra?.connections ?? {
      list: async () => await Promise.resolve([]),
    },
    ...(extra?.skills === undefined ? {} : { skills: extra.skills }),
    ...(extra?.chats === undefined ? {} : { chats: extra.chats }),
  });
  tab = core;
  const top = createRootRoute({ component: Outlet });
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: person }),
    component: Outlet,
  });
  // SAFETY: Teammates' place in the tree, as routeTree.gen.ts gives it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const page = teammatesRoute.update({
    id: "/teammates",
    path: "/teammates",
    getParentRoute: () => shell,
  } as never) as AnyRoute;
  const ChatBar = () => (
    <SoulBar
      soul={extra?.soul ?? finn}
      sourceNames={new Map()}
      sources={[]}
      summary={undefined}
    />
  );
  const chat = createRoute({
    getParentRoute: () => shell,
    path: "/teammates/chat",
    component: ChatBar,
  });
  const chats = createRoute({
    getParentRoute: () => shell,
    path: "/chats/$chatId",
    component: extra?.chatBarOnChat === true ? ChatBar : undefined,
  });
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([page, chat, chats])]),
    history: createMemoryHistory({
      initialEntries: [
        search.startsWith("/chats/") ? search : `/teammates${search}`,
      ],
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
          <PageWithPanel>
            <RouterProvider router={router} />
          </PageWithPanel>
        </SidebarProvider>
      </I18nProvider>
    );
    await router.load();
  });
  return {
    address: () => router.state.location.href,
    /** What the browser's history keeps of where the person is. */
    kept: () => JSON.stringify(router.history.location.state),
    go: async (to: string) => {
      await act(async () => {
        await router.navigate({ href: `/teammates${to}` });
      });
    },
    /** The person comes back to the window after a while, nothing being read as they do. */
    readAgain: async () => {
      await act(async () => {
        await setTimeout(0);
      });
      const back = Date.now() + 15_000;
      vi.spyOn(Date, "now").mockReturnValue(back);
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
        await Promise.resolve();
      });
    },
  };
};
const at1 = `?item=${teammateId}&draft=${idOf(1)}`;
/** Where the work of one is. */
const workOf = (id: Public["teammateId"]): string => `?view=work&item=${id}`;
const at2 = `?item=${teammateId}&draft=${idOf(2)}`;

/** The words marked as put in or taken out, as a screen reader says them. */
const markedWords = () =>
  [...document.querySelectorAll("ins, del")].map(
    ({ localName, textContent }) => [localName, textContent]
  );

/** What the card quotes, the new sentence and the old, without what only a screen reader hears. */
const quoted = () =>
  [...document.querySelectorAll("h2 + p, h2 + p + p")].map(({ textContent }) =>
    textContent.replaceAll(/(?:Added|Removed): /gu, "")
  );

/** How often the desk says that some of it couldn't be read, its ways to what came before, and whether its work is there. */
const deskShown = () => ({
  unread: pageText().split("This couldn’t be read just now.").length - 1,
  earlier: buttonsNamed("Show earlier").length,
  work: ["Jess", "Liv"].every((who) => pageText().includes(who)),
});

/** The ways to what a Soul did before, on its page. */
const earlierWork = () =>
  [...document.querySelectorAll("a")].filter(
    ({ textContent }) => textContent === "See earlier work"
  );

/** The box in which `asked` is answered. */
const boxFor = (asked: string) =>
  document.querySelector(`[role="textbox"][aria-label="${asked}"]`);
const typeFor = async (asked: string, words: string) => {
  await until(() => {
    expect(boxFor(asked)).not.toBeNull();
  });
  await act(async () => {
    const into = boxFor(asked);
    if (into !== null) {
      typeInPrompt(into, words);
    }
    await Promise.resolve();
  });
};
const say = async (asked: string, words: string) => {
  await typeFor(asked, words);
  await act(async () => {
    boxFor(asked)?.closest("form")?.requestSubmit();
    await Promise.resolve();
  });
};
/** Has the Soul that was talked about: only then is it made. */
const addSoul = async () => {
  await until(() => {
    expect(buttonsNamed("Add to my Souls")).toHaveLength(1);
  });
  await press("Add to my Souls");
};
/** The box to ask Stephen in. */
const box = () =>
  document.querySelector<HTMLElement>('[contenteditable="true"]');
/** What throws away a Soul that wasn't finished. */
const throwsAway = () =>
  document.querySelectorAll<HTMLElement>('button[aria-label^="Throw away"]');
/** Presses the link whose name begins with `name`, once it is there. */
const follow = async (name: string) => {
  const link = () =>
    [...document.querySelectorAll<HTMLElement>("a")].find((each) =>
      (each.getAttribute("aria-label") ?? each.textContent).startsWith(name)
    );
  await until(() => {
    expect(link()).toBeDefined();
  });
  await act(async () => {
    link()?.click();
    await Promise.resolve();
  });
};
const companyTab = () =>
  [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(
    ({ textContent }) => textContent === "Company"
  );
/** Goes to the company's Souls from the person's own. */
const toCompany = async () => {
  await until(() => {
    expect(companyTab()).toBeDefined();
  });
  await act(async () => {
    companyTab()?.click();
    await Promise.resolve();
  });
};
/** The ready-made Souls on the page, each with what it is for. */
const readyMade = () => namesOf('ul[aria-label="Ready-made Souls"] a');
/** Goes to the ready-made Soul `name` from the first page, by the company's. */
const meet = async (name: string) => {
  await toCompany();
  await follow(name);
};
/** On a clock of the test's own, so many ms go by. */
const passes = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
/** The person wants nothing to move: what they say is there at once. */
const wantStillness = () => {
  vi.spyOn(window, "matchMedia").mockImplementation((query) =>
    Object.assign(new EventTarget(), {
      matches: query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addListener: vi.fn<() => void>(),
      removeListener: vi.fn<() => void>(),
    })
  );
};
/** The field to look for a Soul in. */
const seeks = () =>
  document.querySelector<HTMLInputElement>('input[type="search"]');
/** Whom the chat is with, over it. */
const top = () => document.querySelector("header")?.textContent;
const asksName = "What shall we call your new Soul?";
const asksWhat = "Mila it is. What should Mila do for you?";
const asksWay =
  "How do you do that today? Tell it as you would to a new colleague.";

/** The heads of whoever speaks as a Soul is made. */
/** Who says something in the talk, for who hears the page. */
const names = () =>
  [
    ...document.querySelectorAll<HTMLElement>("[data-said] > span:first-child"),
  ].map(({ textContent }) => textContent);

describe("teammates", () => {
  beforeEach(() => {
    vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
    vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  });
  afterEach(() => {
    vi.useRealTimers();
    act(() => {
      root?.unmount();
    });
    root = undefined;
    // What a test wrote and gave nobody would have the browser ask in the next.
    if (tab !== undefined) {
      forget(tab, teammateId);
      forget(tab, finn.teammateId);
    }
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it("says what was copied is on the clipboard only while that is sure", async () => {
    const { go } = await open(fakeCore(), at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    const copyAgain = async () => {
      await press("Copy again");
      await until(() => {
        expect(pageText()).toContain(said("jess"));
      });
    };
    const isPast = () => {
      expect(pageText()).not.toContain(said("jess"));
      expect(pageText()).toContain("You copied this earlier.");
    };
    await press("Copy");
    await until(() => {
      expect(pageText()).toContain(said("jess"));
    });

    // The person left the tab, and may have copied anything there.
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
      await Promise.resolve();
    });
    isPast();

    // Words of the page copied by hand.
    await copyAgain();
    await act(async () => {
      document.dispatchEvent(new Event("copy"));
      await Promise.resolve();
    });
    isPast();

    // Another reply.
    await copyAgain();
    await go(at2);
    await until(() => {
      expect(field()?.value).toBe("Hello Liv");
    });
    expect(pageText()).not.toContain("Copied for");
    await press("Copy");
    await until(() => {
      expect(pageText()).toContain(said("liv"));
    });
    await go(at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    isPast();
  });

  it("asks before a second person copies a reply, and never gives one's own words for what was sent", async () => {
    const core = fakeCore();
    const { go, readAgain } = await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    await write("Dear Jess");
    await press("Copy");
    await until(() => {
      expect(pageText()).toContain("Copied for jess@client.example.");
    });
    const copies = () => core.asked.filter((call) => call === "copyDraft");
    const { subject } = core.cardOf(idOf(1));
    const olgas = {
      copied: { by: olga, at, edited: true },
      edit: { subject, text: "Hi Jess", copied: true as const },
    };

    // Olga copied hers since: that is said, whatever this person copied.
    core.change(idOf(1), olgas);
    await readAgain();
    await until(() => {
      expect(pageText()).toContain("Olga Park copied an edited version");
    });
    expect(pageText()).not.toContain("You copied this earlier.");
    await press("Copy again");
    expect(pageText()).toContain("Olga Park copied this already.");
    await press("Cancel");
    expect(copies()).toHaveLength(1);
    await press("Copy again");
    await press("Copy anyway");
    await until(() => {
      expect(pageText()).toContain("Copied for jess@client.example.");
    });
    expect(copies()).toHaveLength(2);

    // Once more, as the page hasn't heard of it yet: core refuses, and it is asked the same.
    core.change(idOf(1), { ...olgas, copied: { ...olgas.copied, at: later } });
    await press("Copy again");
    await until(() => {
      expect(pageText()).toContain("Olga Park copied this already.");
    });
    await press("Copy anyway");
    await until(() => {
      expect(core.cardOf(idOf(1)).copied?.by).toStrictEqual(anna);
    });

    const mine = "This is what you wrote in it:Dear Jess";
    const adas = "This is what Ada wrote:Hello Jess";
    const whose = [mine, "Hi Jess", adas];
    const shownOf = (words: string[]) =>
      words.filter((each) => pageText().includes(each));

    // Olga has the last word, and finishes it.
    core.change(idOf(1), olgas);
    core.settle(idOf(1), olga);
    await readAgain();
    await until(() => {
      expect(shownOf(whose)).toStrictEqual([mine, "Hi Jess"]);
    });

    // When this viewer may no longer read what it rests on, her wording is withheld, not unsaved.
    core.change(idOf(1), {
      body: null,
      edit: undefined,
      reasons: ["withdrawn"],
    });
    await go(at2);
    await go(at1);
    await until(() => {
      expect(pageText()).toContain("This text isn’t shown to you");
    });
    const withheld = {
      who: pageText().includes("Olga Park copied an edited version"),
      unsaved: pageText().includes("The final wording isn’t saved."),
    };

    // Olga is erased since: neither her name nor her words stay, and what stands here isn’t what went out.
    core.change(idOf(1), {
      body: "Hello Jess",
      reasons: [],
      copied: null,
      edit: undefined,
      copiedEdited: true,
      settled: { by: null, at },
    });
    await go(at2);
    await go(at1);
    await until(() => {
      expect(pageText()).toContain(
        "An edited version was copied. Its wording isn’t kept."
      );
    });
    expect({ withheld, shown: shownOf(whose) }).toStrictEqual({
      withheld: { who: true, unsaved: false },
      shown: [mine, adas],
    });
  });

  it("treats a copied edit on reload or from a colleague as what stands there, not unsaved changes", async () => {
    const core = fakeCore();
    const { subject } = core.cardOf(idOf(1));
    core.change(idOf(1), {
      copied: { by: anna, at, edited: true },
      edit: { subject, text: "Dear Jess", copied: true },
    });
    core.change(idOf(2), {
      copied: { by: olga, at, edited: true },
      edit: { subject: "Liv’s question", text: "Hi Liv", copied: true },
    });
    const state = () => ({
      behind: pageText().includes("Your changes haven’t been copied."),
      order: [...document.querySelectorAll("button")]
        .map((button) => button.textContent.trim())
        .filter((name) => name === "Done" || name === "Copy"),
    });

    const { go, readAgain } = await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Dear Jess");
    });
    const reloaded = {
      said: pageText().includes("You copied an edited version"),
      ...state(),
    };

    // Editing it further makes it unsaved changes until copied or put back.
    await write("Dear Jess!");
    const edited = state();
    await write("Dear Jess");
    const restored = state();

    // Redrafting after a reload keeps the person's own copied words a press away.
    await press("Redraft");
    await press("Write it again");
    await until(() => {
      expect(pageText()).toContain("Ada is writing…");
    });
    const firstRevision = core.cardOf(idOf(1)).revision;
    core.change(idOf(1), {
      state: "review",
      revision: firstRevision + 1,
      body: "Good day Jess",
      copied: null,
      edit: undefined,
    });
    await readAgain();
    await until(() => {
      expect(field()?.value).toBe("Good day Jess");
    });
    const ownPutBack = buttonsNamed("Put my text back").length;
    await press("Put my text back");
    const putBackValue = field()?.value;

    // A colleague's copied edit is neither unsaved nor offered as this person's text after a redraft.
    await go(at2);
    await until(() => {
      expect(field()?.value).toBe("Hi Liv");
    });
    const colleague = {
      said: pageText().includes("Olga Park copied an edited version"),
      ...state(),
    };
    await press("Redraft");
    await press("Write it again");
    await until(() => {
      expect(pageText()).toContain("Ada is writing…");
    });
    const { revision } = core.cardOf(idOf(2));
    core.change(idOf(2), {
      state: "review",
      revision: revision + 1,
      body: "Good day Liv",
      copied: null,
      edit: undefined,
    });
    await readAgain();
    await until(() => {
      expect(field()?.value).toBe("Good day Liv");
    });

    const putBack = buttonsNamed("Put my text back").length;

    // Emptied, there is no text of theirs to go on with.
    await write("");
    await press("Redraft");
    await press("Write it again");
    await until(() => {
      expect(pageText()).toContain("Ada is writing…");
    });

    expect({
      reloaded,
      edited,
      restored,
      ownPutBack,
      putBackValue,
      colleague,
      putBack,
      sent: core.redrafts.map(({ body }) => body),
    }).toStrictEqual({
      reloaded: { said: true, behind: false, order: ["Done", "Copy"] },
      edited: { behind: true, order: ["Copy", "Done"] },
      restored: { behind: false, order: ["Done", "Copy"] },
      ownPutBack: 1,
      putBackValue: "Dear Jess",
      colleague: { said: true, behind: false, order: ["Done", "Copy"] },
      putBack: 0,
      // Their own text goes along, and not a colleague's as it stands.
      sent: ["Dear Jess", undefined, undefined],
    });
  });

  it("asks who sends a reply that two copied at one moment, and never says all is well", async () => {
    const core = fakeCore();
    const confirm = core.teammates.confirmCopy;
    core.teammates.confirmCopy = async (input) => {
      // Olga's is written down first.
      core.change(idOf(1), { copied: { by: olga, at, edited: false } });
      return (await confirm?.(input)) ?? core.cardOf(idOf(1));
    };
    await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    await press("Copy");
    await until(() => {
      expect(pageText()).toContain("Olga Park copied this just before you.");
    });
    expect(pageText()).not.toContain("Copied for");

    // Somebody may be sending it right now: whatever shows it reads that.
    expect(core.asked.slice(core.asked.lastIndexOf("confirmCopy"))).toContain(
      "threads"
    );

    core.teammates.confirmCopy = confirm;
    await press("I’ll send it");
    await until(() => {
      expect(pageText()).toContain("Copied for jess@client.example.");
    });
    expect(core.cardOf(idOf(1)).copied?.by).toStrictEqual(anna);
  });

  it("sends what stands here once, and gives the words back with an undo", async () => {
    const core = fakeCore();
    const block = "Oak desk × 2 = €900.00";
    core.change(idOf(1), { block, actions: sendable, outside: true });
    const answer = Promise.withResolvers<null>();
    core.held.set("approveSend", answer.promise);
    await open(core, at1);
    await until(() => {
      expect(canSend()).toBeTruthy();
      expect(field()?.value).toBe("Hello Jess");
      expect(pageText()).toContain(
        "To jess@client.example · Outside the company"
      );
      // What its mailbox puts under it is read before it is sent.
      expect(pageText()).toContain(`${block}Anna Berg\nAcme`);
    });
    // There is more than one to send it from.
    expect(namesOf('[role="combobox"]')).toContain("From");
    await write("Dear Jess");
    await writeIn(subjectField(), "Your desks");
    await act(async () => {
      const [send] = buttonsNamed("Send");
      send?.click();
      send?.click();
      await Promise.resolve();
    });
    // The second press did nothing at all: the first is on its way still.
    expect({
      busy: document.querySelectorAll('button[aria-busy="true"]').length,
      since: core.asked.slice(core.asked.indexOf("approveSend")),
    }).toStrictEqual({ busy: 1, since: ["approveSend"] });
    await act(async () => {
      answer.resolve(null);
      await answer.promise;
    });
    await until(() => {
      expect(pageText()).toContain("Sending to jess@client.example");
    });
    const { from, connectionId } = boxes[0] ?? {};
    const sent = {
      teammateId,
      generation: 1,
      draftId: idOf(1),
      revision: 3,
      seenCopy: null,
      connectionId,
      from,
      to: "jess@client.example",
      subject: "Your desks",
      text: `Dear Jess\n\n${block}`,
      signature: "Anna Berg\nAcme",
    };
    expect(core.sends).toStrictEqual([sent]);
    expect({
      field: field(),
      left: ["Send", "Copy", "Redraft", "Done"].flatMap(buttonsNamed),
      heard: document.activeElement?.textContent,
      asks: asksToLeave(),
    }).toStrictEqual({
      field: null,
      left: [],
      heard:
        "Sending to jess@client.example It goes out in 5 seconds. You can undo it.",
      asks: false,
    });

    await press("Undo");
    await until(() => {
      expect(field()?.value).toBe("Dear Jess");
    });
    // The prices stand under the words still, and are not in them twice.
    expect({
      subject: subjectField()?.value,
      blocks: pageText().split(block).length - 1,
    }).toStrictEqual({ subject: "Your desks", blocks: 1 });
    await press("Send");
    await until(() => {
      expect(core.sends).toStrictEqual([sent, { ...sent, revision: 5 }]);
    });

    // Their text alone goes along to be written on from, without what stands under it.
    await press("Undo");
    await until(() => {
      expect(field()?.value).toBe("Dear Jess");
    });
    await press("Redraft");
    await press("Write it again");
    await until(() => {
      expect(core.redrafts.map(({ body }) => body)).toStrictEqual([
        "Dear Jess",
      ]);
    });
  });

  it("sends only from the mailbox it said, and asks for another once that one is gone", async () => {
    const core = fakeCore();
    core.change(idOf(1), { actions: sendable });
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(canSend()).toBeTruthy();
    });
    expect(pageText()).not.toContain("Outside the company");
    core.connect(boxes.slice(1));
    await readAgain();
    await until(() => {
      expect(pageText()).toContain("Choose a mailbox first.");
    });
    expect(namesOf('[role="combobox"]')).toContain("From");
    await press("Send");
    expect(core.sends).toStrictEqual([]);

    // The only one there is, and the one it said: there is nothing to choose.
    core.connect(boxes.slice(0, 1));
    await readAgain();
    await until(() => {
      expect(canSend()).toBeTruthy();
    });
    expect(pageText()).toContain("Fromanna@acme.test");
    expect(namesOf('[role="combobox"]')).not.toContain("From");
  });

  it("says of one whose approver left whom to ask, and that it was sent only once somebody says so", async () => {
    const core = fakeCore();
    core.move(
      idOf(1),
      { state: "unknown", edited: true },
      { approvedBy: null, actions: ["resolveSend"] }
    );
    await open(core, at1);
    await until(() => {
      expect(pageText()).toContain(
        "Ask the person it went to whether it arrived."
      );
    });
    expect(pageText()).not.toContain("An edited version was sent.");
    await press("It was sent");
    await until(() => {
      expect(pageText()).toContain("An edited version was sent.");
    });
    // On from the button, which is gone.
    expect(document.activeElement?.textContent).toBe("Sent");
  });

  it("goes on to the words of a reply that turns out not to have been sent", async () => {
    const core = fakeCore();
    core.move(idOf(1), { state: "unknown" }, { actions: ["resolveSend"] });
    core.teammates.resolveSend = async ({ draftId }) =>
      await Promise.resolve(
        core.move(
          draftId,
          { state: "refused", code: "teammate.send_refused" },
          { actions: sendable }
        )
      );
    await open(core, at1);
    await until(() => {
      expect(buttonsNamed("It wasn’t")).toHaveLength(1);
    });
    await press("It wasn’t");
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    expect(document.activeElement?.contains(field())).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("asks whether one went out that nobody can know of, and offers nothing else for it", async () => {
    const core = fakeCore();
    core.move(
      idOf(1),
      { state: "unknown" },
      {
        actions: ["resolveSend"],
        edit: { subject: "Your desks", text: "Dear Jess" },
      }
    );
    await open(core, at1);
    await until(() => {
      expect(pageText()).toContain("Look for it in your sent mail.");
    });
    const offered = ["Send", "Copy", "Undo", "Dismiss"].flatMap(buttonsNamed);
    // Core knows better than to send it twice, whatever the person saw.
    await press("It wasn’t");
    await until(() => {
      expect(pageText()).toContain("Grasp can’t rule out that it was sent");
    });
    await press("It was sent");
    await until(() => {
      expect(namesOf("output")).toContain("Sent");
    });
    expect(pageText()).toContain("Your desks");
    expect([...offered, ...buttonsNamed("Undo"), ...core.sends]).toStrictEqual(
      []
    );
  });

  it("sends nothing that changed since it was read, and keeps what the person wrote", async () => {
    const core = fakeCore();
    core.change(idOf(1), { actions: sendable });
    await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
      expect(canSend()).toBeTruthy();
    });
    await write("Dear Jess, [date]");
    expect(canSend()).toBeFalsy();
    await write("Dear Jess");

    // Its Soul changes, and the page still says who it was, however often this is read.
    const { draft, get } = core.teammates;
    let refused = 0;
    let told = false;
    core.teammates.draft = async (input) => {
      const card = await draft?.(input);
      if (card === undefined || input.generation !== 2) {
        refused += 1;
        told = false;
        throw teammateErrors.create("teammate.conflict");
      }
      return { ...card, generation: 2 };
    };
    core.teammates.get = async (input) => {
      const now = { ...profile, ...(await get?.(input)) };
      const generation = refused > 0 && !told ? 2 : 1;
      told = true;
      return { ...now, generation };
    };
    for (const _ of [1, 2, 3]) {
      // oxlint-disable-next-line no-await-in-loop -- each look follows the one before
      await act(async () => {
        await tellDesks();
      });
    }
    const followed = [refused, field()?.value];
    Object.assign(core.teammates, { draft, get });

    // Written again meanwhile, as this page hasn't heard.
    core.change(idOf(1), { body: "Good day Jess", revision: 5 });
    await press("Send");
    await until(() => {
      expect(field()?.value).toBe("Good day Jess");
    });
    expect(pageText()).toContain("This changed just now.");
    await press("Put my text back");
    expect(field()?.value).toBe("Dear Jess");

    // Copied by a colleague meanwhile: two answers may be on their way.
    core.change(idOf(1), { copied: { by: olga, at, edited: false } });
    await press("Send");
    await until(() => {
      expect(pageText()).toContain("Olga Park copied this already.");
    });
    expect(core.sends).toHaveLength(0);

    // Core has it, but the answer never came: that is read, not sent again.
    const { approveSend } = core.teammates;
    core.teammates.approveSend = async (input) => {
      await approveSend?.(input);
      throw internalErrors.create("internal.unexpected");
    };
    await press("Send anyway");
    await until(() => {
      expect(pageText()).toContain("Sending to jess@client.example");
    });
    // Core has the person's words: nothing would be lost, and they are here once.
    const twice = pageText().includes("This is what you wrote in it:");
    const asks = asksToLeave();
    await press("Undo");
    await until(() => {
      expect(field()?.value).toBe("Dear Jess");
    });
    const back = buttonsNamed("Put my text back");
    expect({
      followed,
      sends: core.sends.length,
      twice,
      asks,
      back,
    }).toStrictEqual({
      followed: [1, "Dear Jess"],
      sends: 1,
      twice: false,
      asks: false,
      back: [],
    });
  });

  it("shows that someone else sent it as this person copies it, and what they had written in it to the end", async () => {
    const core = fakeCore();
    core.change(idOf(1), { actions: sendable });
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    await write("Dear Jess");

    // Olga sends it as she has it, as this page hasn't heard.
    const theirs = {
      approvedBy: olga,
      edit: { subject: "Desks", text: "Hi from Olga" },
    };
    core.move(
      idOf(1),
      { state: "queued", sendAt: later },
      { ...theirs, actions: ["undoSend"] }
    );
    await press("Copy");
    const shows = async (words: string) => {
      await until(() => {
        expect(pageText()).toContain(words);
      });
      return {
        field: field(),
        mine: pageText().includes("This is what you wrote in it:Dear Jess"),
        theirs: pageText().includes("Hi from Olga"),
      };
    };
    const both = { field: null, mine: true, theirs: true };
    await expect(shows("Approved by Olga Park")).resolves.toStrictEqual(both);
    core.move(idOf(1), { state: "sending" }, theirs);
    await readAgain();
    await expect(shows("Sending…")).resolves.toStrictEqual(both);
    core.move(
      idOf(1),
      { state: "sent" },
      {
        ...theirs,
        signature: "Olga of Acme",
        state: "done",
        settled: { by: olga, at },
      }
    );
    await readAgain();
    await expect(shows("Olga Park, ")).resolves.toStrictEqual(both);
    // All of the mail as it went out.
    expect(pageText()).toContain("Hi from Olga\n\nOlga of Acme");
  });

  it("hides the mailbox signature once sending is no longer offered on an open card", async () => {
    const core = fakeCore();
    core.change(idOf(1), { actions: sendable, outside: true });
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(canSend()).toBeTruthy();
      expect(pageText()).toContain("Anna Berg\nAcme");
    });
    core.change(idOf(1), {
      revision: 4,
      actions: ["copyDraft", "dismissDraft"],
    });
    await readAgain();
    await until(() => {
      expect(canSend()).toBeFalsy();
    });
    expect(pageText()).not.toContain("Anna Berg\nAcme");
  });

  it("has Send anyway wait, and says why, once the reply can't go out as it stands", async () => {
    const core = fakeCore();
    core.change(idOf(1), {
      actions: sendable,
      copied: { by: olga, at, edited: false },
    });
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(canSend()).toBeTruthy();
    });
    await press("Send");
    const before = anywayWaits();
    core.connect(boxes.slice(1));
    await readAgain();
    await until(() => {
      expect(pageText()).toContain("Choose a mailbox first.");
    });
    const without = anywayWaits();
    core.connect(boxes);
    await readAgain();
    await until(() => {
      expect(anywayWaits()).toBeFalsy();
    });
    await write("");
    expect(pageText()).toContain("Write your message first.");
    expect({ before, without, empty: anywayWaits() }).toStrictEqual({
      before: false,
      without: true,
      empty: true,
    });
    await write("Dear Jess");
    await press("Send anyway");
    await until(() => {
      expect(core.sends).toHaveLength(1);
    });
  });

  it("names who approved a reply, and says why one wasn't sent, to be sent again", async () => {
    const core = fakeCore();
    core.move(
      idOf(1),
      { state: "sending" },
      { approvedBy: olga, edit: { subject: "Desks", text: "Hi from Olga" } }
    );
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(pageText()).toContain("Approved by Olga Park");
    });
    expect(pageText()).toContain("Hi from Olga");
    expect(
      ["Undo", "Send", "Copy", "Dismiss"].flatMap(buttonsNamed)
    ).toStrictEqual([]);

    core.move(
      idOf(1),
      { state: "refused", code: "teammate.changed" },
      { actions: sendable }
    );
    await readAgain();
    await until(() => {
      expect(pageText()).toContain(
        "This wasn’t sent. Something changed since this was written."
      );
    });
    expect(field()?.value).toBe("Hi from Olga");
    // Whoever approved it may no longer send it: that is said of nobody else.
    core.move(
      idOf(1),
      { state: "refused", code: "teammate.forbidden" },
      { actions: sendable }
    );
    await readAgain();
    await until(() => {
      expect(namesOf('[role="alert"]')).toContain("This wasn’t sent.");
    });
    buttonsNamed("Send")[0]?.focus();
    await press("Send");
    await until(() => {
      expect(core.sends).toHaveLength(1);
    });

    // Out by now: that is what focus is on, in place of the line before it.
    core.move(
      idOf(1),
      { state: "sent" },
      { state: "done", settled: { by: anna, at } }
    );
    await readAgain();
    await until(() => {
      expect(document.activeElement?.textContent).toBe("Sent");
    });
  });

  it.each([
    { state: "sending", says: "Sending…" },
    // Whether it went is for them to find out.
    { state: "unknown", says: "1 ready for you" },
  ] as const)(
    "says $says under a Soul on the first page while its reply is $state",
    async ({ state, says }) => {
      const feed = waitingOn(1, "Jess");
      await open(fakeCore(), "", {
        ...feed,
        items: feed.items.map((item) =>
          item.kind === "teammateDraft"
            ? { ...item, draft: { ...item.draft, delivery: { state } } }
            : item
        ),
      });
      await until(() => {
        expect(pageText()).toContain(`Ada${says}`);
      });
    }
  );

  it("says how much a reply still needs where it is open, by its own questions", async () => {
    const core = fakeCore();
    core.change(idOf(1), { missing: "the price; the date" });
    await open(core, at1);
    await until(() => {
      expect(pageText()).toContain("Needs 2 things");
    });
  });

  it("has Copy come first, with the way to a mailbox, for who has none to send from", async () => {
    const core = fakeCore();
    core.change(idOf(1), { actions: sendable });
    core.connect([]);
    await open(core, at1);
    await until(() => {
      expect(pageText()).toContain("Connect your mailbox to send this.");
    });
    expect(buttonsNamed("Send")).toHaveLength(0);
    expect(subjectField()).toBeNull();
    const way = [...document.querySelectorAll("a")].find(
      ({ textContent }) => textContent === "Connect your mailbox"
    );
    expect(way?.getAttribute("href")).toBe("/connectors");
    await press("Copy");
    await until(() => {
      expect(pageText()).toContain(said("jess"));
    });
  });

  it("has Copy come first, and says why, where the company keeps Grasp from sending", async () => {
    const core = fakeCore();
    core.change(idOf(1), { actions: sendable });
    core.connect("off");
    await open(core, at1);
    await until(() => {
      expect(pageText()).toContain(
        "Your company hasn't turned on sending mail from Grasp."
      );
    });
    expect(pageText()).not.toContain("Connect your mailbox");
    expect(buttonsNamed("Send")).toHaveLength(0);
    await press("Copy");
    await until(() => {
      expect(pageText()).toContain(said("jess"));
    });
  });

  it("says what a reply that isn't written yet waits for, and lets it be dismissed", async () => {
    const core = fakeCore();
    core.change(idOf(1), {
      state: "writing",
      body: null,
      actions: ["dismissDraft"],
      failureCode: "model.provider_unavailable",
    });
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(pageText()).toContain("The AI model isn’t answering right now.");
    });
    core.change(idOf(1), { failureCode: "teammate.paused" });
    await readAgain();
    await until(() => {
      expect(pageText()).toContain("This Soul is paused.");
    });
    expect(pageText()).not.toContain("Ada is writing…");
    await press("Dismiss");
    await until(() => {
      expect(namesOf("output")).toContain("Dismissed");
    });
  });

  it("says why a reply failed for good, using the words for its code", async () => {
    const core = fakeCore();
    core.change(idOf(1), {
      state: "review",
      body: null,
      failure: "writing",
      failureCode: "model.provider_out_of_credit",
      actions: ["dismissDraft", "redraft"],
    });
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(pageText()).toContain("Ada couldn’t write this one.");
    });
    expect(pageText()).toContain(
      "Your company's AI account has reached its limit."
    );
    core.change(idOf(1), { failureCode: null });
    await readAgain();
    await until(() => {
      expect(pageText()).not.toContain(
        "Your company's AI account has reached its limit."
      );
    });
    expect(pageText()).toContain("Ada couldn’t write this one.");
  });

  it("says that how a Soul works changed since a reply was written, and has it written again at one press, one's own words kept", async () => {
    const core = fakeCore();
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(field()).not.toBeNull();
    });
    await write("Dear Jess");
    core.change(idOf(1), {
      reasons: ["playbook", "outside"],
      actions: ["dismissDraft", "redraft"],
    });
    await readAgain();
    await until(() => {
      expect(pageText()).toContain(
        "How Ada works changed since this was written. Redraft it first."
      );
    });
    await press("Redraft");
    await until(() => {
      expect(pageText()).toContain("Ada is writing…");
    });
    expect(core.redrafts.map(({ body }) => body)).toStrictEqual(["Dear Jess"]);
    core.change(idOf(1), {
      state: "review",
      revision: core.cardOf(idOf(1)).revision + 1,
      body: "Good day Jess",
      reasons: ["outside"],
      actions: ["dismissDraft", "redraft", "copyDraft"],
    });
    await readAgain();
    await until(() => {
      expect(field()?.value).toBe("Good day Jess");
    });
    await press("Put my text back");
    expect(field()?.value).toBe("Dear Jess");
  });

  it("asks before a reply somebody copied is written again, also once how the Soul works changed", async () => {
    const core = fakeCore();
    core.change(idOf(1), {
      copied: { by: olga, at, edited: false },
      reasons: ["playbook", "outside"],
      actions: ["finishDraft", "dismissDraft", "redraft"],
    });
    await open(core, at1);
    await until(() => {
      expect(pageText()).toContain(
        "How Ada works changed since this was written. Redraft it first."
      );
    });
    await press("Redraft");
    await until(() => {
      expect(pageText()).toContain("Write it again");
    });
    expect(core.redrafts).toHaveLength(0);
    await press("Write it again");
    await until(() => {
      expect(core.redrafts).toHaveLength(1);
    });
  });

  it("names what in a reply the company never gave the Soul, by why it needs a look", async () => {
    const core = fakeCore();
    core.change(idOf(1), {
      notes: [
        { why: "nowhere", shown: "€1,150" },
        { why: "done", shown: "I refunded you today" },
        { why: "outsider", shown: "40%" },
        { why: "nowhere", shown: "5 working" },
        { why: "older", shown: "€900" },
        { why: "customer", shown: "Example Office Ltd" },
        { why: "price", shown: "9 euros" },
        { why: "counted", shown: "13 January", from: "14 December" },
      ],
    });
    await open(core, at1);
    await until(() => {
      expect(pageText()).toContain(
        "Ada couldn’t find this anywhere: €1,150 and 5 working. Is it right?"
      );
    });
    const text = pageText();
    const others = [
      "Only someone outside your company says this: 40%. Is it right?",
      "It says “I refunded you today”. Ada only writes, so did that really happen?",
      "No price list says this: 9 euros. Is it the price for this customer?",
      "Only an earlier mail says this: €900. Does it still hold?",
      "13 January is counted from 14 December, a day only their mail gives. Is that day right?",
      "A price in this quote is meant for Example Office Ltd. Is this mail really from them?",
    ];
    expect(others.filter((note) => !text.includes(note))).toStrictEqual([]);
  });

  it("names three of what the company never gave the Soul, and how many more there are", async () => {
    const core = fakeCore();
    core.change(idOf(1), {
      notes: ["14 January", "10%", "€1,150", "€85", "5 working"].map(
        (shown) => ({ why: "nowhere" as const, shown })
      ),
    });
    await open(core, at1);
    await until(() => {
      expect(pageText()).toContain(
        "Ada couldn’t find this anywhere: 14 January, 10%, €1,150, and 2 more. Is it right?"
      );
    });
  });

  it("stops warning about what the person took out of the reply, and warns again when it is back", async () => {
    const core = fakeCore();
    const body =
      "Dear Example Office, you have 14 days, and 114 days for the €\u00A085 desk. I refunded you today.";
    core.change(idOf(1), {
      body,
      notes: [
        { why: "nowhere", shown: "14 days" },
        { why: "nowhere", shown: "€ 85" },
        { why: "customer", shown: "Example Office" },
        { why: "done", shown: "I refunded you today" },
      ],
    });
    await open(core, at1);
    const both = "anywhere: 14 days and € 85. Is it right?";
    const price = "anywhere: € 85. Is it right?";
    const meant = "is meant for Example Office.";
    const done = "It says “I refunded you today”.";
    const warned = () =>
      [both, price, meant, done].filter((line) => pageText().includes(line));
    await until(() => {
      expect(warned()).toStrictEqual([both, meant, done]);
    });
    await write(body.replace("have 14", "have 30"));
    expect(warned()).toStrictEqual([price, meant, done]);
    await write("14 working days, 85 €. I refunded you today.");
    expect(warned()).toStrictEqual([both, meant, done]);
    await write("You have 30 days, and 114 days for the €85.50 desk.");
    expect(warned()).toStrictEqual([meant]);
    await write(body);
    expect(warned()).toStrictEqual([both, meant, done]);
  });

  it("asks on top what a Soul couldn’t know, and has it written again with the answers given", async () => {
    const core = fakeCore();
    const redrafts: Input<"redraft">[] = [];
    core.teammates.redraft = async (input) => {
      redrafts.push(input);
      return await Promise.withResolvers<never>().promise;
    };
    core.change(idOf(1), {
      missing: "whether they get a discount; whether we pay the taxi",
      task: "I want my money back.\nTom\n\nOn Tuesday, Accounts wrote:\n> Hi Tom,\n> Our invoice of 1,240 euros was due on 5 January. Could you pay it this week?\n> Accounts",
    });
    await open(core, at1);
    await until(() => {
      expect(pageText()).toContain("Whether they get a discount");
    });
    const asked = pageText();
    expect(asked).toContain("Whether we pay the taxi");
    expect(asked).not.toContain("still needs");
    // The mail they answered is there on a press, not in the way.
    expect(asked).toContain("I want my money back.");
    expect(asked).not.toContain("Our invoice of 1,240 euros");

    await writeIn(inputOf("Whether we pay the taxi"), "Yes, with the receipt");
    await press("Write it with this");
    await until(() => {
      expect(redrafts).toMatchObject([
        { instruction: "whether we pay the taxi?: Yes, with the receipt" },
      ]);
    });
  });

  it("keeps what was asked to be changed in sight above the reply, while it is written again and beside the new one", async () => {
    const core = fakeCore();
    core.change(idOf(1), {
      remarks: [
        { by: olga, text: "No jargon." },
        { by: null, text: "Name the day." },
      ],
    });
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    await press("Redraft");
    await writeIn(
      document.querySelector<HTMLInputElement>(
        '[aria-label="What should change?"]'
      ),
      "Shorter"
    );
    await press("Tell Ada");
    await until(() => {
      expect(pageText()).toContain("Ada is writing…");
    });
    const writing = conversation();
    const { revision } = core.cardOf(idOf(1));
    core.change(idOf(1), {
      state: "review",
      revision: revision + 1,
      body: "Hi Jess",
    });
    await readAgain();
    await until(() => {
      expect(field()?.value).toBe("Hi Jess");
    });

    expect(writing).toStrictEqual([
      expect.stringMatching(/^You asked: .*Jess asks$/u),
      "Asked by Olga Park: Asked by Olga ParkNo jargon.",
      "Asked by someone who left: Asked by someone who leftName the day.",
      "You asked: Shorter",
      "the reply",
    ]);
    expect(conversation()).toStrictEqual(writing);
  });

  it("has answering what a Soul couldn’t know come before Send, until the reply itself was put right", async () => {
    const core = fakeCore();
    core.change(idOf(1), {
      actions: sendable,
      missing: "whether we pay the taxi",
    });
    await open(core, at1);
    await until(() => {
      expect(standsOut()).toStrictEqual(["Write it with this"]);
    });
    // While they say what else should change, that is what they came for.
    await press("Redraft");
    expect(standsOut()).toStrictEqual(["Write it again"]);
    await press("Cancel");
    await writeIn(field(), "Yes, we pay the taxi.");
    await until(() => {
      expect(standsOut()).toStrictEqual(["Send"]);
    });
  });

  it.each([
    { missing: null, first: "Redraft" },
    // That has it written again too, with the answer.
    { missing: "whether we pay the taxi", first: "Write it with this" },
  ])(
    "has $first alone stand out where how the Soul works changed since",
    async ({ missing, first }) => {
      const core = fakeCore();
      core.change(idOf(1), {
        missing,
        reasons: ["playbook"],
        actions: ["dismissDraft", "redraft"],
      });
      await open(core, at1);
      await until(() => {
        expect(standsOut()).toStrictEqual([first]);
      });
    }
  );

  it("has a price list come before what else a Soul couldn’t know, where a quote has no total without one", async () => {
    const core = fakeCore();
    core.change(idOf(1), {
      failure: "prices",
      reasons: ["missing"],
      missing: "whether we pay the taxi",
      unmatched: ["2 desks"],
    });
    await open(core, at1);
    await until(() => {
      expect(standsOut()).toStrictEqual(["Add a price list"]);
    });
  });

  it("asks before leaving while an answer to what a Soul couldn’t know is only typed, and no more once its reply is settled", async () => {
    const core = fakeCore();
    core.change(idOf(1), { missing: "whether we pay the taxi" });
    await open(core, at1);
    await until(() => {
      expect(inputOf("Whether we pay the taxi")).not.toBeNull();
    });
    await writeIn(inputOf("Whether we pay the taxi"), "Yes, with the receipt");
    expect(asksToLeave()).toBeTruthy();

    await press("Dismiss");
    await until(() => {
      expect(asksToLeave()).toBeFalsy();
    });
  });

  it("keeps an answer to what a Soul couldn’t know for where it asks again, as it writes again another way", async () => {
    const core = fakeCore();
    core.change(idOf(1), { missing: "whether we pay the taxi" });
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(inputOf("Whether we pay the taxi")).not.toBeNull();
    });
    await writeIn(inputOf("Whether we pay the taxi"), "Yes, with the receipt");
    await press("Redraft");
    await press("Write it again");
    await until(() => {
      expect(pageText()).toContain("Ada is writing…");
    });
    // Nothing on the page is unsaved.
    expect(asksToLeave()).toBeFalsy();

    const { revision } = core.cardOf(idOf(1));
    core.change(idOf(1), { state: "review", revision: revision + 1 });
    await readAgain();
    await until(() => {
      expect(inputOf("Whether we pay the taxi")?.value).toBe(
        "Yes, with the receipt"
      );
    });
  });

  it("lets no one finish a quote on a copy of what it said before", async () => {
    const core = fakeCore();
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    await press("Copy");
    await until(() => {
      expect(buttonsNamed("Done")).toHaveLength(1);
    });

    // Written again, with the same words and no prices this time.
    const { revision } = core.cardOf(idOf(1));
    core.change(idOf(1), {
      revision: revision + 2,
      copied: null,
      failure: "prices",
      reasons: ["missing"],
      task: "Jess asks for 2 desks",
      unmatched: ["2 desks"],
    });
    await readAgain();
    await until(() => {
      expect(buttonsNamed("Copy text only")).toHaveLength(1);
    });
    expect(buttonsNamed("Done")).toHaveLength(0);
    expect(pageText()).not.toContain("You copied this earlier.");
  });

  it("says that nothing was found in the company beside what a reviewer said, once one did", async () => {
    const core = fakeCore();
    core.change(idOf(1), { reasons: ["missing"] });
    const { readAgain } = await open(core, at1);
    const alone = "Ada found nothing about this in your company.";
    await until(() => {
      expect(pageText()).toContain(alone);
    });
    const { revision } = core.cardOf(idOf(1));
    core.change(idOf(1), {
      revision: revision + 2,
      remarks: [{ by: anna, text: "10% off, yes" }],
    });
    await readAgain();
    await until(() => {
      expect(pageText()).toContain(
        "Apart from what Ada was told, nothing about this was found in your company. Are the facts right?"
      );
    });
    expect(pageText()).not.toContain(alone);
  });

  it("says which of the person's own mails a reply was written with", async () => {
    const core = fakeCore();
    const day = "2026-10-05T09:00:00.000Z";
    core.change(idOf(1), {
      to: "jess@example.com",
      mailsRead: ["2026-10-08T09:00:00.000Z"],
    });
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(pageText()).toContain(
        "Ada read your mail with jess@example.com of Oct 8, 2026 for this."
      );
    });
    const { revision } = core.cardOf(idOf(1));
    core.change(idOf(1), {
      revision: revision + 1,
      mailsRead: ["2026-10-08T09:00:00.000Z", day, day],
    });
    await readAgain();
    await until(() => {
      expect(pageText()).toContain(
        "Ada read your mails with jess@example.com of Oct 8, 2026 and Oct 5, 2026 for this."
      );
    });
  });

  it("names the reply that opens by itself in the address, so a bookmark finds it again", async () => {
    const core = fakeCore();
    const { address } = await open(core, workOf(teammateId));
    await until(() => {
      expect(address()).toBe(`/teammates${at2}`);
    });
  });

  it("brings the person's words back with an undo only in the version they wrote them in", async () => {
    const core = fakeCore();
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    await write("Dear Jess");

    // Finished by someone else as it was: the words belong to it still.
    core.settle(idOf(1), olga);
    await readAgain();
    await until(() => {
      expect(buttonsNamed("Undo")).toHaveLength(1);
    });
    await press("Undo");
    await until(() => {
      expect(field()?.value).toBe("Dear Jess");
    });

    // Written again and finished by someone else: theirs comes back, and the person's is a press away.
    const { revision } = core.cardOf(idOf(1));
    core.change(idOf(1), { body: "Good day Jess", revision: revision + 2 });
    core.settle(idOf(1), olga);
    await readAgain();
    await until(() => {
      expect(buttonsNamed("Undo")).toHaveLength(1);
    });
    expect(pageText()).toContain("Good day Jess");
    expect(pageText()).not.toContain("Dear Jess");
    await press("Undo");
    await until(() => {
      expect(field()?.value).toBe("Good day Jess");
    });
    await press("Put my text back");
    expect(field()?.value).toBe("Dear Jess");
  });

  it.each([
    [
      "the person it ran for, a way to it",
      { requester: anna, workflow: { id: "wf-1", name: "Checks orders" } },
      "A workflow asked on your behalf · Checks orders",
      ["/workflows/wf-1"],
    ],
    [
      "someone who can't open it, whose it is",
      { requester: olga, workflow: null },
      "A workflow asked on behalf of Olga Park",
      [],
    ],
  ])("says a workflow asked, and to %s", async (_, by, asked, ways) => {
    const core = fakeCore();
    core.change(idOf(1), by);
    await open(core, at1);
    await until(() => {
      expect(pageText()).toContain(asked);
    });
    expect(
      [...document.querySelectorAll('a[href^="/workflows/"]')].map((link) =>
        link.getAttribute("href")
      )
    ).toStrictEqual(ways);
  });

  it("has the same request written again with another price list in place of the unclear one", async () => {
    const core = fakeCore();
    const source = { index: 1, excerpt: "", cited: false };
    core.change(idOf(1), {
      failure: "prices",
      reasons: ["missing"],
      requester: olga,
      task: "Jess asks for 2 desks",
      unmatched: ["2 desks"],
      unreadableFiles: ["drawing.pdf", "prices.csv"],
      sources: [
        { ...source, name: "drawing.pdf", kind: "reference" },
        { ...source, name: "prices.csv", kind: "reference" },
      ],
    });
    await open(core, at1);
    await until(() => {
      expect(buttonsNamed("Use another price list")).toHaveLength(1);
    });
    const picker = document.querySelector<HTMLInputElement>(
      'input[type="file"][aria-label="Price list"]'
    );
    Object.defineProperty(picker, "files", {
      value: [new File(["Desk,EUR,450"], "new.csv")],
    });
    await act(async () => {
      picker?.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    });
    await until(() => {
      expect(pageText()).toContain("Ada is writing…");
    });
    expect(core.redrafts).toStrictEqual([
      {
        body: undefined,
        draftId: idOf(1),
        removeFiles: [1],
        files: [
          { name: "new.csv", bytes: new TextEncoder().encode("Desk,EUR,450") },
        ],
      },
    ]);
    expect(core.asked).not.toContain("assign");
    expect(core.asked).not.toContain("dismissDraft");
  });

  it("keeps who was chosen as backup while core can't save it", async () => {
    const core = fakeCore();
    core.teammates.people = async () =>
      await Promise.resolve(listOf([{ ...olga, email: null, teamNames: [] }]));
    core.failing.add("update");
    await open(core, at1);
    await openDetails();
    await until(() => {
      expect(
        document.querySelector(`option[value="${olga.userId}"]`)
      ).not.toBeNull();
    });
    await act(async () => {
      const select = labelled("Backup");
      if (select instanceof HTMLSelectElement) {
        select.value = olga.userId;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
      await Promise.resolve();
    });
    await press("Let Olga Park check");
    await until(() => {
      expect(core.asked).toContain("update");
      expect(buttonsNamed("Let Olga Park check")[0]?.disabled).toBeFalsy();
    });
    expect(labelled("Backup")).toMatchObject({ value: olga.userId });

    core.failing.delete("update");
    await press("Let Olga Park check");
    await until(() => {
      expect(buttonsNamed("Let Olga Park check")).toHaveLength(0);
    });
  });

  it("keeps the figure a Soul was made with as it is renamed, until another shape is chosen", async () => {
    const core = fakeCore();
    core.teammates.get = async () =>
      await Promise.resolve({ ...profile, variant: 7 });
    await open(core, at1);
    await openDetails();
    await until(() => {
      expect(inputOf("Name")?.value).toBe("Ada");
    });
    await writeIn(inputOf("Name"), "Mira");
    await press("Save");
    await until(() => {
      expect(core.updates).toHaveLength(1);
    });
    await act(async () => {
      document
        .querySelector<HTMLElement>('input[type="radio"][aria-label="Cloud"]')
        ?.click();
      await Promise.resolve();
    });
    await press("Save");
    await until(() => {
      expect(core.updates).toHaveLength(2);
    });
    expect(core.updates).toMatchObject([
      { profile: { name: "Mira", shape: "oval", variant: 7 } },
      { profile: { shape: "cloud", variant: null } },
    ]);
  });

  it("asks before leaving only while a name or look is changed", async () => {
    await open(fakeCore(), at1);
    await openDetails();
    await until(() => {
      expect(inputOf("Name")?.value).toBe("Ada");
    });
    await writeIn(inputOf("Name"), "Ada ");
    expect([asksToLeave(), inputOf("Name")?.value]).toStrictEqual([
      true,
      "Ada ",
    ]);
    await writeIn(inputOf("Name"), "Ada");
    expect(asksToLeave()).toBeFalsy();
  });

  it("puts what the company says about an open question under that question, whole or not at all", async () => {
    const core = fakeCore();
    const pays = "whether he may pay in parts";
    const taxi = "whether we pay the taxi";
    const source = { kind: "memory", cited: true } as const;
    core.change(idOf(1), {
      missing: `${taxi}; ${pays}`,
      sources: [
        { ...source, index: 1, name: "Rattle", excerpt: "Brush it clean." },
        {
          ...source,
          index: 2,
          name: "Paying",
          excerpt: "Any customer may pay\nin two parts.",
          open: [pays],
        },
        // A long piece of a document can open with something else.
        {
          ...source,
          kind: "passage",
          index: 3,
          name: "Terms",
          excerpt: `Returns are free. ${"More of it. ".repeat(30)}`,
          open: [taxi, pays],
        },
      ],
    });
    const says =
      "Ada found this about it: “Any customer may pay in two parts.”";
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(inputOf("Whether we pay the taxi")).not.toBeNull();
    });

    expect({
      pays: fieldOf("Whether he may pay in parts"),
      taxi: fieldOf("Whether we pay the taxi"),
    }).toStrictEqual({
      pays: `Whether he may pay in parts${says}`,
      taxi: "Whether we pay the taxi",
    });

    // Where nothing can be written anew, it stands with what is still needed.
    core.change(idOf(1), { actions: ["dismissDraft"] });
    await readAgain();
    await until(() => {
      expect(pageText()).toContain(
        `Ada doesn’t know this yet: ${taxi}; ${pays}`
      );
    });
    expect(pageText()).toContain(says);
    expect(pageText()).not.toContain("Returns are free.");
  });

  it("says what a price list looks like once one is asked for, or was no good", async () => {
    const core = fakeCore();
    core.teammates.get = async () =>
      await Promise.resolve({ ...profile, starter: "quotes" });
    core.change(idOf(1), {
      failure: "prices",
      reasons: ["missing", "conflict"],
      unmatched: [core.cardOf(idOf(1)).task],
    });
    await open(core, at1);
    await until(() => {
      expect(buttonsNamed("Change the request")).toHaveLength(1);
    });
    await press("Change the request");
    await until(() => {
      expect(buttonsNamed("Add a price list")).toHaveLength(1);
    });
    expect(saysColumns()).toBeFalsy();
    await addFile("prices.xlsx");
    expect(saysColumns()).toBeTruthy();
    await addFile("prices.csv");
    expect(saysColumns()).toBeFalsy();
    await act(async () => {
      document
        .querySelector<HTMLElement>('[aria-label="Remove prices.csv"]')
        ?.click();
      await Promise.resolve();
    });
    await press("Add a price list");
    expect(saysColumns()).toBeTruthy();
  });

  it("keeps a routine being made in a Soul's chat as the rest of what is behind its name comes in", async () => {
    const core = fakeCore();
    const { promise, resolve } = Promise.withResolvers<Profile>();
    core.teammates.get = async () => await promise;
    await open(core, "/chat");
    await press("Finn");
    await until(() => {
      expect(buttonsNamed("New routine")).toHaveLength(1);
    });
    await press("New routine");
    const task = "What should Finn do?";
    await writeIn(areaOf(task), "Sum up my mail.");
    resolve(profile);
    await until(() => {
      expect(pageText()).toContain("Who checks");
    });
    expect(areaOf(task)?.value).toBe("Sum up my mail.");
  });

  it("lets a colleague have a teammate do something at set times: make it, change it, switch it off and delete it", async () => {
    const core = fakeCore();
    core.teammates.get = async () =>
      await Promise.resolve({
        ...profile,
        ...finn,
        rights: ["assign"],
        management: null,
      });
    await open(core, "/chat");
    await press("Finn");
    await until(() => {
      expect(buttonsNamed("New routine")).toHaveLength(1);
    });

    // Nothing to make of a name alone.
    await press("New routine");
    await writeIn(inputOf("Name"), "Morning inbox");
    await press("Create");
    expect(core.routines).toStrictEqual([]);

    // Refused, it says so for as long as it is open.
    await writeIn(areaOf("What should Finn do?"), "Sum up my mail.");
    core.failing.add("routines");
    await press("Create");
    await until(() => {
      expect(pageText()).toContain("Something went wrong.");
    });
    await press("Cancel");
    expect(pageText()).not.toContain("Something went wrong.");

    core.failing.delete("routines");
    await press("New routine");
    await writeIn(inputOf("Name"), "Morning inbox");
    await writeIn(areaOf("What should Finn do?"), "Sum up my mail.");
    await press("Create");
    await until(() => {
      expect(pageText()).toContain("Morning inbox Weekdays at 08:00");
    });
    const made = structuredClone(core.routines);

    // Another window switches it on again as this one switches it off: it
    // shows what core has.
    const its = core.teammates.routines;
    const { switch: turn } = its;
    its.switch = async () => {
      await Promise.resolve();
    };
    await flip();
    await until(() => {
      expect(
        document.querySelector('[role="switch"][aria-checked="true"]')
      ).not.toBeNull();
    });
    its.switch = turn;

    // Made at home, then on a journey: it says whose time it is, and keeps it.
    Object.assign(core.routines[0] ?? {}, { timeZone: "Pacific/Kiritimati" });
    await flip();
    await until(() => {
      expect(core.routines).toMatchObject([{ on: false }]);
    });

    await press("Morning inbox Weekdays at 08:00 · Line Islands Time");
    expect(pageText()).toContain("Sum up my mail.");
    expect(pageText()).not.toContain("Next time");
    await press("Edit");
    await writeIn(inputOf("Time"), "17:30");
    await press("Save");
    await until(() => {
      expect(pageText()).toContain("Morning inbox Weekdays at 17:30");
    });
    const changed = structuredClone(core.routines);

    await press("Morning inbox Weekdays at 17:30 · Line Islands Time");
    // It asks first, and Cancel leaves it as it was.
    await press("Delete");
    await press("Cancel");
    const afterCancel = core.routines.length;
    await press("Delete");
    await confirmDelete();
    await until(() => {
      expect(pageText()).not.toContain("Morning inbox");
    });
    expect({ made, changed, afterCancel, left: core.routines }).toMatchObject({
      afterCancel: 1,
      made: [
        {
          teammateId: finn.teammateId,
          name: "Morning inbox",
          task: "Sum up my mail.",
          days: "weekdays",
          time: "08:00",
          on: true,
        },
      ],
      changed: [
        {
          id: made[0]?.id,
          time: "17:30",
          timeZone: "Pacific/Kiritimati",
          on: false,
        },
      ],
      left: [],
    });
  });

  it("tries a routine from its form: keeps it first, says when it hasn't started, and opens the chat it asked in", async () => {
    const core = fakeCore();
    core.teammates.get = async () =>
      await Promise.resolve({
        ...profile,
        ...finn,
        rights: ["assign"],
        management: null,
      });
    const answers = [null, chatIdSchema.parse("chat-tried")];
    const tried: unknown[] = [];
    core.teammates.routines.run = async ({ id }) => {
      tried.push(
        structuredClone(core.routines.find((routine) => routine.id === id))
      );
      return await Promise.resolve(answers.shift() ?? null);
    };
    const { address } = await open(core, "/chat");
    await press("Finn");
    await until(() => {
      expect(buttonsNamed("New routine")).toHaveLength(1);
    });
    await press("New routine");
    await writeIn(inputOf("Name"), "Morning inbox");
    await press("Create and try it");
    expect({ kept: core.routines, tried }).toStrictEqual({
      kept: [],
      tried: [],
    });

    await writeIn(areaOf("What should Finn do?"), "Sum up my mail.");
    await press("Create and try it");
    await until(() => {
      expect(pageText()).toContain("It hasn’t started yet.");
    });

    // It is made by then, so the button no longer says that it makes one.
    await until(() => {
      expect(buttonsNamed("Try it now")).toHaveLength(1);
    });
    await writeIn(areaOf("What should Finn do?"), "Sum up my day.");
    await press("Try it now");
    await until(() => {
      expect(address()).toBe("/chats/chat-tried");
    });
    expect({ kept: core.routines, tried }).toMatchObject({
      kept: [{ task: "Sum up my day." }],
      tried: [{ task: "Sum up my mail." }, { task: "Sum up my day." }],
    });
    expect(core.routines).toHaveLength(1);
  });

  it("shows a new routine that was made though trying it failed", async () => {
    const core = fakeCore();
    core.teammates.get = async () =>
      await Promise.resolve({
        ...profile,
        ...finn,
        rights: ["assign"],
        management: null,
      });
    core.teammates.routines.run = async () =>
      await Promise.reject(new Error("probe"));
    await open(core, "/chat");
    await press("Finn");
    await until(() => {
      expect(buttonsNamed("New routine")).toHaveLength(1);
    });
    await press("New routine");
    await writeIn(inputOf("Name"), "Morning inbox");
    await writeIn(areaOf("What should Finn do?"), "Sum up my mail.");
    await press("Create and try it");

    // Pressed again, it tries the routine that is there and makes no other.
    await until(() => {
      expect(buttonsNamed("Try it now")).toHaveLength(1);
    });
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
    await press("Try it now");
    await press("Cancel");
    await until(() => {
      expect(pageText()).toContain("Morning inbox");
    });
    expect(core.routines).toHaveLength(1);
  });

  it("says what a Soul works on: all of it to who checks it, and to a colleague what they asked of it", async () => {
    const core = fakeCore();
    const seenBy = (rights: Profile["rights"]) => async () =>
      await Promise.resolve({ ...profile, ...finn, rights, management: null });
    core.teammates.get = seenBy(["assign", "threads"]);
    const { go } = await open(core, "/chat");
    await press("Finn");
    await until(() => {
      expect(pageText()).toContain("Liv’s question");
    });

    // A colleague's own come after much they asked of others.
    const requests = [
      ...Array.from({ length: 30 }, (_, n) => requestOf(ada, n)),
      requestOf(finn, 1),
      { ...requestOf(finn, 2), state: "done" as const },
    ];
    core.teammates.requests = async ({ limit = 50 }) =>
      await Promise.resolve(listOf(requests.slice(0, limit)));
    core.teammates.get = seenBy(["assign"]);
    await go("");
    await go("/chat");
    await press("Finn");
    await until(() => {
      expect(pageText()).toContain("Finn’s piece 1");
    });
    expect(pageText()).not.toMatch(/Ada’s piece|Finn’s piece 2|Liv’s/u);
  });

  it("has beside a chat with a Soul all its page has under Details, and nothing where it works on nothing", async () => {
    const core = fakeCore();
    core.teammates.threads = async () => await Promise.resolve(listOf([]));
    await open(core, "/chat");
    await press("Finn");
    await until(() => {
      expect(pageText()).toContain("Who checks");
    });
    for (const part of ["Routines", "How it works", "Name and look"]) {
      expect(pageText()).toContain(part);
    }
    expect(pageText()).not.toContain("Working on");
  });

  it("tries a routine from where its whole brief is read, and leaves it as it was", async () => {
    const core = fakeCore();
    const kept: Routine = {
      id: "routine-1",
      teammateId: finn.teammateId,
      name: "Morning inbox",
      task: "Sum up my mail.",
      days: "weekdays",
      time: "08:00",
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      on: false,
      lastChatId: null,
    };
    core.routines.push(kept);
    const tried: string[] = [];
    core.teammates.routines.run = async ({ id }) => {
      tried.push(id);
      return await Promise.resolve(chatIdSchema.parse("chat-tried"));
    };
    const { address, kept: sentAlong } = await open(core, "/chat");
    await press("Finn");
    await until(() => {
      expect(pageText()).toContain("Morning inbox");
    });
    await press("Morning inbox Weekdays at 08:00");
    await until(() => {
      expect(pageText()).toContain("Sum up my mail.");
    });
    await press("Try it now");
    await until(() => {
      expect(address()).toBe("/chats/chat-tried");
    });
    expect({ routines: core.routines, tried }).toStrictEqual({
      routines: [kept],
      tried: ["routine-1"],
    });
    // The chat is Finn's from the start, not Grasp's until core says whose it is.
    expect(JSON.parse(sentAlong())).toMatchObject({
      chatWith: { chatId: "chat-tried", soul: { teammateId: finn.teammateId } },
    });
  });

  it("closes a routine view when opening its last answer in the same chat", async () => {
    const core = fakeCore();
    core.routines.push({
      id: "routine-1",
      teammateId: finn.teammateId,
      name: "Morning inbox",
      task: "Sum up my mail.",
      days: "weekdays",
      time: "08:00",
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      on: true,
      lastChatId: chatIdSchema.parse("chat-1"),
    });
    await open(core, "/chats/chat-1", undefined, { chatBarOnChat: true });
    await press("Finn");
    await until(() => {
      expect(pageText()).toContain("Morning inbox");
    });
    await press("Morning inbox Weekdays at 08:00");
    await until(() => {
      expect(pageText()).toContain("Open the last answer");
    });
    await act(async () => {
      const link = [...document.querySelectorAll("a")].find(
        (each) => each.textContent === "Open the last answer"
      );
      link?.click();
      await Promise.resolve();
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("hides New routine in a paused Soul's chat panel when it has no routines", async () => {
    const pausedCore = fakeCore();
    pausedCore.teammates.threads = async () =>
      await Promise.resolve(listOf([]));
    await open(pausedCore, "/chat", undefined, {
      soul: { ...finn, state: "paused" },
    });
    await press("Finn");
    await until(() => {
      expect(pageText()).toContain("Who checks");
    });
    // Olga's, whom this chat never reaches.
    expect(pageText()).toContain(
      "Nothing goes out before you have checked it."
    );
    expect(pageText()).not.toContain("New routine");
  });

  it("offers its backup no details of a Soul that has none for them", async () => {
    const core = fakeCore();
    core.teammates.get = async () =>
      await Promise.resolve({
        ...profile,
        ownerId: olga.userId,
        ownerName: olga.name,
        rights: ["assign", "draft", "threads", "mailboxes"],
        management: null,
      });
    await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    expect(buttonsNamed("Details")).toStrictEqual([]);
  });

  it("asks its owner whether to always do as they corrected it, does as they say, and takes a yes back", async () => {
    const core = fakeCore();
    const { threads: work } = core.teammates;
    const line = {
      draftId: idOf(1),
      rule: "Greet people by saying hi.",
      replaces: "Use a formal tone.",
    };
    let asks = true;
    const answers: Input<"learn">[] = [];
    const teammates = {
      ...core.teammates,
      threads: async (input: Input<"threads">) => ({
        ...((await work?.(input)) ?? { items: [], next: null }),
        ...(asks && input.state !== "closed" && { lesson: line }),
      }),
      learn: async (input: Input<"learn">) => {
        await Promise.resolve();
        answers.push(input);
        asks = false;
      },
    };
    await open({ teammates }, at1);
    await until(() => {
      expect(pageText()).toContain("Should Ada always do this?");
    });
    const asked = pageText();
    await press("Yes, always");
    await until(() => {
      expect(pageText()).toContain("Ada does this from now on.");
    });
    await press("Undo");
    await until(() => {
      expect(pageText()).toContain("Ada won’t ask this again.");
    });
    const answer = { teammateId, generation: 1, ...line };

    expect(asked).toContain(line.rule);
    expect(asked).toContain(`In place of: ${line.replaces}`);
    expect(answers).toStrictEqual([
      { ...answer, keep: true },
      { ...answer, keep: false },
    ]);
  });

  it.each<[replaces: string, rule: string, marked: string[][]]>([
    [
      "Ask me first when they ask for extra time or dispute it.",
      "Ask me first when they dispute it.",
      [["del", "Removed: ask for extra time or "]],
    ],
    // Hardly alike: marks all over would say less than none.
    [
      "Ask me first when they ask for extra time or dispute it.",
      "Everyone who asks gets 14 days more.",
      [],
    ],
    [
      "Всегда отвечай клиентам вежливо и кратко.",
      "Никогда не предлагай скидку без моего согласия.",
      [],
    ],
    [
      "Απάντησε πάντα ευγενικά στους πελάτες.",
      "Μην δίνεις ποτέ έκπτωση χωρίς άδεια.",
      [],
    ],
    ["أجب العملاء دائما بلطف", "لا تقدم خصما بدون موافقتي", []],
    // Alike, but in a script that is compared by the letter.
    ["Дай клиенту три дня на ответ.", "Дай клиенту пять дней на ответ.", []],
    ["回复要简短。", "回复要简短而友好。", []],
    ["کتاب‌ها را بفرست.", "کتاب را بفرست.", []],
    [
      "Не звони клиентам, пиши.",
      "Не звони клиентам.",
      [["del", "Removed: , пиши"]],
    ],
    ["Reply short.", "Reply short and kind.", [["ins", "Added:  and kind"]]],
    [
      "Ask me first: when they pay late.",
      "Ask me first",
      [["del", "Removed: : when they pay late."]],
    ],
    [
      "ask Me before a refund.",
      "Ask me before a refund.",
      [
        ["ins", "Added: Ask"],
        ["ins", "Added: me"],
        ["del", "Removed: ask"],
        ["del", "Removed: Me"],
      ],
    ],
    [
      "Write <b>Hi</b> and *thanks* at the <0>end</0>.",
      "Write <b>Hi</b> and **thanks** at the <0>end</0>.",
      [
        ["ins", "Added: *"],
        ["ins", "Added: *"],
      ],
    ],
    ["Close with <b>thanks</b>.", "Never call before nine o’clock.", []],
    [
      "Two  spaces after a full stop.",
      "Two spaces after a full stop.",
      [
        ["ins", "Added:  "],
        ["del", "Removed:   "],
      ],
    ],
  ])(
    "marks what changes in a line of its playbook, and quotes both exactly as they are saved: %s → %s",
    async (replaces, rule, marked) => {
      const core = fakeCore();
      const { threads: work } = core.teammates;
      const teammates = {
        ...core.teammates,
        threads: async (input: Input<"threads">) => ({
          ...((await work?.(input)) ?? { items: [], next: null }),
          ...(input.state !== "closed" && {
            lesson: { draftId: idOf(1), rule, replaces },
          }),
        }),
      };
      await open({ teammates }, at1);
      await until(() => {
        expect(quoted()).toStrictEqual([rule, `In place of: ${replaces}`]);
      });
      expect(markedWords()).toStrictEqual(marked);
    }
  );

  it.each([{ taught: true }, { taught: false }])(
    "reads its work again by itself while a Soul learns from a reply that went out, and no longer: a question comes of it, $taught",
    async ({ taught }) => {
      vi.useFakeTimers();
      const core = fakeCore();
      core.change(idOf(2), { state: "done" });
      const { threads: work, confirmCopy } = core.teammates;
      let learns: "after" | "before" | "now" = "before";
      core.teammates.threads = async (input) => {
        const told = {
          before: {},
          now: { learning: true as const },
          after: taught && {
            lesson: {
              draftId: idOf(1),
              rule: "Greet people by saying hi.",
              replaces: null,
            },
          },
        }[learns];
        return {
          ...((await work?.(input)) ?? listOf([])),
          ...(input.state !== "closed" && told),
        };
      };
      core.teammates.confirmCopy = async (input) => {
        learns = "now";
        return (await confirmCopy?.(input)) ?? core.change(idOf(1), {});
      };
      const looksIn = async (ms: number) => {
        core.asked.length = 0;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
        });
        return core.asked.filter((call) => call === "get").length;
      };
      await open(core, at1);
      await looksIn(0);
      const idle = await looksIn(4 * writingMs);
      await press("Copy");
      await looksIn(0);
      const learning = await looksIn(2 * writingMs);
      const early = pageText().includes("Should Ada always do this?");
      learns = "after";
      await looksIn(writingMs);
      const asks = pageText().includes("Should Ada always do this?");
      const over = await looksIn(4 * writingMs);

      expect({ idle, learning, early, asks, over }).toStrictEqual({
        idle: 0,
        learning: 2,
        early: false,
        asks: taught,
        over: 0,
      });
    }
  );

  it("reads for a page only what that page shows", async () => {
    const core = fakeCore();
    const { go } = await open(core, "?view=company");
    await until(() => {
      expect(pageText()).toContain("Finn");
    });
    // The directory, and the person's own: no ready-made one is offered twice.
    expect(core.asked.toSorted()).toStrictEqual([
      "capabilities",
      "list",
      "list",
      "people",
    ]);

    core.asked.length = 0;
    await go(at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    expect(core.asked).not.toContain("requests");
  });

  it("reads how a teammate works, and whom to choose from, only while its details are open", async () => {
    const core = fakeCore();
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    const behind = () =>
      core.asked.filter((call) => call === "playbook" || call === "people");
    await readAgain();
    expect(behind()).toStrictEqual([]);

    await openDetails();
    await until(() => {
      expect(pageText()).toContain("Be kind.");
    });
    expect(behind().toSorted()).toStrictEqual(["people", "playbook"]);

    // Closed again, what was read is kept, and nothing more is asked.
    await openDetails();
    await readAgain();
    expect(behind()).toHaveLength(2);
  });

  it("says that how a teammate works changed under a half-written edit, before the edit takes its place", async () => {
    const core = fakeCore();
    const books = [{ version: 1, body: "Be kind.", createdAt: at }];
    core.teammates.playbook = async () =>
      await Promise.resolve(listOf(books.toReversed()));
    core.teammates.savePlaybook = async ({ version, body }) => {
      await Promise.resolve();
      if (version !== books.length) {
        throw teammateErrors.create("teammate.conflict");
      }
      books.push({ version: version + 1, body, createdAt: at });
      if (body === "Be quick.") {
        throw new Error("The answer was lost");
      }
      return { version: version + 1 };
    };
    const changed = "This changed since you began.";
    await open(core, at1);
    await openDetails();
    await until(() => {
      expect(pageText()).toContain("Be kind.");
    });
    await press("Edit");
    await writeIn(howItWorks(), "Be brief.");
    expect(pageText()).not.toContain(changed);

    // Its owner saved another on their phone, which this page hasn't heard of.
    books.push({ version: 2, body: "Be formal.", createdAt: at });
    await press("Save");
    await until(() => {
      expect(pageText()).toContain(changed);
    });
    expect({ own: howItWorks()?.value, kept: books.length }).toStrictEqual({
      own: "Be brief.",
      kept: 2,
    });

    await press("Save");
    await until(() => {
      expect(books.map(({ body }) => body)).toStrictEqual([
        "Be kind.",
        "Be formal.",
        "Be brief.",
      ]);
    });

    // Their own save, its answer lost, is nobody else's change.
    await press("Edit");
    await writeIn(howItWorks(), "Be quick.");
    await press("Save");
    await until(() => {
      expect(books).toHaveLength(4);
    });
    await press("Save");
    await until(() => {
      expect(buttonsNamed("Save")[0]?.getAttribute("aria-disabled")).toBe(
        "true"
      );
    });
    await writeIn(howItWorks(), "Be quick and kind.");
    expect(pageText()).not.toContain(changed);
  });

  it("saves of a teammate's name and look only what the person changed", async () => {
    const core = fakeCore();
    let now = profile;
    const saved: unknown[] = [];
    core.teammates.get = async () => await Promise.resolve(now);
    core.teammates.update = async (input) => {
      saved.push("profile" in input ? input.profile : input);
      return await Promise.resolve(now);
    };
    const { readAgain } = await open(core, at1);
    await openDetails();
    await writeIn(inputOf("What it does"), "Answers suppliers");

    // Renamed by an admin meanwhile.
    now = { ...profile, name: "Adele", generation: 2 };
    await readAgain();
    await press("Save");
    await until(() => {
      expect(saved).toMatchObject([
        { name: "Adele", role: "Answers suppliers" },
      ]);
    });
  });

  it("forgets an edit of a teammate's look once core has it, though the answer to saving it was lost", async () => {
    const core = fakeCore();
    let now = profile;
    core.teammates.get = async () => await Promise.resolve(now);
    core.teammates.update = async () => {
      now = { ...profile, role: "Answers suppliers", generation: 2 };
      await Promise.resolve();
      throw new Error("The answer was lost");
    };
    const { readAgain } = await open(core, at1);
    await openDetails();
    await writeIn(inputOf("What it does"), "Answers suppliers ");
    await press("Save");
    await readAgain();
    await until(() => {
      expect(buttonsNamed("Save")).toHaveLength(0);
    });

    now = { ...now, role: "Answers everyone", generation: 3 };
    await readAgain();
    await until(() => {
      expect(inputOf("What it does")?.value).toBe("Answers everyone");
    });
  });

  it("offers to read how a teammate works again where it couldn't be", async () => {
    const core = fakeCore();
    core.failing.add("playbook");
    await open(core, at1);
    await openDetails();
    await until(() => {
      expect(pageText()).toContain("This couldn’t be read just now.");
    });
    core.failing.delete("playbook");
    await press("Try again");
    await until(() => {
      expect(pageText()).toContain("Be kind.");
    });
  });

  it("opens the Soul a link names whatever else the link carries", async () => {
    await open(
      fakeCore(),
      `?item=${teammateId}&view=company&draft=gone&utm_source=mail`
    );
    await until(() => {
      expect(document.querySelector("h1")?.textContent).toBe("Ada");
    });
  });

  it("shows the overview where a link names a Soul or a page that can't be", async () => {
    await open(fakeCore(), "?item=gone&view=work&draft=gone&team=Sales");
    await until(() => {
      expect(document.querySelector("h1")?.textContent).toBe("Souls");
    });
  });

  it("has Stephen on the first page, and says which Soul has something ready", async () => {
    await open(fakeCore(), "", waitingOn(2, "Liv"));
    await until(() => {
      expect(pageText()).toContain("Ada1 ready for you");
    });
    expect(
      document
        .querySelector('a[aria-label="Stephen, your Chief of Staff"]')
        ?.getAttribute("href")
    ).toBe("/?with=stephen");
    expect(document.querySelector('a[href="/inbox"]')).toBeNull();
  });

  it("omits exact ready counts and offers the Inbox when more drafts wait than the feed read", async () => {
    await open(fakeCore(), "", {
      ...waitingOn(2, "Liv"),
      teammateDrafts: { toCheck: 25, whole: false },
    });
    await until(() => {
      expect(pageText()).toContain("AdaReady for you");
    });
    expect(pageText()).not.toContain("1 ready for you");
    const inbox = document.querySelector<HTMLAnchorElement>('a[href="/inbox"]');
    expect(inbox?.textContent).toBe("Review in Inbox");
  });

  it("keeps the search field open through clearing after blur and refocus on My Souls", async () => {
    const core = fakeCore();
    const own = [
      ada,
      ...["Bea", "Cleo", "Dora", "Elsa", "Faye"].map((name, n) => ({
        ...another(n, name),
        ownerId: anna.userId,
        ownerName: anna.name,
      })),
    ];
    core.teammates.list = async () => await Promise.resolve(listOf(own));
    await open(core, "");
    const searchButton = 'button[aria-label="Search your Souls"]';
    await until(() => {
      expect(document.querySelector(searchButton)).not.toBeNull();
    });
    await act(async () => {
      document.querySelector<HTMLButtonElement>(searchButton)?.click();
      await Promise.resolve();
    });
    await writeIn(seeks(), "Ada");
    act(() => {
      seeks()?.blur();
    });
    expect(seeks()?.value).toBe("Ada");
    act(() => {
      seeks()?.focus();
    });
    await writeIn(seeks(), "");
    expect({
      open: seeks() !== null,
      focused: document.activeElement === seeks(),
    }).toStrictEqual({ open: true, focused: true });
    await writeIn(seeks(), "Bea");
    await until(() => {
      expect(pageText()).toContain("Bea");
      expect(pageText()).not.toContain("Cleo");
    });
    await writeIn(seeks(), "");
    act(() => {
      seeks()?.blur();
    });
    expect({
      field: seeks(),
      button: document.querySelector(searchButton) !== null,
    }).toStrictEqual({ field: null, button: true });
  });

  it("leaves everything as it is for who goes to ask Stephen something", async () => {
    await open(fakeCore(), "");
    await until(() => {
      expect(pageText()).toContain("AdaCustomer questions");
      expect(box()).not.toBeNull();
    });
    const before = pageText();
    act(() => {
      box()?.focus();
    });
    expect(pageText()).toBe(before);
  });

  it("lists the Souls of one team's people alone, and keeps that in the address", async () => {
    const core = fakeCore();
    core.teammates.list = async () =>
      await Promise.resolve(listOf([ada, finn, another(1, "Otis")]));
    core.teammates.people = async ({ cursor }) =>
      await Promise.resolve(
        cursor === undefined
          ? {
              items: [{ ...anna, teamNames: ["Sales"], email: null }],
              next: "more",
            }
          : listOf([{ ...olga, teamNames: ["Marketing"], email: null }])
      );
    const { address } = await open(core, "?view=company");
    const list = '[role="tabpanel"] [role="tabpanel"] h3';
    await until(() => {
      expect(
        namesOf('[role="tablist"][aria-label="Teams"] [role="tab"]')
      ).toStrictEqual(["All", "Marketing", "Sales"]);
      expect(namesOf(list)).toStrictEqual(["Finn", "Otis", "Ada"]);
    });
    await act(async () => {
      [...document.querySelectorAll<HTMLElement>('[role="tab"]')]
        .find(({ textContent }) => textContent === "Marketing")
        ?.click();
      await Promise.resolve();
    });
    await until(() => {
      expect(namesOf(list)).toStrictEqual(["Finn", "Otis"]);
      expect(address()).toBe("/teammates?view=company&team=Marketing");
    });
    // Searching while a team is chosen looks only among that team's Souls.
    const search = document.querySelector<HTMLInputElement>(
      'input[type="search"]'
    );
    await writeIn(search, "Ada");
    await until(() => {
      expect(pageText()).toContain("No Soul fits. Try other words.");
    });
    await writeIn(search, "Otis");
    await until(() => {
      expect(namesOf(list)).toStrictEqual(["Otis"]);
    });
    // Switching back to All searches across every team.
    await act(async () => {
      [...document.querySelectorAll<HTMLElement>('[role="tab"]')]
        .find(({ textContent }) => textContent === "All")
        ?.click();
      await Promise.resolve();
    });
    await writeIn(search, "Ada");
    await until(() => {
      expect(namesOf(list)).toStrictEqual(["Ada"]);
    });
  });

  it("says what a Soul is to someone who has none, and leads to the ready-made ones", async () => {
    const none = fakeCore();
    none.teammates.list = async () => await Promise.resolve(listOf([]));
    const { address } = await open(none, "");
    await until(() => {
      expect(pageText()).toContain("A Soul is a teammate with one job");
    });
    await follow("Choose a ready-made Soul");
    expect(address()).toBe("/teammates?view=ready");
    await until(() => {
      expect(readyMade()).toHaveLength(16);
    });
    // Back is where they came from: from the company's page, that one.
    await follow("Back to Souls");
    expect(address()).toBe("/teammates");
    await toCompany();
    await follow("See all: Ready-made Souls");
    await follow("Back to Souls");
    expect(address()).toBe("/teammates?view=company");
  });

  it("finds every ready-made Soul that fits, also where the company has none yet", async () => {
    const core = fakeCore();
    core.teammates.list = async () => await Promise.resolve(listOf([]));
    await open(core, "?view=company");
    await until(() => {
      expect(readyMade()).toHaveLength(6);
    });
    expect(pageText()).toContain("Nobody here has a Soul yet.");
    const search = document.querySelector<HTMLInputElement>(
      'input[type="search"]'
    );
    await writeIn(search, "draft");
    expect(readyMade()).toHaveLength(12);
    expect(pageText()).not.toContain("See all");
  });

  it("offers no ready-made Soul while it isn't known which the person has", async () => {
    const core = fakeCore();
    let reads = false;
    // Their own come in two pages, the second at first not at all.
    core.teammates.list = async ({ view, cursor }) => {
      await Promise.resolve();
      if (view !== "mine") {
        return { items: [finn], next: "more" };
      }
      if (cursor === undefined) {
        return { items: [ada], next: "more" };
      }
      if (!reads) {
        throw internalErrors.create("internal.unexpected");
      }
      return listOf([{ ...another(1, "Bram"), role: "Quotes" }]);
    };
    await open(core, "?view=company");
    await until(() => {
      expect(pageText()).toContain("Finn");
      expect(pageText()).toContain("This couldn’t be read just now.");
    });
    expect(readyMade()).toStrictEqual([]);
    reads = true;
    await press("Try again");
    await until(() => {
      expect(readyMade()).toHaveLength(6);
    });
    expect(readyMade()).not.toContain("Bram, Quotes");
    // Only the first of the company's were looked through: that is said.
    const search = document.querySelector<HTMLInputElement>(
      'input[type="search"]'
    );
    await writeIn(search, "tenders");
    expect(readyMade()).toStrictEqual(["Maeve, Tenders"]);
    expect(pageText()).toContain(
      "Searched the first 1. Show more to look further."
    );
  });

  it("offers a few ready-made Souls among the company's, but none the person has", async () => {
    const core = fakeCore();
    core.teammates.list = async ({ view }) =>
      await Promise.resolve(
        listOf([
          ...(view === "mine" ? [] : [finn]),
          { ...ada, name: "Bram", role: "Quotes" },
        ])
      );
    const { readAgain } = await open(core, "?view=company");
    await until(() => {
      expect(readyMade()).toStrictEqual([
        "Noor, Customer questions",
        "Ines, Demos and appointments",
        "Femi, Complaints",
        "Marit, Payment reminders",
        "Tomek, Quote follow-up",
        "Priya, Applicant replies",
      ]);
    });
    // A search finds them too, also by what they do.
    const search = document.querySelector<HTMLInputElement>(
      'input[type="search"]'
    );
    await writeIn(search, "tenders");
    expect(readyMade()).toHaveLength(1);
    expect(pageText()).not.toContain("No Soul fits.");

    // Who may have none of their own is offered none.
    core.teammates.capabilities = async () =>
      await Promise.resolve({ canCreate: false });
    await writeIn(search, "");
    await readAgain();
    await until(() => {
      expect(readyMade()).toStrictEqual([]);
    });
    expect(pageText()).toContain("Finn");
  });

  it("shows Get to know them for someone without a Soul of their own and exposes its list role", async () => {
    const core = fakeCore();
    const theirs = ["Mila", "Otis", "Noor"].map((name, n) => another(n, name));
    core.teammates.list = async ({ view }) =>
      await Promise.resolve(listOf(view === "mine" ? [] : [finn, ...theirs]));
    await open(core, "?view=company");
    await until(() => {
      expect(pageText()).toContain("Get to know them");
    });
    expect(namesOf('section:first-child ul[role="list"] h3 a')).toStrictEqual([
      "Finn",
      "Mila",
      "Otis",
      "Noor",
    ]);
  });

  it("introduces a few of the company's Souls and lists every one, which only who may have their own can get", async () => {
    const core = fakeCore();
    const nobodys: Public = {
      ...another(4, "Juno"),
      ownerId: null,
      ownerName: null,
      state: "paused",
      shared: null,
    };
    const theirs = ["Mila", "Otis", "Noor"].map((name, n) => another(n, name));
    core.teammates.list = async () =>
      await Promise.resolve(listOf([ada, finn, ...theirs, nobodys]));
    let canCreate = false;
    core.teammates.capabilities = async () =>
      await Promise.resolve({ canCreate });
    const { readAgain } = await open(core, "?view=company");
    await until(() => {
      expect(namesOf("section:first-child h3 a")).toStrictEqual([
        "Finn",
        "Mila",
        "Otis",
        "Noor",
      ]);
    });
    expect(pageText()).toContain("JunoNo owner");
    const get = 'button[aria-label^="Get "]';
    expect(namesOf(get)).toStrictEqual([]);

    canCreate = true;
    await readAgain();
    await until(() => {
      // On the four cards, then in the list: never the person's own.
      const four = ["Get Finn", "Get Mila", "Get Otis", "Get Noor"];
      expect(namesOf(get)).toStrictEqual([...four, ...four]);
    });
  });

  it("opens the chat with a Soul of the company's from its card and its line, as on the person's own list", async () => {
    const core = fakeCore();
    const theirs = ["Mila", "Otis", "Noor"].map((name, n) => another(n, name));
    core.teammates.list = async () =>
      await Promise.resolve(listOf([ada, finn, ...theirs]));
    const { address, go } = await open(core, "?view=company", undefined, {
      chats: { listForSubject: async () => await Promise.resolve([]) },
    });
    const opensAt = async (n: number) => {
      await until(() => {
        expect(linksTo("Finn")).toHaveLength(2);
      });
      act(() => {
        linksTo("Finn")[n]?.click();
      });
      await until(() => {
        expect(address()).toMatch(/^\/chats\//u);
      });
    };
    await opensAt(0);
    await go("?view=company");
    await opensAt(1);

    expect(address()).toMatch(/^\/chats\//u);
  });

  it("says what a Soul does: in the role someone wrote, or in its job's words", async () => {
    const core = fakeCore();
    const mira = { ...ada, teammateId: another(4, "Mira").teammateId };
    core.teammates.list = async ({ view }) =>
      await Promise.resolve(
        listOf(
          view === "mine"
            ? [ada, { ...mira, name: "Mira", role: "Answer Writer" }]
            : []
        )
      );
    await open(core, "");
    await until(() => {
      expect(pageText()).toContain("AdaCustomer questions");
      expect(pageText()).toContain("MiraAnswer Writer");
    });
  });

  it("gets a person their own copy of a colleague's Soul, as its owner shares it by then", async () => {
    const core = fakeCore();
    const copy = another(3, "Finn").teammateId;
    let { shared } = finn;
    core.teammates.list = async () =>
      await Promise.resolve(listOf([ada, { ...finn, shared }]));
    const made: Parameters<TeammatesApi["blueprints"]["create"]>[0][] = [];
    core.teammates.blueprints.create = async (input) => {
      made.push(input);
      if (made.length === 1) {
        // Its owner changed it a moment before.
        shared = {
          id: editionId(2),
          description: "Finds the answer, and where it stands",
        };
        throw teammateErrors.create("teammate.not_found");
      }
      return await Promise.resolve({ ...profile, teammateId: copy });
    };
    core.teammates.get = async (which) =>
      await Promise.resolve({ ...profile, ...which });
    const { address } = await open(core, "?view=company");
    const get = 'button[aria-label="Get Finn"]:not(:disabled)';
    const pressGet = async () => {
      await until(() => {
        expect(document.querySelectorAll(get)).toHaveLength(1);
      });
      await act(async () => {
        document.querySelector<HTMLElement>(get)?.click();
        await Promise.resolve();
      });
    };
    await until(() => {
      expect(pageText()).toContain("Finds the answer in your own words");
    });
    await pressGet();
    await until(() => {
      expect(pageText()).toContain("Finds the answer, and where it stands");
    });
    expect(address()).toBe("/teammates?view=company");
    await pressGet();
    await until(() => {
      expect(address()).toMatch(/^\/chats\//u);
    });
    expect(made).toStrictEqual([
      { blueprint: editionId(1), key: made[0]?.key },
      { blueprint: editionId(2), key: made[0]?.key },
    ]);
  });

  it("leaves the person where they went while their copy was being made", async () => {
    const core = fakeCore();
    const copied = Promise.withResolvers<Profile>();
    const started = Promise.withResolvers<null>();
    core.teammates.list = async () =>
      await Promise.resolve(listOf([ada, finn]));
    core.teammates.blueprints.create = async () => {
      started.resolve(null);
      return await copied.promise;
    };
    const { address, go } = await open(core, "?view=company");
    const get = 'button[aria-label="Get Finn"]:not(:disabled)';
    await until(() => {
      expect(document.querySelectorAll(get)).toHaveLength(1);
    });
    await act(async () => {
      document.querySelector<HTMLElement>(get)?.click();
      await started.promise;
    });
    await go("");
    await act(async () => {
      copied.resolve({ ...profile, teammateId: another(3, "Finn").teammateId });
      await copied.promise;
    });
    expect(address()).toBe("/teammates");
  });

  it("shows what else a colleague shares under their Soul", async () => {
    const core = fakeCore();
    const own: Public = { ...another(2, "Otis"), shared: null };
    core.teammates.list = async ({ ownerId }) =>
      await Promise.resolve(
        listOf(
          [ada, finn, another(1, "Zoe"), own].filter(
            (each) => each.ownerId === ownerId
          )
        )
      );
    core.teammates.get = async () =>
      await Promise.resolve({
        ...profile,
        ...finn,
        rights: ["assign"],
        management: null,
      });
    await open(core, `?item=${finn.teammateId}`);
    await until(() => {
      expect(pageText()).toContain("More from Olga Park");
    });
    expect(namesOf("[data-soul-row] a")).toStrictEqual(["Zoe"]);
    expect(pageText()).toContain("ZoeFinds the answer in your own wordsGet");
  });

  it("says on a Soul's own page what it knows, does by itself and has ready", async () => {
    const core = fakeCore();
    core.routines.push({
      id: "0b5d2bd2-7b07-402d-8000-000000000031",
      teammateId,
      name: "Morning inbox",
      task: "Sum up what came in",
      days: "daily",
      time: "08:00",
      timeZone: "UTC",
      on: true,
      lastChatId: null,
    });
    const skill = { version: 1, description: "How we do it." };
    const { address } = await open(core, `?item=${teammateId}`, undefined, {
      skills: {
        forChat: async () =>
          await Promise.resolve([
            { ...skill, id: "1", scope: "grasp", name: "chat-research" },
            { ...skill, id: "2", scope: "company", name: "handle-refunds" },
            { ...skill, id: "3", scope: "person", name: "my-weekly-notes" },
          ]),
      },
    });
    await until(() => {
      expect(pageText()).toContain("Morning inbox");
      expect(pageText()).toContain("Handle refunds");
    });
    expect(pageText()).toContain("My weekly notes");
    expect(pageText()).not.toContain("Chat research");
    expect(namesOf("main h2, section h2")).toStrictEqual([
      "What Ada already knows",
      "What Ada can do",
      "Jobs that run on their own",
      "Working on",
      "More like Ada",
    ]);
    expect(pageText()).toContain("Be kind.");

    await act(async () => {
      [...document.querySelectorAll("a")]
        .find(({ textContent }) => textContent.startsWith("2 replies are"))
        ?.click();
      await Promise.resolve();
    });
    await until(() => {
      expect(address()).toContain("&draft=tmdraft_");
    });
  });

  it("says what a Soul does in its job's words, and where it has a job of its own only how that is written down", async () => {
    const core = fakeCore();
    const answers = "customer’s question";
    core.teammates.playbook = async () =>
      await Promise.resolve(
        listOf([
          {
            version: 1,
            body: "I answer what customers ask\n- Write short\n## Good to know\n1. Look it up first",
            createdAt: at,
          },
        ])
      );
    await open(core, `?item=${teammateId}`);
    await until(() => {
      expect(pageText()).toContain(
        "Customer questions. Nothing goes out before you have checked it."
      );
    });
    // Its own words are for the Soul: under how it works, and nowhere else.
    expect(pageText().split("I answer what customers ask")).toHaveLength(2);
    // Its headings and lists are drawn, never their marks.
    expect(pageText()).toContain("Good to know");
    expect(pageText()).not.toMatch(/##|- Write/u);
    expect(pageText()).not.toContain(answers);
    act(() => {
      root?.unmount();
    });
    core.teammates.get = async () =>
      await Promise.resolve({ ...profile, role: "Answer Writer" });
    await open(core, `?item=${teammateId}`);
    await until(() => {
      expect(pageText()).toContain(answers);
    });
    expect(pageText()).toContain("Answer customer questions");
  });

  it("asks its owner to fill in the lines still empty, and nobody once none is", async () => {
    const core = fakeCore();
    const empty = "Some lines are still empty.";
    const works = (body: string) => {
      core.teammates.playbook = async () =>
        await Promise.resolve(listOf([{ version: 1, body, createdAt: at }]));
    };
    const reopened = async () => {
      act(() => {
        root?.unmount();
      });
      await open(core, `?item=${teammateId}`);
      await until(() => {
        expect(pageText()).toContain("I answer");
      });
    };
    works("I answer\n## Good to know\n- How long a repair takes:");
    await reopened();
    expect(pageText()).not.toContain(empty);
    expect(pageText()).not.toContain("How long a repair takes");

    core.teammates.get = async () =>
      await Promise.resolve({
        ...profile,
        rights: [...profile.rights, "savePlaybook"],
      });
    await reopened();
    expect(pageText()).toContain(empty);
    expect(pageText()).toContain("How long a repair takes");
    await press("Fill in what you know.");
    await until(() => {
      expect(
        document.querySelector(
          `[aria-label="Change how ${profile.name} works"]`
        )
      ).not.toBeNull();
    });

    works(
      "I answer\n## First chat\nI write your answers.\n- Who waits for an order?\n- Write a kind reminder\n## Good to know\n- How long a repair takes: a week"
    );
    await reopened();
    const shown = pageText();
    expect(
      ["First chat", empty].filter((words) => shown.includes(words))
    ).toStrictEqual(["First chat"]);
  });

  it("keeps the field while something is looked for as the window gets narrow", async () => {
    let narrow = false;
    const windows = new Set<EventTarget>();
    vi.spyOn(window, "matchMedia").mockImplementation((query) => {
      const target = new EventTarget();
      windows.add(target);
      return Object.assign(target, {
        get matches() {
          return narrow && query.includes("width");
        },
        media: query,
        onchange: null,
        addListener: vi.fn<() => void>(),
        removeListener: vi.fn<() => void>(),
      });
    });
    // Without a Soul of their own to take there is little to look among.
    const core = fakeCore();
    core.teammates.capabilities = async () =>
      await Promise.resolve({ canCreate: false });
    await open(core, "?view=company");
    await until(() => {
      expect(seeks()).not.toBeNull();
    });
    await writeIn(seeks(), "Nobody");
    act(() => {
      narrow = true;
      for (const each of windows) {
        each.dispatchEvent(new Event("change"));
      }
    });
    expect(seeks()?.value).toBe("Nobody");
    await writeIn(seeks(), "");
    expect(seeks()).toBeNull();
  });

  it("says a playbook's rules, notes and skills each in their place", async () => {
    const core = fakeCore();
    core.teammates.playbook = async () =>
      await Promise.resolve(
        listOf([
          {
            version: 1,
            body: "Be kind.\n## Prices\n- Answer first - then say why.\n- Never guess.\n## Use when an order is late\nSay when it left us.\n## First chat\nI write your answers.\n- Who waits for an order?\n- Write a kind reminder\n## Good to know\n- Who buys from us: shops\n- Who drives for us:",
            createdAt: at,
          },
        ])
      );
    await open(core, `?item=${teammateId}`);
    await until(() => {
      expect(pageText()).toContain("Say when it left us.");
    });
    expect(namesOf("main h3, section h3")).toStrictEqual(
      expect.arrayContaining([
        "How to work",
        "Good to know",
        "When an order is late",
      ])
    );
    expect(pageText()).not.toContain("##");
    // Nobody filled it in, and who reads it here can't.
    expect(pageText()).not.toContain("Who drives for us");
    expect(namesOf("section h5")).toStrictEqual(["Prices"]);
    expect(namesOf("section li li")).toStrictEqual([
      "Answer first - then say why.",
      "Never guess.",
      "Who buys from us: shops",
    ]);
  });

  it("keeps what was written to share a Soul when core can't be reached", async () => {
    const core = fakeCore();
    let reads = 0;
    core.teammates.get = async () => {
      reads += 1;
      return await Promise.resolve(profile);
    };
    core.teammates.blueprints.mark = async () =>
      await Promise.reject(new CoreTimeoutError(1));
    await open(core, at1);
    await openDetails();
    await until(() => {
      expect(buttonsNamed("Share Ada")).toHaveLength(1);
    });
    await press("Share Ada");
    await until(() => {
      expect(inputOf("What colleagues see")?.value).toBe("Customer questions");
    });
    await writeIn(inputOf("What colleagues see"), "Answers customers");
    const before = reads;
    await press("Share");

    await until(() => {
      expect(document.querySelector('[role="alert"]')).not.toBeNull();
    });
    // Read again now, the page would fail too, and take the words along.
    expect(reads).toBe(before);
    expect(inputOf("What colleagues see")?.value).toBe("Answers customers");
  });

  it("shares a Soul in the words its owner read over, and takes it back", async () => {
    const core = fakeCore();
    core.teammates.playbook = async () =>
      await Promise.resolve(
        listOf([
          {
            version: 1,
            body: "Be kind.\n## Good to know\n- Who buys from us: shops",
            createdAt: at,
          },
        ])
      );
    let blueprintId: BlueprintId | null = null;
    const marked: Parameters<TeammatesApi["blueprints"]["mark"]>[0][] = [];
    core.teammates.get = async () =>
      await Promise.resolve({
        ...profile,
        management: {
          backupId: null,
          backupName: null,
          outsideMail: "review",
          blueprintId,
        },
      });
    core.teammates.blueprints.mark = async (input) => {
      marked.push(input);
      blueprintId = editionId(1);
      return await Promise.resolve({ id: blueprintId });
    };
    core.teammates.blueprints.unmark = async () => {
      blueprintId = null;
      await Promise.resolve();
    };
    await open(core, at1);
    await openDetails();
    await until(() => {
      expect(buttonsNamed("Share Ada")).toHaveLength(1);
    });
    await press("Share Ada");
    await until(() => {
      expect(inputOf("What colleagues see")?.value).toBe("Customer questions");
    });
    expect(marked).toStrictEqual([]);
    await writeIn(inputOf("What colleagues see"), "Answers customers");
    await press("Share");
    await until(() => {
      expect(pageText()).toContain("Colleagues can get their own Ada.");
    });
    expect(marked).toStrictEqual([
      {
        teammateId,
        generation: 1,
        description: "Answers customers",
        // Not what she noted of the company.
        playbook: "Be kind.\n## Good to know\n- Who buys from us:",
      },
    ]);
    await press("Stop sharing");
    await until(() => {
      expect(buttonsNamed("Share Ada")).toHaveLength(1);
    });
  });

  it("lets an admin take back what a colleague shares, and share nothing in their name", async () => {
    const core = fakeCore();
    let blueprintId: BlueprintId | null = editionId(1);
    core.teammates.get = async () =>
      await Promise.resolve({
        ...profile,
        ...finn,
        rights: ["assign", "update", "delete", "unmarkBlueprint"],
        management: {
          backupId: null,
          backupName: null,
          outsideMail: "review",
          blueprintId,
        },
      });
    core.teammates.blueprints.unmark = async ({ blueprint }) => {
      if (blueprint === blueprintId) {
        blueprintId = null;
      }
      await Promise.resolve();
    };
    await open(core, `?item=${finn.teammateId}`);
    await openDetails();
    await until(() => {
      expect(buttonsNamed("Stop sharing")).toHaveLength(1);
    });
    await press("Stop sharing");
    await until(() => {
      expect(buttonsNamed("Stop sharing")).toHaveLength(0);
    });
    expect(blueprintId).toBeNull();
    expect(buttonsNamed("Share Finn")).toHaveLength(0);
  });

  it("shows the rest of a page where one of its lists can't be read", async () => {
    const core = fakeCore();
    core.failing.add("requests");
    await open(core, "");
    await until(() => {
      expect(pageText()).toContain("My Souls");
    });
    expect(pageText()).toContain("This couldn’t be read just now.");
    // Here core doesn't say what waits either: that is told, not taken for nothing.
    expect(pageText()).toContain("What waits couldn’t be read just now.");

    core.failing.delete("requests");
    await press("Try again");
    await until(() => {
      expect(pageText()).not.toContain("This couldn’t be read just now.");
    });
  });

  it("says once that some of a Soul's work couldn't be read, on any page of it, beside the way to what came before", async () => {
    const core = fakeCore();
    core.settle(idOf(2), anna);
    const answers = core.teammates.threads;
    let out = true;
    // The open work has two pages, and so has the closed.
    core.teammates.threads = async (input) => {
      const page = await answers?.(input);
      const { cursor, state } = input;
      return {
        items: cursor === undefined ? (page?.items ?? []) : [],
        next: cursor === undefined ? (state ?? "open") : null,
        ...(out && cursor === "open" ? { unread: true as const } : {}),
      };
    };
    await open(core, at1);
    await until(() => {
      expect(deskShown()).toStrictEqual({ unread: 0, earlier: 1, work: true });
    });
    await press("Show earlier");
    // The open work ends there, some of it unread; the closed goes on.
    await until(() => {
      expect(deskShown()).toStrictEqual({ unread: 1, earlier: 1, work: true });
    });
    await press("Show earlier");
    await until(() => {
      expect(deskShown()).toStrictEqual({ unread: 1, earlier: 0, work: true });
    });
    out = false;
    await press("Try again");
    await until(() => {
      expect(deskShown()).toStrictEqual({ unread: 0, earlier: 0, work: true });
    });
  });

  it("makes a Soul from a name and three answers, once however often it is asked", async () => {
    // Its birth takes half a second otherwise: too close to all a slow machine is given.
    wantStillness();
    const core = fakeCore();
    core.teammates.suggest = takesAll;
    const made: Input<"create">[] = [];
    core.teammates.create = async (input) => {
      made.push(input);
      await Promise.resolve();
      if (made.length === 1) {
        throw internalErrors.create("internal.unexpected");
      }
      return { ...profile, name: input.name };
    };
    await open(core, "?view=new");
    await say("What shall we call your new Soul?", " Mila ");
    await say(asksWhat, "Answer my mail");
    await say(
      "How do you do that today? Tell it as you would to a new colleague.",
      "Short and warm"
    );
    await say("One last thing. When should Mila ask you first?", "About money");
    // It is no Soul yet: they can still say what should be different.
    await until(() => {
      expect(buttonsNamed("Add to my Souls")).toHaveLength(1);
    });
    await say("Tell Stephen", "Always in Dutch");
    await until(() => {
      expect(pageText()).toContain("I’ll pass that on to Mila.");
    });
    expect(made).toHaveLength(0);
    await addSoul();
    await until(() => {
      expect(buttonsNamed("Try again")).toHaveLength(1);
    });
    await press("Try again");
    await until(() => {
      expect(pageText()).toContain("Hi, I’m Mila 👋What can I help you with?");
    });
    expect(made).toMatchObject([
      { name: "Mila", role: "Answer my mail", starter: "answers" },
      {
        fromAnswers: "typed",
        key: made[0]?.key,
        outsideMail: "review",
        playbook:
          "Answer my mail\nHow we do it: Short and warm\nAsk me first: About money\nAlways in Dutch",
      },
    ]);
  });

  it("has a Soul made though whoever asked for it left, and shows it to them once they are back", async () => {
    wantStillness();
    const core = fakeCore();
    const made: Input<"create">[] = [];
    const saved = Promise.withResolvers<null>();
    core.teammates.create = async (input) => {
      made.push(input);
      await saved.promise;
      return { ...profile, name: input.name };
    };
    const { go } = await open(core, "?view=new");
    await say(asksName, "Mila");
    await say(asksWhat, "Answer my mail");
    await say(asksWay, "Short and warm");
    const last = "One last thing. When should Mila ask you first?";
    await say(last, "About money");
    await addSoul();
    await go("");
    // On its way to be theirs, it is nothing to finish.
    expect(pageText()).not.toContain("Not finished yet");
    await go("?view=new");
    await until(() => {
      expect(pageText()).toContain("I’m writing down how Mila will work");
    });
    expect(pageText()).not.toContain("That didn’t work");
    await act(async () => {
      saved.resolve(null);
      await Promise.resolve();
    });
    await until(() => {
      expect(pageText()).toContain("Hi, I’m Mila 👋");
    });
    expect(new Set(made.map(({ key }) => key)).size).toBe(1);
  });

  it.each([
    { core: "slow to say how it starts", takes: 3000 },
    { core: "quicker than that is said", takes: 0 },
  ])(
    "says what it is doing until its hello comes, with core $core",
    async ({ takes }) => {
      vi.useFakeTimers();
      const core = fakeCore();
      core.teammates.playbook = async () => {
        const known = Promise.withResolvers<null>();
        globalThis.setTimeout(known.resolve, takes, null);
        await known.promise;
        return listOf([{ version: 1, body: "Be kind.", createdAt: at }]);
      };
      core.teammates.create = async ({ name }) =>
        await Promise.resolve({ ...profile, name });
      await open(core, "?view=new");
      await say(asksName, "Mila");
      await passes(4000);
      await say(asksWhat, "Answer my mail");
      await passes(4000);
      await say(asksWay, "Short and warm");
      await passes(4000);
      await say(
        "One last thing. When should Mila ask you first?",
        "About money"
      );
      await passes(4000);
      await press("Add to my Souls");
      // All of it is said, or core is waited for.
      await passes(Math.max(takes, 630));
      const writes = "I’m writing down how Mila will work. One moment.";
      expect(pageText()).toContain(writes);
      // It fades, and only then is the hello there.
      await passes(450);
      expect(pageText()).toContain(writes);
      await passes(100);
      expect(pageText()).toContain("Hi, I’m Mila 👋");
      expect(pageText()).not.toContain(writes);
    }
  );

  it("keeps a possible new name and stray keystrokes out of the job, then takes a clear correction", async () => {
    wantStillness();
    const core = fakeCore();
    const turns: Input<"suggest">[] = [];
    const made: Input<"create">[] = [];
    const replies = new Map([
      ["ida", "Welke naam wil je gebruiken?"],
      ["wed", "Ik volg je even niet. Wat wil je dat Bo doet?"],
      ["aeefafsd", "Je toetsenbord doet ook mee 😄"],
      ["haha", "😄"],
    ]);
    core.teammates.suggest = async (input) => {
      turns.push(input);
      const reply = replies.get(input.said);
      if (reply !== undefined) {
        return await Promise.resolve({
          question: reply,
          changes: {},
          answer: null,
        });
      }
      if (input.said === "noem haar Ida, ze beantwoordt klantvragen") {
        return await Promise.resolve({
          changes: { name: "Ida" },
          answer: "ze beantwoordt klantvragen",
          question: "Hoe pakt Ida een klacht aan?",
        });
      }
      return await takesAll(input);
    };
    core.teammates.create = async (input) => {
      made.push(input);
      return await Promise.resolve({ ...profile, name: input.name });
    };
    await open(core, "?view=new");
    await say(asksName, "Bo");
    const job = "Bo it is. What should Bo do for you?";
    const way = "Hoe pakt Ida een klacht aan?";
    /** Says `words`, no answer: what was asked stays the name of the box. */
    const clarify = async (prompt: string, words: string) => {
      const reply = replies.get(words) ?? "";
      await say(prompt, words);
      await until(() => {
        expect(pageText()).toContain(reply);
      });
      expect(buttonsNamed("Add to my Souls")).toHaveLength(0);
    };
    await clarify(job, "ida");
    await clarify(job, "wed");
    await clarify(job, "aeefafsd");
    await say(job, "noem haar Ida, ze beantwoordt klantvragen");
    await until(() => {
      expect(boxFor(way)).not.toBeNull();
    });
    await clarify(way, "haha");
    await say(way, "Kort en aardig");
    await say("One last thing. When should Ida ask you first?", "Altijd");
    await addSoul();
    await until(() => {
      expect(made).toHaveLength(1);
    });
    expect(
      turns.slice(0, 4).map(({ name, what }) => [name, what])
    ).toStrictEqual(Array.from({ length: 4 }, () => ["Bo", undefined]));
    // A short answer after a remark goes with the question it is for.
    expect(
      turns.find(({ said: words }) => words === "Kort en aardig")?.asked
    ).toBe(`${way} 😄`);
    expect(made[0]).toMatchObject({
      name: "Ida",
      role: "ze beantwoordt klantvragen",
      playbook:
        "ze beantwoordt klantvragen\nHoe pakt Ida een klacht aan? Kort en aardig\nAsk me first: Altijd",
    });
  });

  it("takes another name at any moment, in what is asked, saved and said, and is on top once it is there", async () => {
    wantStillness();
    const core = fakeCore();
    const answers: Record<string, Suggested> = {
      "sorry naam moet lily zijn": {
        question: null,
        changes: { name: "Lily" },
        answer: null,
      },
      "toch liever Noor": {
        // A remark beside a correction: nothing of it is kept.
        question: "Noor it is, that suits her well.",
        changes: { name: "Noor" },
        answer: null,
      },
      "noem haar maar Kut": {
        question: null,
        changes: { name: "Kut" },
        answer: null,
      },
      "nee, Mila": { question: null, changes: { name: "Mila" }, answer: null },
    };
    const context = new Map<string, string>();
    core.teammates.suggest = async (input) => {
      context.set(input.said, input.asked);
      return await (answers[input.said] ??
        takesAll({ asked: "", said: input.said }));
    };
    const made: Input<"create">[] = [];
    core.teammates.create = async (input) => {
      made.push(input);
      return await Promise.resolve({ ...profile, name: input.name });
    };
    /** Says `words` to `asked`, and waits until `next` is asked. */
    const goesOn = async (asked: string, words: string, next: string) => {
      await say(asked, words);
      await until(() => {
        expect(boxFor(next)).toBeDefined();
      });
    };
    await open(core, "?view=new");
    const asksLily = "Lily it is. What should Lily do for you?";
    await goesOn(
      asksName,
      "Bodien",
      "Bodien it is. What should Bodien do for you?"
    );
    await goesOn(
      "Bodien it is. What should Bodien do for you?",
      "sorry naam moet lily zijn",
      asksLily
    );
    // Nobody is up there until there is a Soul.
    expect(top()).toBe("");
    await goesOn(asksLily, "Answer my mail", asksWay);
    await goesOn(
      asksWay,
      "Short and warm",
      "One last thing. When should Lily ask you first?"
    );
    const noor = "One last thing. When should Noor ask you first?";
    await goesOn(
      "One last thing. When should Lily ask you first?",
      "toch liever Noor",
      noor
    );
    expect(pageText()).toContain(`Done, it’s Noor now.${noor}`);
    await goesOn(noor, "noem haar maar Kut", noor);
    expect(pageText()).toContain("Not that one");
    await say(noor, "I do");
    await until(() => {
      expect(pageText()).toContain("Add Noor when you’re ready");
    });
    await say("Tell Stephen", "nee, Mila");
    await until(() => {
      expect(pageText()).toContain("Done, it’s Mila now.");
    });
    await addSoul();
    await until(() => {
      expect(pageText()).toContain("Hi, I’m Mila 👋");
    });
    expect(top()).toBe("Mila");
    expect({
      made,
      open: context.get("I do")?.startsWith(`${noor} Not that one`),
    }).toMatchObject({
      made: [
        {
          name: "Mila",
          playbook:
            "Answer my mail\nHow we do it: Short and warm\nAsk me first: I do",
        },
      ],
      // They still answer what was open, though the refusal was said last.
      open: true,
    });
  });

  it("replaces stale fitted questions when the job changes, while keeping unaffected ones", async () => {
    wantStillness();
    const core = fakeCore();
    const quoteWay = "What does a good quote always say?";
    const quoteWhen = "May Mila give a discount on a quote?";
    const replies: Record<string, Suggested> = {
      Quotes: { question: quoteWay, changes: {}, answer: "Quotes" },
      "no, invoices": {
        question: null,
        changes: { what: "Invoices" },
        answer: null,
      },
      "Short and warm": {
        question: quoteWhen,
        changes: {},
        answer: "Short and warm",
      },
      "actually supplier bills": {
        question: null,
        changes: { what: "Supplier bills" },
        answer: null,
      },
    };
    core.teammates.suggest = async ({ said: words }) =>
      await (replies[words] ?? takesAll({ asked: "", said: words }));
    const made: Input<"create">[] = [];
    core.teammates.create = async (input) => {
      made.push(input);
      return await Promise.resolve({ ...profile, name: input.name });
    };
    await open(core, "?view=new");
    await say(asksName, "Mila");
    await say(asksWhat, "Quotes");
    await until(() => {
      expect(boxFor(quoteWay)).not.toBeNull();
    });
    await say(quoteWay, "no, invoices");
    // The stale quote question is dropped instead of asked again.
    await until(() => {
      expect(boxFor(asksWay)).not.toBeNull();
    });
    await say(asksWay, "Short and warm");
    await until(() => {
      expect(boxFor(quoteWhen)).not.toBeNull();
    });
    await say(quoteWhen, "actually supplier bills");
    const defaultWhen = "One last thing. When should Mila ask you first?";
    await until(() => {
      expect(boxFor(defaultWhen)).not.toBeNull();
    });
    await say(defaultWhen, "Above 500 euros");
    await addSoul();
    await until(() => {
      expect(made).toHaveLength(1);
    });
    expect(made[0]?.playbook).toBe(
      "Supplier bills\nHow we do it: Short and warm\nAsk me first: Above 500 euros"
    );
  });

  it("asks for a new name once more where nobody could tell what was said, and never takes it for the job", async () => {
    wantStillness();
    const core = fakeCore();
    let reached = false;
    const asked: string[] = [];
    core.teammates.suggest = async (input) => {
      asked.push(input.asked);
      return await Promise.resolve(
        reached
          ? { question: null, changes: { name: "Lily" }, answer: null }
          : null
      );
    };
    const { go } = await open(core, "?view=new");
    await say(asksName, "Mila");
    await say(asksWhat, "sorry naam moet lily zijn");
    await until(() => {
      expect(pageText()).toContain("Can you send it once more?");
    });
    const inBox = boxFor(asksWhat)?.textContent;
    reached = true;
    await act(async () => {
      boxFor(asksWhat)?.closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await until(() => {
      expect(boxFor("Lily it is. What should Lily do for you?")).not.toBeNull();
    });
    await go("");
    await act(async () => {
      throwsAway()[0]?.click();
      await Promise.resolve();
    });

    expect(inBox).toBe("sorry naam moet lily zijn");
    // What they say again still answers what was asked before.
    expect(asked[1]).toContain(asksWhat);
  });

  it("keeps no unnamed or provisional draft on leave and quick return, and guards against stale slow reads", async () => {
    wantStillness();
    const core = fakeCore();
    const slowNaming = Promise.withResolvers<Suggested>();
    const slowRename = Promise.withResolvers<Suggested>();
    core.teammates.suggest = async ({ said: words }) => {
      if (words === "call her Lily") {
        return await slowNaming.promise;
      }
      if (words === "sorry naam moet lily zijn") {
        return await slowRename.promise;
      }
      return await takesAll({ asked: "", said: words });
    };
    const { go } = await open(core, "?view=new");

    // Leaving after a refused first name leaves no unnamed draft behind.
    await say(asksName, "Bitch");
    await until(() => {
      expect(pageText()).toContain("it has to introduce itself to people");
    });
    await go("");
    const afterRefused = {
      unfinished: pageText().includes("Not finished yet"),
      asksToLeave: asksToLeave(),
    };

    /** Replaces whatever was left in the box for `asked` with `words` and sends it. */
    const replaceAndSay = async (asked: string, words: string) => {
      await act(async () => {
        const into = boxFor(asked);
        if (into !== null) {
          into.textContent = "";
          typeInPrompt(into, words);
        }
        await Promise.resolve();
      });
      await act(async () => {
        boxFor(asked)?.closest("form")?.requestSubmit();
        await Promise.resolve();
      });
    };

    // Leaving and returning during a slow first-name sentence preserves the typed text without accepting it as the name.
    await go("?view=new");
    await say(asksName, "call her Lily");
    await go("");
    const duringNaming = pageText().includes("Not finished yet");
    await go("?view=new");
    await until(() => {
      expect(boxFor(asksName)?.textContent).toBe("call her Lily");
    });
    await replaceAndSay(asksName, "Bodien");
    const asksBodien = "Bodien it is. What should Bodien do for you?";
    await until(() => {
      expect(boxFor(asksBodien)).not.toBeNull();
    });
    // The stale naming read finishing late cannot overwrite Bodien.
    await act(async () => {
      slowNaming.resolve({
        question: null,
        changes: { name: "Lily" },
        answer: null,
      });
      await Promise.resolve();
    });
    const afterLateNaming = pageText().includes("Lily");

    // Leaving and returning during a slow correction preserves the typed text without turning it into the job.
    await say(asksBodien, "sorry naam moet lily zijn");
    await go("");
    await until(() => {
      expect(pageText()).toContain("Not finished yet");
    });
    const duringCorrection = pageText().includes("sorry naam moet lily zijn");
    await go("?view=new");
    await until(() => {
      expect(boxFor(asksBodien)?.textContent).toBe("sorry naam moet lily zijn");
    });
    await replaceAndSay(asksBodien, "Answer my mail");
    await until(() => {
      expect(boxFor(asksWay)).not.toBeNull();
    });
    // The stale correction finishing late cannot overwrite the newer edit.
    await act(async () => {
      slowRename.resolve({
        question: null,
        changes: { name: "Lily" },
        answer: null,
      });
      await Promise.resolve();
    });

    expect({
      afterRefused,
      duringNaming,
      afterLateNaming,
      duringCorrection,
      stillBodien: pageText().includes("Bodien it is."),
      atWay: boxFor(asksWay) !== null,
    }).toStrictEqual({
      afterRefused: { unfinished: false, asksToLeave: false },
      duringNaming: false,
      afterLateNaming: false,
      duringCorrection: false,
      stillBodien: true,
      atWay: true,
    });
  });

  it("advances once when a person types ahead or erases type-ahead while a previous answer is still being read", async () => {
    wantStillness();
    const core = fakeCore();
    const first = Promise.withResolvers<Suggested>();
    const second = Promise.withResolvers<Suggested>();
    const quoteWay = "What does a good quote always say?";
    const quoteWhen = "When should Mila ask about a quote?";
    core.teammates.suggest = async ({ said: words }) => {
      if (words === "Quotes") {
        return await first.promise;
      }
      if (words === "Short and warm") {
        return await second.promise;
      }
      return await takesAll({ asked: "", said: words });
    };
    const { go } = await open(core, "?view=new");
    await say(asksName, "Mila");
    await say(asksWhat, "Quotes");

    // While suggest is pending, typing ahead writes into the real Composer.
    await typeFor("Tell Stephen", "Short and warm");
    await act(async () => {
      first.resolve({ question: quoteWay, changes: {}, answer: "Quotes" });
      await Promise.resolve();
    });
    await until(() => {
      expect(boxFor(quoteWay)).not.toBeNull();
    });
    const inBoxAfterFirst = boxFor(quoteWay)?.textContent;
    await go("");
    await go("?view=new");
    await until(() => {
      expect(boxFor(quoteWay)).not.toBeNull();
    });
    const inBoxAfterReopen = boxFor(quoteWay)?.textContent;

    // Submit the preserved type-ahead, type ahead again, then erase it while the second read waits.
    await act(async () => {
      boxFor(quoteWay)?.closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await typeFor("Tell Stephen", "Above 500 euros");
    await act(async () => {
      const into = boxFor("Tell Stephen");
      if (into !== null) {
        into.textContent = "";
        typeInPrompt(into, "");
      }
      await Promise.resolve();
    });
    await act(async () => {
      second.resolve({
        question: quoteWhen,
        changes: {},
        answer: "Short and warm",
      });
      await Promise.resolve();
    });
    await until(() => {
      expect(boxFor(quoteWhen)).not.toBeNull();
    });
    const inBoxAfterErase = boxFor(quoteWhen)?.textContent;
    await go("");
    await go("?view=new");
    await until(() => {
      expect(boxFor(quoteWhen)).not.toBeNull();
    });

    expect({
      inBoxAfterFirst,
      inBoxAfterReopen,
      inBoxAfterErase,
      inBoxAfterEraseReopen: boxFor(quoteWhen)?.textContent,
    }).toStrictEqual({
      inBoxAfterFirst: "Short and warm",
      inBoxAfterReopen: "Short and warm",
      inBoxAfterErase: "",
      inBoxAfterEraseReopen: "",
    });
  });

  it("rejoins a pending answer on leave and quick return with type-ahead, and never resurrects a discarded draft", async () => {
    wantStillness();
    const core = fakeCore();
    const first = Promise.withResolvers<Suggested>();
    const second = Promise.withResolvers<Suggested>();
    const quoteWay = "What does a good quote always say?";
    const quoteWhen = "When should Mila ask about a quote?";
    let reads = 0;
    core.teammates.suggest = async ({ said: words }) => {
      reads += 1;
      if (words === "Quotes") {
        return await first.promise;
      }
      if (words === "Short and warm") {
        return await second.promise;
      }
      return await takesAll({ asked: "", said: words });
    };
    const { go } = await open(core, "?view=new");
    await say(asksName, "Mila");
    await say(asksWhat, "Quotes");

    // Type ahead, then leave and quickly return before core answers for "Quotes".
    await typeFor("Tell Stephen", "Short and warm");
    await go("");
    await go("?view=new");
    const whileWaiting = {
      reads,
      box: boxFor("Tell Stephen")?.textContent,
    };
    await act(async () => {
      first.resolve({ question: quoteWay, changes: {}, answer: "Quotes" });
      await Promise.resolve();
    });
    await until(() => {
      expect(boxFor(quoteWay)).not.toBeNull();
    });
    const afterResolve = {
      reads,
      box: boxFor(quoteWay)?.textContent,
    };

    // Submit the type-ahead, type ahead again, leave, discard the draft, and resolve late.
    await act(async () => {
      boxFor(quoteWay)?.closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await typeFor("Tell Stephen", "Above 500 euros");
    await go("");
    await until(() => {
      expect(throwsAway()).toHaveLength(1);
    });
    await act(async () => {
      throwsAway()[0]?.click();
      await Promise.resolve();
    });
    await go("?view=new");
    await act(async () => {
      second.resolve({
        question: quoteWhen,
        changes: {},
        answer: "Short and warm",
      });
      await Promise.resolve();
    });
    const afterDiscard = boxFor(asksName)?.textContent;
    await go("");

    expect({
      whileWaiting,
      afterResolve,
      afterDiscard,
      resurrected: pageText().includes("Not finished yet"),
    }).toStrictEqual({
      whileWaiting: { reads: 1, box: "Short and warm" },
      afterResolve: { reads: 1, box: "Short and warm" },
      afterDiscard: "",
      resurrected: false,
    });
  });

  it.each([
    { on: "cleared the box", typed: "", left: "Quotes" },
    { on: "wrote something else", typed: "Invoices", left: "Invoices" },
  ])(
    "gives back an answer nobody could make out to whoever came back and $on",
    async ({ typed, left }) => {
      wantStillness();
      const core = fakeCore();
      const reading = Promise.withResolvers<null>();
      core.teammates.suggest = async () => await reading.promise;
      const { go } = await open(core, "?view=new");
      await say(asksName, "Mila");
      await say(asksWhat, "Quotes");
      await typeFor("Tell Stephen", "Short and warm");
      await go("");
      await go("?view=new");
      await act(async () => {
        const into = boxFor("Tell Stephen");
        if (into !== null) {
          into.textContent = "";
          typeInPrompt(into, typed);
        }
        await Promise.resolve();
      });
      await act(async () => {
        reading.resolve(null);
        await Promise.resolve();
      });
      await until(() => {
        expect(pageText()).toContain("Sorry, I didn’t get that.");
      });

      expect(boxFor(asksWhat)?.textContent).toBe(left);
      await go("");
      act(() => {
        throwsAway()[0]?.click();
      });
    }
  );

  it("attributes a refused rename of a ready-made Soul to Stephen, then lets the Soul speak again", async () => {
    wantStillness();
    const core = fakeCore();
    core.teammates.suggest = async ({ said: words }) =>
      await Promise.resolve(
        words === "call him Kut"
          ? { question: null, changes: { name: "Kut" }, answer: null }
          : { question: null, changes: { name: "Sam" }, answer: null }
      );
    await open(core, "?view=new&ready=quotes");
    await say("Message Bram…", "call him Kut");
    await until(() => {
      expect(pageText()).toContain("it has to introduce itself to people");
    });
    expect(names()).toStrictEqual(["Bram", "Stephen"]);
    expect(top()).toContain("Bram");

    await say("Message Bram…", "call him Sam");
    await until(() => {
      expect(pageText()).toContain("Fine by me, I’m Sam now.");
    });
    expect(names().at(-1)).toBe("Sam");
    expect(top()).toContain("Sam");
  });

  it("asks on about what was said, in words and with nothing to press, once it is clear what the Soul is for", async () => {
    wantStillness();
    const core = fakeCore();
    const asked: Input<"suggest">[] = [];
    const whatFirst = "What does a good quote for desks look like?";
    const whoDecides = "When is a quote for desks yours to decide?";
    core.teammates.suggest = async (input) => {
      asked.push(input);
      return await Promise.resolve({
        question: input.what === undefined ? whatFirst : whoDecides,
        changes: {},
        answer: input.said,
      });
    };
    const made: Input<"create">[] = [];
    core.teammates.create = async (input) => {
      made.push(input);
      return await Promise.resolve({ ...profile, name: input.name });
    };
    await open(core, "?view=new");
    await say(asksName, "Mila");
    await until(() => {
      expect(boxFor(asksWhat)).toBeDefined();
    });
    expect(asked).toHaveLength(0);
    await say(asksWhat, "Quotes for desks");
    await until(() => {
      expect(boxFor(whatFirst)).toBeDefined();
    });
    await say(whatFirst, "As short as we can, with a drawing");
    await until(() => {
      expect(boxFor(whoDecides)).toBeDefined();
    });
    await say(whoDecides, "Above ten desks");
    await addSoul();
    await until(() => {
      expect(made).toHaveLength(1);
    });
    const known = {
      name: "Mila",
      what: undefined,
      way: undefined,
      when: undefined,
      locale: "en",
    };
    // Each answer goes along with the question it was given to.
    expect({ asked, playbook: made[0]?.playbook }).toStrictEqual({
      asked: [
        { ...known, asked: asksWhat, said: "Quotes for desks" },
        {
          ...known,
          what: "Quotes for desks",
          asked: whatFirst,
          said: "As short as we can, with a drawing",
        },
        {
          ...known,
          what: "Quotes for desks",
          way: `${whatFirst} As short as we can, with a drawing`,
          asked: whoDecides,
          said: "Above ten desks",
        },
      ],
      playbook: `Quotes for desks\n${whatFirst} As short as we can, with a drawing\n${whoDecides} Above ten desks`,
    });
  });

  it("opens a ready-made Soul's own chat at a press, and makes nothing of it as they leave", async () => {
    wantStillness();
    const core = fakeCore();
    const made: Input<"create">[] = [];
    core.teammates.create = async (input) => {
      made.push(input);
      return await Promise.resolve({ ...profile, name: input.name });
    };
    const { go } = await open(core, "?view=new");
    await say(asksName, "Mila");
    await go("");
    // Whoever hears the page is told what it does before they go there.
    await toCompany();
    await follow("See all: Ready-made Souls");
    await follow("Bram, I turn requests into priced draft quotes.");
    await until(() => {
      expect(pageText()).toContain(
        "I turn requests into priced draft quotes. Nothing goes out before you’ve checked it."
      );
    });
    expect(pageText()).toContain("I ask you first about discounts");
    // It speaks for itself from the start: nobody makes it with Stephen.
    expect(names()).toStrictEqual(["Bram"]);
    // Whoever only looked has nothing of it.
    await go("");
    expect(made).toHaveLength(0);
    // The one they gave a name is still there.
    expect(throwsAway()).toHaveLength(1);
  });

  it("makes a ready-made Soul with what they still want different, once it is added", async () => {
    vi.useFakeTimers();
    wantStillness();
    const core = fakeCore();
    core.teammates.suggest = takesAll;
    const made: Input<"create">[] = [];
    core.teammates.create = async (input) => {
      made.push(teammateInputs.create.parse(input));
      return await Promise.resolve({ ...profile, name: input.name });
    };
    core.teammates.playbook = async () =>
      await Promise.resolve(
        listOf([
          {
            version: 1,
            body: "Price each request.\n## Use when somebody wants a price",
            createdAt: at,
          },
        ])
      );
    const { address } = await open(core, "?view=new&ready=quotes");
    await say("Message Bram…", "Always with a drawing");
    await until(() => {
      expect(pageText()).toContain("Got it, I’ll keep that in mind.");
    });
    // What it says next is added to what was said: a screen reader reads out
    // only what comes into a log that was there.
    const log = document.querySelector('[role="log"]');
    await addSoul();
    await until(() => {
      expect(pageText()).toContain(
        "Hi, I’m Bram 👋What I do: Price each request."
      );
    });
    expect(document.querySelector('[role="log"]')).toBe(log);
    await until(() => {
      expect(address()).toContain("/chats/");
    });
    expect(made).toMatchObject([
      {
        name: "Bram",
        role: "Quotes",
        starter: "quotes",
        fromAnswers: "picked",
        locale: "en",
      },
    ]);
    expect(made[0]?.playbook.split("\n").at(-1)).toBe("Always with a drawing");
  });

  it("shows a Soul that wasn't finished, to go on with or to throw away", async () => {
    wantStillness();
    const { go } = await open(fakeCore(), "?view=new&ready=quotes");
    await say("Message Bram…", "Always with a drawing");
    await go("");
    await until(() => {
      expect(pageText()).toContain("Not finished yet");
    });
    await follow("Bram, Not finished yet");
    await until(() => {
      expect(pageText()).toContain("Always with a drawing");
    });
    await go("");
    act(() => {
      throwsAway()[0]?.click();
    });
    expect(pageText()).not.toContain("Not finished yet");
    await meet("Bram");
    await until(() => {
      expect(pageText()).toContain("Hi, I’m Bram 👋");
    });
    expect(pageText()).not.toContain("Always with a drawing");
  });

  it("makes a ready-made Soul once, though they come back to it while core tries a second time", async () => {
    wantStillness();
    const core = fakeCore();
    const made: Input<"create">[] = [];
    core.teammates.create = async (input) => {
      made.push(input);
      if (made.length === 1) {
        throw internalErrors.create("internal.unexpected");
      }
      return await Promise.withResolvers<never>().promise;
    };
    const { go } = await open(core, "");
    await meet("Bram");
    await addSoul();
    await until(() => {
      expect(buttonsNamed("Try again")).toHaveLength(1);
    });
    // What it was to be told is ours: nobody said it.
    expect(pageText()).not.toContain("How do you do that today?");
    await press("Try again");
    await until(() => {
      expect(made).toHaveLength(2);
    });
    await go("");
    await meet("Bram");
    await until(() => {
      expect(pageText()).toContain("I’m reading up on your company first.");
    });
    // It is the same one they wait for.
    expect(made).toHaveLength(2);
    expect(new Set(made.map(({ key }) => key)).size).toBe(1);
  });

  it("never makes a Soul by itself after it couldn't be made", async () => {
    wantStillness();
    const core = fakeCore();
    const made: Input<"create">[] = [];
    core.teammates.create = async (input) => {
      made.push(input);
      await Promise.resolve();
      throw internalErrors.create("internal.unexpected");
    };
    const { go } = await open(core, "?view=new&ready=quotes");
    await say("Message Bram…", "Always with a drawing");
    await addSoul();
    await until(() => {
      expect(buttonsNamed("Try again")).toHaveLength(1);
    });
    await go("");
    // Core may have it all the same: it is asked for again as it was, or not at all.
    await go("?view=new&ready=quotes");
    await until(() => {
      expect(buttonsNamed("Try again")).toHaveLength(1);
    });
    await say("Message Bram…", "In French");
    expect(pageText()).toContain("Always with a drawing");
    expect(made).toHaveLength(1);
  });

  it("says the same of a Soul to whoever left and came back, and asks for a new one only after it failed", async () => {
    wantStillness();
    const core = fakeCore();
    const asked: PromiseWithResolvers<Profile>[] = [];
    core.teammates.create = async () => {
      const answer = Promise.withResolvers<Profile>();
      asked.push(answer);
      return await answer.promise;
    };
    const { go } = await open(core, "?view=new&ready=quotes");
    await say("Message Bram…", "Always with a drawing");
    await addSoul();
    await go("");
    await go("?view=new&ready=quotes");
    await act(async () => {
      asked[0]?.reject(internalErrors.create("internal.unexpected"));
      await Promise.resolve();
    });
    await until(() => {
      expect(pageText()).toContain("That didn’t work. Shall we try again?");
    });
    await press("Try again");
    await go("");
    expect(pageText()).not.toContain("Not finished yet");
    await go("?view=new&ready=quotes");
    await act(async () => {
      asked[1]?.resolve({ ...profile, name: "Bram" });
      await Promise.resolve();
    });
    await until(() => {
      expect(pageText()).toContain("Hi, I’m Bram 👋");
    });
    expect(asked).toHaveLength(2);
  });

  it("takes no more wishes than core can keep, and leaves the one too many in the box", async () => {
    wantStillness();
    const core = fakeCore();
    core.teammates.suggest = takesAll;
    const made: Input<"create">[] = [];
    core.teammates.create = async (input) => {
      made.push(teammateInputs.create.parse(input));
      return await Promise.resolve({ ...profile, name: input.name });
    };
    await open(core, "?view=new&ready=quotes");
    const wish = "a".repeat(2000);
    for (let nth = 0; nth < 10; nth += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other, as a person says them
      await say("Message Bram…", wish);
    }
    await until(() => {
      expect(pageText()).toContain("That’s more than I can remember.");
    });
    expect(boxFor("Message Bram…")?.textContent).toBe(wish);
    await addSoul();
    expect(pageText()).not.toContain("That’s more than I can remember.");
    expect(boxFor("Message Bram…")?.textContent).toBe(wish);
    await until(() => {
      expect(made).toHaveLength(1);
    });
    expect(made[0]?.playbook.split(wish)).toHaveLength(10);
  });

  it("says who says what, with no head beside it", async () => {
    wantStillness();
    const core = fakeCore();
    core.teammates.create = async ({ name }) =>
      await Promise.resolve({ ...profile, name });
    await open(core, "?view=new");
    expect(names()).toStrictEqual(["Stephen"]);
    // No head stands beside what is said.
    expect(
      document.querySelector("[role=log] [data-slot=soul-head]")
    ).toBeNull();
    await say(asksName, "Mila");
    await say(asksWhat, "Answer my mail");
    await say(asksWay, "Short and warm");
    await say("One last thing. When should Mila ask you first?", "About money");
    await addSoul();
    await until(() => {
      expect(names().at(-1)).toBe("Mila");
    });
    // What was said to make it is gone: it is the only one there.
    expect(names()).toStrictEqual(["Mila"]);
  });

  it("asks for another name where one can't be said to a customer, or is none, and goes on with the next", async () => {
    wantStillness();
    await open(fakeCore(), "?view=new");
    await say(asksName, "Bitch");
    await until(() => {
      expect(pageText()).toContain("it has to introduce itself to people");
    });
    await say(asksName, "b1tch");
    await until(() => {
      expect(pageText()).toContain("I’ll wait for one");
    });
    await say(asksName, "asdf");
    await until(() => {
      expect(pageText()).toContain("across the office");
    });
    expect(pageText()).not.toContain("What should");
    await say(asksName, "Joke");
    await until(() => {
      expect(pageText()).toContain("Joke it is. What should Joke do for you?");
    });
  });

  it("goes on in the Soul's own chat, with what was written there until then", async () => {
    vi.useFakeTimers();
    wantStillness();
    const core = fakeCore();
    const made: Input<"create">[] = [];
    core.teammates.create = async (input) => {
      made.push(input);
      return await Promise.resolve({ ...profile, name: input.name });
    };
    const { address, kept } = await open(core, "?view=new");
    await say(asksName, "Mila");
    await say(asksWhat, "Answer my mail");
    await say(asksWay, "Short and warm");
    await say("One last thing. When should Mila ask you first?", "About money");
    await addSoul();
    await until(() => {
      expect(pageText()).toContain("Hi, I’m Mila 👋");
    });
    await typeFor("Message Mila…", "Good morning");
    await until(() => {
      expect(address()).toContain("/chats/");
    });
    const chatId = address().replace("/chats/", "");
    // What was said to make it isn't in the history, which stays after a sign-out.
    expect(kept()).toContain(chatId);
    expect(kept()).not.toContain("Short and warm");
    expect(
      localStorage.getItem(draftKeyOf(person.userId, chatId, "chat"))
    ).toContain("Good morning");
    expect(made).toMatchObject([
      { fromAnswers: "typed", role: "Answer my mail" },
    ]);
  });

  it("takes any answer as core can keep it, keeps one half written, and begins anew where core won't have it", async () => {
    wantStillness();
    const core = fakeCore();
    const asksMore = "And what else is there to know?";
    core.teammates.suggest = async ({ said: words }) =>
      await Promise.resolve({ question: asksMore, changes: {}, answer: words });
    const made: Input<"create">[] = [];
    core.teammates.create = async (input) => {
      await Promise.resolve();
      made.push(teammateInputs.create.parse(input));
      throw teammateErrors.create("teammate.invalid");
    };
    const { go } = await open(core, "?view=new");
    await say(asksName, "Mila\u2028van\nDijk");
    // The 120th letter of what it does is a pair.
    await say(
      "Mila van Dijk it is. What should Mila van Dijk do for you?",
      `${"a".repeat(119)}😀😀`
    );
    await until(() => {
      expect(boxFor(asksMore)).toBeDefined();
    });
    await typeFor(asksMore, "Short and");
    await go("");
    await go("?view=new");
    await until(() => {
      expect(boxFor(asksMore)?.textContent).toBe("Short and");
    });
    await say(asksMore, "\u0000 warm");
    await until(() => {
      expect(boxFor(asksMore)?.textContent).toBe("");
    });
    await say(asksMore, "Always for a discount");
    await addSoul();
    await until(() => {
      expect(buttonsNamed("Start over")).toHaveLength(1);
    });
    expect(made).toMatchObject([
      {
        name: "Mila van Dijk",
        role: `${"a".repeat(119)}😀`,
        playbook: `${"a".repeat(119)}😀😀\n${asksMore} Short and warm\n${asksMore} Always for a discount`,
      },
    ]);
    expect(document.activeElement?.getAttribute("role")).toBe("textbox");
    await press("Start over");
    await until(() => {
      expect(boxFor(asksName)?.textContent).toBe("");
    });
    expect(pageText()).not.toContain("van Dijk");
  });

  it("shows existing routines on a paused Soul without New routine, skips mailboxes and lets closed work be reached", async () => {
    const core = fakeCore();
    core.settle(idOf(1), anna);
    core.teammates.get = async () =>
      await Promise.resolve({
        ...profile,
        state: "paused",
        rights: ["threads", "playbook", "mailboxes", "update", "delete"],
      });
    core.routines.push({
      id: "0b5d2bd2-7b07-402d-8000-000000000041",
      teammateId,
      name: "Morning inbox",
      task: "Sum up what came in",
      days: "daily",
      time: "08:00",
      timeZone: "UTC",
      on: true,
      lastChatId: null,
    });
    const { address } = await open(core, `?item=${teammateId}`);
    await until(() => {
      expect(pageText()).toContain("Morning inbox");
    });
    expect(buttonsNamed("New routine")).toHaveLength(0);
    expect(core.asked).not.toContain("mailboxes");
    expect(pageText()).not.toContain("Apps Ada can use");

    // Switching off and deleting still work while paused.
    await flip();
    await until(() => {
      expect(core.routines).toMatchObject([{ on: false }]);
    });
    await act(async () => {
      document
        .querySelector<HTMLElement>('button[aria-label="Open Morning inbox"]')
        ?.click();
      await Promise.resolve();
    });
    await until(() => {
      expect(buttonsNamed("Delete")).toHaveLength(1);
    });
    await press("Delete");
    await confirmDelete();
    await until(() => {
      expect(pageText()).not.toContain("Morning inbox");
    });

    // Closed work is still reachable while paused.
    expect(earlierWork()).toHaveLength(1);
    await act(async () => {
      earlierWork()[0]?.click();
      await Promise.resolve();
    });
    await until(() => {
      expect(address()).toContain("draft=tmdraft_");
    });
  });

  it("leads to what a Soul at work did before once nothing waits, and nowhere where it did nothing yet", async () => {
    const core = fakeCore();
    core.settle(idOf(1), anna);
    core.settle(idOf(2), anna);
    await open(core, `?item=${teammateId}`);
    await until(() => {
      expect(earlierWork()).toHaveLength(1);
    });
    await act(async () => {
      earlierWork()[0]?.click();
      await Promise.resolve();
    });
    await until(() => {
      expect(deskShown().work).toBeTruthy();
    });
    act(() => {
      root?.unmount();
    });
    core.teammates.threads = async () => await Promise.resolve(listOf([]));
    await open(core, `?item=${teammateId}`);
    await until(() => {
      expect(pageText()).toContain("What Ada can do");
    });
    expect(earlierWork()).toHaveLength(0);
  });

  it("says that the company sends no mail where none is connected, and offers to connect none", async () => {
    const core = fakeCore();
    core.teammates.get = async () =>
      await Promise.resolve({
        ...profile,
        rights: [...profile.rights, "mailboxes"],
      });
    core.connect("off");
    await open(core, `?item=${teammateId}`);
    await until(() => {
      expect(pageText()).toContain(
        "Your company hasn't turned on sending mail from Grasp."
      );
    });
    expect(namesOf("main a, a")).not.toContain("Connect your mail");
    expect(pageText()).not.toContain("once you press Send");
  });

  it("says so when a Soul's routines can't be read", async () => {
    const core = fakeCore();
    core.teammates.routines.list = async () => {
      await Promise.resolve();
      throw internalErrors.create("internal.unexpected");
    };
    await open(core, `?item=${teammateId}`);
    await until(() => {
      expect(pageText()).toContain("Jobs that run on their own");
      expect(pageText()).toContain("Something went wrong.");
    });
    expect(pageText()).not.toContain("None yet.");
  });

  it("shows earlier requests and unreadable work on a Soul's page even when the first page has none", async () => {
    const core = fakeCore();
    core.teammates.get = async () =>
      await Promise.resolve({
        ...profile,
        ...finn,
        rights: ["assign"],
        management: null,
      });
    core.teammates.requests = async ({ cursor }) =>
      await Promise.resolve(
        cursor === undefined
          ? { items: [requestOf(ada, 1)], next: "page-2" }
          : listOf([requestOf(finn, 1)])
      );
    const { go } = await open(core, `?item=${finn.teammateId}`);
    await until(() => {
      expect(buttonsNamed("Show earlier requests")).toHaveLength(1);
    });
    await press("Show earlier requests");
    await until(() => {
      expect(pageText()).toContain("Finn’s piece 1");
    });

    // When threads fail to load, Working on says so; when there is a second page, it leads to its work.
    core.teammates.get = async () => await Promise.resolve(profile);
    core.failing.add("threads");
    await go(`?item=${teammateId}`);
    await until(() => {
      expect(pageText()).toContain("Working on");
      expect(pageText()).toContain("This couldn’t be read just now.");
    });
    expect(pageText()).not.toContain("Your requests");

    core.failing.delete("threads");
    const { threads } = core.teammates;
    core.teammates.threads = async (input) => {
      const page = await threads?.(input);
      return { items: page?.items ?? [], next: "more" };
    };
    await press("Try again");
    await until(() => {
      expect(pageText()).toContain("See all work");
    });
  });

  it("loads once when opening a Soul's work", async () => {
    const core = fakeCore();
    const { address } = await open(core, workOf(teammateId));
    await until(() => {
      expect(address()).toBe(`/teammates${at2}`);
      expect(field()?.value).toBe("Hello Liv");
    });
    expect(core.asked.filter((call) => call === "get")).toHaveLength(1);
    // Once for open work and once for closed work, not twice each.
    expect(core.asked.filter((call) => call === "threads")).toHaveLength(2);
  });

  it("shows what came for a Soul since its work was last open, beside the reply that opened by itself", async () => {
    const core = fakeCore();
    const { threads: work } = core.teammates;
    let came: Card[] = [];
    core.teammates.threads = async (input) => {
      const { items } = (await work?.(input)) ?? listOf([]);
      const more = came.map(({ to: contact, ...card }) => ({
        ...card,
        contact,
      }));
      return listOf(input.state === "closed" ? items : [...more, ...items]);
    };
    const { address, go } = await open(core, workOf(teammateId));
    await until(() => {
      expect(address()).toBe(`/teammates${at2}`);
    });
    await go("?view=company");
    await until(() => {
      expect(pageText()).toContain("Finn");
    });
    came = [{ ...draftOf(3, "Kim"), updatedAt: later }];
    core.asked.length = 0;
    const { promise, resolve } = Promise.withResolvers<null>();
    core.held.set("get", promise);
    await go(workOf(teammateId));
    const shown = () => ({
      kim: pageText().includes("Kim’s question"),
      open: field()?.value,
      address: address(),
      reads: core.asked.filter((call) => call === "get").length,
    });
    // What was read last is there at once, and what is open stays open.
    const stays = { open: "Hello Liv", address: `/teammates${at2}`, reads: 1 };
    await until(() => {
      expect(shown()).toStrictEqual({ ...stays, kim: false });
    });
    resolve(null);
    await until(() => {
      expect(shown()).toStrictEqual({ ...stays, kim: true });
    });
  });

  it("omits null contact, excludes sending replies from ready count, and asks playbook for one version", async () => {
    const core = fakeCore();
    const playbookLimits: (number | undefined)[] = [];
    const readPlaybook = core.teammates.playbook;
    core.teammates.playbook = async (input) => {
      playbookLimits.push(input.limit);
      return (await readPlaybook?.(input)) ?? listOf([]);
    };
    core.change(idOf(1), { to: null });
    core.move(idOf(2), { state: "sending" });
    await open(core, `?item=${teammateId}`);
    await until(() => {
      expect(pageText()).toContain("Jess’s question");
    });
    expect(pageText()).not.toContain("null ·");
    expect(pageText()).toContain("1 reply is ready for you to check");
    expect(playbookLimits).toStrictEqual([1]);
  });

  it("omits the address on unaddressed colleague requests in overview and work", async () => {
    const core = fakeCore();
    core.teammates.requests = async () =>
      await Promise.resolve(
        listOf([{ ...requestOf(finn, 1), to: null, subject: "No address yet" }])
      );
    const { go } = await open(core, "");
    await until(() => {
      expect(pageText()).toContain("No address yet");
    });
    expect(pageText()).not.toContain("to null");
    expect(pageText()).not.toContain("Finn, to");

    core.teammates.get = async () =>
      await Promise.resolve({
        ...profile,
        ...finn,
        rights: ["assign"],
        management: null,
      });
    await go(`?item=${finn.teammateId}`);
    await until(() => {
      expect(pageText()).toContain("No address yet");
    });
    expect(pageText()).not.toContain("to null");
    expect(pageText()).not.toContain("Finn, to");
  });

  it("lists under Apps only active, offered connections reachable by this person", async () => {
    const core = fakeCore();
    await open(core, `?item=${teammateId}`, undefined, {
      connections: {
        list: async () =>
          await Promise.resolve([
            connectionOf("c-1", "hubspot"),
            connectionOf("c-2", "linear", { status: "needs_reauth" }),
            connectionOf("c-3", "slack", {
              scope: "shared",
              ownerUserId: null,
            }),
            connectionOf("c-4", "salesforce", {
              scope: "shared",
              ownerUserId: null,
              inAudience: true,
            }),
            connectionOf("c-5", "microsoft-directory", {
              source: "native",
              scope: "shared",
              ownerUserId: null,
              inAudience: true,
            }),
            connectionOf("c-6", "jira"),
          ]),
        catalog: async () =>
          await Promise.resolve({
            entries: [
              catalogEntryOf("hubspot", "HubSpot", true),
              catalogEntryOf("linear", "Linear", true),
              catalogEntryOf("slack", "Slack", true),
              catalogEntryOf("salesforce", "Salesforce", true),
              catalogEntryOf("jira", "Jira", false),
            ],
          }),
      },
    });
    await until(() => {
      expect(pageText()).toContain("Apps Ada can use");
      expect(pageText()).toContain("HubSpot");
    });
    expect(pageText()).toContain("Salesforce");
    expect(pageText()).not.toMatch(/Linear|Slack|Microsoft Entra ID|Jira/u);
  });

  it("opens the chat with a Soul in the place of its work where nothing was asked yet", async () => {
    const core = fakeCore();
    core.teammates.threads = async () => await Promise.resolve(listOf([]));
    const { address } = await open(core, workOf(teammateId), undefined, {
      chats: { listForSubject: async () => await Promise.resolve([]) },
    });
    await until(() => {
      expect(address()).toMatch(/^\/chats\//u);
    });
  });

  it("leaves the person's own Souls out of More like on an ownerless Soul", async () => {
    const core = fakeCore();
    const ownerless: Public = {
      ...another(5, "Juno"),
      ownerId: null,
      ownerName: null,
      state: "paused",
      shared: null,
    };
    const ownShared: Public = {
      ...ada,
      shared: { id: editionId(2), description: "My shared one" },
    };
    core.teammates.get = async () =>
      await Promise.resolve({
        ...profile,
        ...ownerless,
        rights: ["update", "delete"],
        management: null,
      });
    core.teammates.list = async () =>
      await Promise.resolve(listOf([ownerless, ownShared, finn]));
    await open(core, `?item=${ownerless.teammateId}`);
    await until(() => {
      expect(pageText()).toContain("More like Juno");
    });
    expect(namesOf("[data-soul-row] a")).toStrictEqual(["Finn"]);
  });

  it("polls only work while a Soul writes on its own page, without re-reading playbook, directory or skills", async () => {
    vi.useFakeTimers();
    const core = fakeCore();
    core.change(idOf(1), { state: "writing" });
    core.change(idOf(2), { state: "done" });
    let skillsReads = 0;
    await open(core, `?item=${teammateId}`, undefined, {
      skills: {
        forChat: async () => {
          skillsReads += 1;
          return await Promise.resolve([]);
        },
      },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(pageText()).toContain("Jess’s question");
    core.asked.length = 0;
    const initialSkills = skillsReads;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * writingMs);
    });
    expect({
      threads: core.asked.filter((call) => call === "threads").length,
      playbook: core.asked.filter((call) => call === "playbook").length,
      list: core.asked.filter((call) => call === "list").length,
      skills: skillsReads,
    }).toStrictEqual({
      threads: 2,
      playbook: 0,
      list: 0,
      skills: initialSkills,
    });

    // Once it finishes writing, the next tick refreshes the page.
    core.change(idOf(1), { state: "review" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(writingMs);
    });
    expect(pageText()).toContain("1 reply is ready for you to check");
  });

  it("looks once a minute at work that only waits on a Soul's own page, and quickly again once it is written", async () => {
    vi.useFakeTimers();
    const core = fakeCore();
    core.change(idOf(1), {
      state: "writing",
      failureCode: "model.provider_unavailable",
    });
    core.change(idOf(2), { state: "done" });
    await open(core, `?item=${teammateId}`);
    const looksIn = async (ms: number) => {
      core.asked.length = 0;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
      return core.asked.filter((call) => call === "threads").length;
    };
    await looksIn(0);
    const waits = await looksIn(waitingMs - 1);
    core.change(idOf(1), { failureCode: null });
    await looksIn(1);
    const written = await looksIn(2 * writingMs);
    expect({ waits, written }).toStrictEqual({ waits: 0, written: 2 });
  });

  it("keeps polling requests quietly after Show earlier requests", async () => {
    vi.useFakeTimers();
    const core = fakeCore();
    core.teammates.get = async () => {
      core.asked.push("get");
      return await Promise.resolve({
        ...profile,
        ...finn,
        rights: ["assign"],
        management: null,
      });
    };
    core.teammates.requests = async ({ cursor }) => {
      core.asked.push("requests");
      return await Promise.resolve(
        cursor === undefined
          ? { items: [requestOf(finn, 1)], next: "page-2" }
          : listOf([{ ...requestOf(finn, 2), state: "done" }])
      );
    };
    await open(core, `?item=${finn.teammateId}`);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(buttonsNamed("Show earlier requests")).toHaveLength(1);
    await press("Show earlier requests");
    expect(pageText()).toContain("Finn’s piece 2");
    core.asked.length = 0;

    // Two ticks compare page 1 with page 1, so nothing reloads while Finn is still writing.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * writingMs);
    });
    expect({
      requests: core.asked.filter((call) => call === "requests").length,
      get: core.asked.filter((call) => call === "get").length,
      list: core.asked.filter((call) => call === "list").length,
    }).toStrictEqual({
      requests: 2,
      get: 0,
      list: 0,
    });
  });

  it("reloads a Soul's page when polled work becomes forbidden or gone", async () => {
    vi.useFakeTimers();
    const core = fakeCore();
    core.change(idOf(1), { state: "writing" });
    core.change(idOf(2), { state: "done" });
    let failWith: "teammate.forbidden" | "teammate.not_found" | undefined;
    const baseGet = core.teammates.get;
    const baseThreads = core.teammates.threads;
    core.teammates.get = async (input) => {
      if (failWith === "teammate.forbidden") {
        core.asked.push("get");
        return await Promise.resolve({
          ...profile,
          rights: ["assign"],
          management: null,
        });
      }
      if (failWith === "teammate.not_found") {
        core.asked.push("get");
        throw teammateErrors.create("teammate.not_found");
      }
      return (await baseGet?.(input)) ?? profile;
    };
    core.teammates.threads = async (input) => {
      if (failWith !== undefined) {
        core.asked.push("threads");
        throw teammateErrors.create(failWith);
      }
      return (await baseThreads?.(input)) ?? listOf([]);
    };
    const { go } = await open(core, `?item=${teammateId}`);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    core.asked.length = 0;
    failWith = "teammate.forbidden";
    await act(async () => {
      await vi.advanceTimersByTimeAsync(writingMs);
    });
    expect(core.asked.filter((call) => call === "get")).toHaveLength(1);
    core.asked.length = 0;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * writingMs);
    });
    expect(core.asked.filter((call) => call === "threads")).toHaveLength(0);

    // Navigate back to a fresh Soul page and simulate it disappearing mid-poll.
    failWith = undefined;
    await go("");
    await go(`?item=${teammateId}`);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    core.asked.length = 0;
    failWith = "teammate.not_found";
    await act(async () => {
      await vi.advanceTimersByTimeAsync(writingMs);
    });
    expect(pageText()).toContain("This page is not here");
    core.asked.length = 0;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * writingMs);
    });
    expect(core.asked.filter((call) => call === "threads")).toHaveLength(0);
  });

  it("omits partial ready counts and Show all when more work waits, and reports an unreadable playbook", async () => {
    const core = fakeCore();
    core.failing.add("playbook");
    const six = [1, 2, 3, 4, 5, 6].map((n) => {
      const { to: contact, ...card } = draftOf(n, `Person${n}`);
      return { ...card, contact };
    });
    core.teammates.threads = async () =>
      await Promise.resolve({ items: six, next: "page-2" });
    await open(core, `?item=${teammateId}`);
    await until(() => {
      expect(pageText()).toContain("See all work");
    });
    expect(pageText()).toContain("Ready for you");
    expect(pageText()).not.toContain("6 replies are ready for you to check");
    expect(pageText()).not.toContain("Show all 6");
    expect(pageText()).toContain("How to work");
    expect(pageText()).toContain("This couldn’t be read just now.");

    core.failing.delete("playbook");
    await press("Try again");
    await until(() => {
      expect(pageText()).toContain("Be kind.");
    });
  });
});
