// @vitest-environment happy-dom
import {
  composioConsentText,
  composioKeyConsentText,
  connectionErrors,
} from "@grasp-os/shared/connect";
import type { ListedConnection } from "@grasp-os/shared/connect";
import type { Identity } from "@grasp-os/shared/rpc";
import { syncErrors } from "@grasp-os/shared/sync";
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
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  followErasingMs,
  useConnectionAudiences,
} from "./connection-audience.tsx";
import {
  AccountActions,
  choosesAudience,
  ConnectionsAccess,
} from "./connection-list.tsx";
import type { Integration } from "./integrations.ts";

// What an app's page says of each connection besides its account row:
// the disconnect dialog of a person's connection says what the Brain kept
// from it is erased whenever core says the connection may hold some
// (`keepsReads`), and says nothing of the Brain for one that never can.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** The access cards, with the audiences read once as the app's page reads them. */
const Access = ({
  identity,
  integration,
}: {
  identity: Identity;
  integration: Integration;
}) => {
  const audiences = useConnectionAudiences(
    integration.connections.some((each) => choosesAudience(each, identity))
  );
  return (
    <ConnectionsAccess
      audiences={audiences}
      held={undefined}
      identity={identity}
      integration={integration}
    />
  );
};

const person: Identity = {
  userId: "u1",
  email: "ada@example.com",
  name: "Ada",
  role: "user",
  teams: [],
  staff: false,
  expiresAt: "2026-12-31T00:00:00.000Z",
};

const connection = (change: Partial<ListedConnection>): ListedConnection => ({
  id: "c1",
  source: "composio",
  provider: "notes",
  name: "notes",
  scope: "personal",
  status: "active",
  ownerUserId: "u1",
  connectedBy: "u1",
  connectedByName: "Ada",
  accountName: null,
  createdAt: "2026-10-22T08:00:00.000Z",
  ...change,
});

const integrationOf = (connections: ListedConnection[]): Integration => ({
  key: "composio:notes",
  source: "composio",
  id: "notes",
  name: "Notes",
  categories: [],
  group: "Other",
  description: null,
  auth: undefined,
  logo: null,
  toolCount: undefined,
  offered: true,
  listed: true,
  connections,
});

let root: Root | undefined;

/** The page showing the one connection `shown`, of `integration`. */
const showing = async (
  shown: ListedConnection,
  integration: Integration = integrationOf([shown])
): Promise<void> => {
  const core = {
    withSession: async <T,>(action: (session: unknown) => Promise<T>) =>
      await action({}),
  };
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <AccountActions
          connection={shown}
          identity={person}
          integration={integration}
        />
        <Access identity={person} integration={integration} />
      </>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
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
};

/** The text of the disconnect dialog of the one connection `shown`. */
const disconnectDialog = async (shown: ListedConnection): Promise<string> => {
  await showing(shown);
  const trigger = [...document.querySelectorAll("button")].find(
    (button) => button.textContent === "Disconnect"
  );
  await act(async () => {
    trigger?.click();
    await Promise.resolve();
  });
  return document.querySelector('[role="alertdialog"]')?.textContent ?? "";
};

const erased = "Everything the Brain kept from it is erased for good.";

describe("disconnecting a connection", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("says what the Brain kept from it is erased when it may hold some, and nothing of the Brain when it can't", async () => {
    const mayHold = await disconnectDialog(connection({ keepsReads: true }));
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    const never = await disconnectDialog(connection({}));

    expect({
      mayHold: mayHold.includes(erased),
      never: never.includes(erased),
      opened: never.includes("Disconnect Notes?"),
    }).toStrictEqual({ mayHold: true, never: false, opened: true });
  });
});

/** What the page says of the person's own expired native connection to `provider`, its entry not listed to them. */
const saidOf = async (provider: string, suite: boolean): Promise<string> => {
  const expired = connection({
    source: "native",
    provider,
    name: provider,
    status: "needs_reauth",
    ...(suite && { suite: true }),
  });
  // As the page makes an integration of a connection the catalog doesn't
  // list to this person: an entry an admin hid is listed to admins alone.
  await showing(expired, {
    ...integrationOf([expired]),
    key: `native:${provider}`,
    source: "native",
    id: provider,
    offered: false,
    listed: false,
  });
  const said = document.querySelector('[role="alert"]')?.textContent ?? "";
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
  return said;
};

describe("a connection whose access ran out", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("asks for an admin to offer a suite's again where the organization hid it, and says another native one waits for someone who manages connections", async () => {
    expect({
      hiddenSuite: await saidOf("google", true),
      adminConnection: await saidOf("google-directory", false),
    }).toStrictEqual({
      hiddenSuite:
        "Its access ran out. An admin must offer this connector again before it can be reconnected.",
      adminConnection:
        "Its access ran out, and someone who manages connections has to connect it again.",
    });
  });

  it("tells the owner of one at an address of the company's own to disconnect it and connect the app again, never to wait for an admin", async () => {
    const expired = connection({
      source: "native",
      provider: "books",
      name: "books",
      status: "needs_reauth",
      accountName: "books-1",
    });
    await showing(expired, {
      ...integrationOf([expired]),
      key: "native:books",
      source: "native",
      id: "books",
      name: "Books",
      auth: "key",
      hosts: [{ template: "{company}.books.test", under: "books.test" }],
    });
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      "Its access ran out. Disconnect it, then connect the app again."
    );
  });

  it("tells a member looking at the company's one at an address of its own that someone who manages connections connects it again, as the page says an admin does", async () => {
    const expired = connection({
      source: "native",
      provider: "books",
      name: "books",
      status: "needs_reauth",
      accountName: "books-1",
      scope: "shared",
      ownerUserId: null,
    });
    await showing(expired, {
      ...integrationOf([expired]),
      key: "native:books",
      source: "native",
      id: "books",
      name: "Books",
      auth: "key",
      hosts: [{ template: "{company}.books.test", under: "books.test" }],
    });
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      "Its access ran out, and someone who manages connections has to connect it again."
    );
  });
});

const quoted = async (
  composioAuth?: ListedConnection["composioAuth"]
): Promise<string[]> => {
  await showing(connection(composioAuth === undefined ? {} : { composioAuth }));
  // The consent is folded under who gave it: opened to read it.
  const fold = [...document.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("consented to this before connecting it")
  );
  await act(async () => {
    fold?.click();
    await Promise.resolve();
  });
  const quotes = [...document.querySelectorAll("blockquote")].map(
    (quote) => quote.textContent ?? ""
  );
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
  return quotes;
};

describe("a Composio connection's consent", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("quotes the consent for how it was made, and none where that wasn't recorded", async () => {
    expect({
      key: await quoted("key"),
      managed: await quoted("managed"),
      unrecorded: await quoted(),
    }).toStrictEqual({
      key: [composioKeyConsentText],
      managed: [composioConsentText],
      unrecorded: [],
    });
  });
});

/** An admin of the company. */
const admin: Identity = { ...person, role: "admin" };

/** A shared connection to Notes, connected by an admin. */
const shared = connection({ scope: "shared", ownerUserId: null });

/** What the page asked of core, by method, and its arguments. */
type Asked = [string, ...unknown[]][];

/**
 * Shows the shared connection `shown` to an admin, with core answering
 * its audience (`audience`) and the company's teams, and records what
 * the page asks it to change.
 */
/** What the fake core holds of the connection: its audience, and whether it is being erased. */
interface Held {
  audience: { kind: string; teamId?: string };
  erasing: boolean;
  /** Core refuses to list the audiences, as when it is out of reach. */
  refusingReads?: boolean;
  /** Core answers a list of the audiences only once this settles. */
  answerOnce?: Promise<boolean>;
}

/** How often the page read the audiences and the teams of core. */
interface Reads {
  audiences: number;
  teams: number;
}

/** What core refuses, as when the Brain is out of reach. */
type Refusing = "erase" | "change" | undefined;

/** The refusal's words, as core gives them. */
const refusal = "The Brain is out of reach.";

const asAdmin = async (
  shown: ListedConnection,
  audience?: { kind: string; teamId?: string },
  /** What core holds, which a test changes as the clock would. */
  holding?: Held,
  {
    others = [],
    refusing,
    reads = { audiences: 0, teams: 0 },
  }: {
    /** More shared connections of the same integration, each with no audience. */
    others?: ListedConnection[];
    refusing?: Refusing;
    /** Counted as the page reads. */
    reads?: Reads;
  } = {}
): Promise<Asked> => {
  const held = holding ?? {
    audience: audience ?? { kind: "nobody" },
    erasing: false,
  };
  const asked: Asked = [];
  const session = {
    connections: {
      // As core lists them: one with an audience or being erased.
      audiences: async () => {
        reads.audiences += 1;
        // As core answers: what it held when the read was asked, however
        // long the answer takes to arrive.
        const { audience: heldAudience, erasing } = held;
        await held.answerOnce;
        if (held.refusingReads === true) {
          await Promise.resolve();
          throw new Error(refusal);
        }
        return await Promise.resolve(
          heldAudience.kind === "nobody" && !erasing
            ? []
            : [
                {
                  connectionId: shown.id,
                  audience: heldAudience,
                  erasing,
                  changedBy: heldAudience.kind === "nobody" ? null : "u2",
                  changedAt:
                    heldAudience.kind === "nobody"
                      ? null
                      : "2026-11-17T08:00:00.000Z",
                },
              ]
        );
      },
      setAudience: async (...given: unknown[]) => {
        asked.push(["setAudience", ...given]);
        if (refusing === "change") {
          await Promise.resolve();
          throw new Error(refusal);
        }
        const [, next, from, acknowledged] = given;
        // As core: only from the audience held now.
        if (JSON.stringify(from) !== JSON.stringify(held.audience)) {
          await Promise.resolve();
          throw connectionErrors.create("connection.audience_changed");
        }
        // As core: opening it to anyone new only once confirmed.
        const opens =
          typeof next === "object" &&
          next !== null &&
          "kind" in next &&
          next.kind !== "nobody" &&
          held.audience.kind !== "everyone";
        if (opens && JSON.stringify(acknowledged) !== JSON.stringify(next)) {
          await Promise.resolve();
          throw syncErrors.create("sync.unacknowledged");
        }
        if (typeof next === "object" && next !== null && "kind" in next) {
          held.audience = {
            kind: String(next.kind),
            ...("teamId" in next ? { teamId: String(next.teamId) } : {}),
          };
        }
        await Promise.resolve();
      },
      // Notes syncs no picked places, as core answers for it.
      syncPlaces: async () => await Promise.resolve(null),
      // An erase takes the audience away and is under way until the
      // clock ends it.
      eraseBrainReads: async (...given: unknown[]) => {
        asked.push(["eraseBrainReads", ...given]);
        if (refusing === "erase") {
          await Promise.resolve();
          throw new Error(refusal);
        }
        held.audience = { kind: "nobody" };
        held.erasing = true;
        await Promise.resolve();
      },
    },
    organization: {
      teams: async () => {
        reads.teams += 1;
        return await Promise.resolve([{ id: "t1", name: "Sales" }]);
      },
    },
  };
  const core = {
    withSession: async <T,>(action: (given: unknown) => Promise<T>) =>
      await action(session),
  };
  const rootRoute = createRootRoute({
    component: () => (
      <Access
        identity={admin}
        integration={integrationOf([shown, ...others])}
      />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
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
  // Its audience and the teams, read as the card opens.
  await act(async () => {
    await Promise.resolve();
  });
  return asked;
};

/**
 * The card's choice of audience, a library Select: the value it
 * shows as chosen, and whether it may be changed; null when there is none.
 */
const audienceSelect = (): {
  value: string | undefined;
  disabled: boolean;
} | null => {
  const trigger =
    document.querySelector<HTMLButtonElement>('[role="combobox"]');
  if (trigger === null) {
    return null;
  }
  return {
    value: document.querySelector<HTMLInputElement>(
      '[data-slot="select-form-input"]'
    )?.value,
    disabled: trigger.disabled || Object.hasOwn(trigger.dataset, "disabled"),
  };
};

/** Chooses the option named `name` in the card's audience: opens it and picks it. */
const choose = async (name: string): Promise<void> => {
  const trigger = document.querySelector<HTMLElement>('[role="combobox"]');
  await act(async () => {
    trigger?.click();
    await Promise.resolve();
  });
  await act(async () => {
    await Promise.resolve();
  });
  const option = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((each) => each.textContent.trim() === name);
  await act(async () => {
    option?.click();
    await Promise.resolve();
  });
};

/**
 * Presses the button whose text starts with `text`, in the dialog when
 * there is one: an alert dialog's answer also holds its working and
 * failed words, to keep its width.
 */
const press = async (text: string): Promise<void> => {
  const button = [...document.querySelectorAll("button")].findLast((each) =>
    each.textContent.startsWith(text)
  );
  await act(async () => {
    button?.click();
    await Promise.resolve();
  });
};

/** The window comes back to the page, and what it reads again is answered. */
const returnToWindow = async (): Promise<void> => {
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await Promise.resolve();
  });
  await act(async () => {
    await Promise.resolve();
  });
};

/** The open dialog's text, or nothing. */
const dialogText = (): string =>
  document.querySelector('[role="alertdialog"]')?.textContent ?? "";

/** The card as shown now: its audience, whether it can be changed, and whether it says it is being erased. */
const card = () => {
  const select = audienceSelect();
  return {
    shown: select?.value,
    disabled: select?.disabled,
    says: document.body.textContent.includes(
      "What the Brain kept from Notes is being erased. You can choose who may use it again once that is done."
    ),
  };
};

/** Lets the page's (fake) clock run `ms`, and what it read meanwhile settle. */
const later = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

/** The tab hidden, or shown again, as the browser says it. */
const visibility = async (state: "hidden" | "visible"): Promise<void> => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: state,
  });
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
  });
};

describe("a shared connection's audience, for an admin", () => {
  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(document, "visibilityState");
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("asks before it opens to everyone, saying what was kept before is shown too, and changes nothing when cancelled", async () => {
    const asked = await asAdmin(shared);
    await choose("Everyone in the company");
    const asking = dialogText();
    await press("Cancel");
    const afterCancel = [...asked];
    await choose("Everyone in the company");
    await press("Open it to them");

    expect({
      asking: asking.includes(
        "Everyone in the company will be able to use Notes in their own chats, with everything it reaches, whatever their own permissions there, change things through it once they confirm each change, be given Apps that use it, and find in the Brain what came from it, including what was kept before. To open only part of it, connect an account that reaches only that part, or have each person connect their own. Choose a team if not everyone should have this."
      ),
      afterCancel,
      asked,
    }).toStrictEqual({
      asking: true,
      afterCancel: [],
      asked: [
        [
          "setAudience",
          "c1",
          { kind: "everyone" },
          { kind: "nobody" },
          { kind: "everyone" },
        ],
      ],
    });
  });

  it("names the team when it opens to one, closes to nobody without asking, and erases only once confirmed", async () => {
    // Core says the Brain holds some of it (`keepsReads`), so it may be
    // erased whatever its audience is now.
    const asked = await asAdmin(
      connection({ scope: "shared", ownerUserId: null, keepsReads: true }),
      { kind: "everyone" }
    );
    // Narrowing from everyone to a team shows it to fewer: no question.
    await choose("Team Sales");
    await choose("Nobody");
    await press("Erase what the Brain kept");
    const erasing = dialogText();
    await press("Erase for good");
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    const fromNobody = await asAdmin(shared);
    await choose("Team Sales");
    const toTeam = dialogText();

    expect({
      asked,
      erasing: erasing.includes("This can't be undone."),
      toTeam: toTeam.includes(
        "Everyone in Sales will be able to use Notes in their own chats, with everything it reaches, whatever their own permissions there, change things through it once they confirm each change, be given Apps that use it, and find in the Brain what came from it, including what was kept before. To open only part of it, connect an account that reaches only that part, or have each person connect their own."
      ),
      fromNobody,
    }).toStrictEqual({
      asked: [
        [
          "setAudience",
          "c1",
          { kind: "team", teamId: "t1" },
          { kind: "everyone" },
        ],
        [
          "setAudience",
          "c1",
          { kind: "nobody" },
          { kind: "team", teamId: "t1" },
        ],
        ["eraseBrainReads", "c1"],
      ],
      erasing: true,
      toTeam: true,
      fromNobody: [],
    });
  });

  it("shows nobody, refuses a choice and says so while an erasure is under way, follows it until it ends, and asks before opening it then", async () => {
    const held: Held = { audience: { kind: "everyone" }, erasing: false };
    const reads: Reads = { audiences: 0, teams: 0 };
    const kept = connection({
      scope: "shared",
      ownerUserId: null,
      keepsReads: true,
    });
    const asked = await asAdmin(kept, undefined, held, { reads });
    await press("Erase what the Brain kept");
    // The page's clock from here: the erase's read, and those after it.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await press("Erase for good");
    // Read again from core.
    await act(async () => {
      await Promise.resolve();
    });
    const whileErasing = card();
    // Still under way: read again, and still said.
    const readsBefore = reads.audiences;
    await later(followErasingMs);
    const stillErasing = {
      ...card(),
      readAgain: reads.audiences - readsBefore,
    };
    // Core ends the erasure; the card learns it without a reload or focus.
    held.erasing = false;
    await later(followErasingMs);
    const ended = card();
    // Nothing under way: nothing read on the clock any more.
    const readsEnded = reads.audiences;
    await later(followErasingMs * 3);
    const readAfterEnd = reads.audiences - readsEnded;
    vi.useRealTimers();
    await choose("Team Sales");

    expect({
      whileErasing,
      stillErasing,
      ended,
      readAfterEnd,
      asking: dialogText().includes(
        "Everyone in Sales will be able to use Notes in their own chats, with everything it reaches, whatever their own permissions there, change things through it once they confirm each change, be given Apps that use it, and find in the Brain what came from it, including what was kept before. To open only part of it, connect an account that reaches only that part, or have each person connect their own."
      ),
      asked,
    }).toStrictEqual({
      whileErasing: { shown: "nobody", disabled: true, says: true },
      stillErasing: {
        shown: "nobody",
        disabled: true,
        says: true,
        readAgain: 1,
      },
      ended: { shown: "nobody", disabled: false, says: false },
      readAfterEnd: 0,
      asking: true,
      // Erased; the team not chosen until confirmed.
      asked: [["eraseBrainReads", "c1"]],
    });
  });

  it("follows an erasure only while the tab is shown, stops after a refused read and says so, and reads again when the window comes back", async () => {
    const held: Held = { audience: { kind: "nobody" }, erasing: true };
    const reads: Reads = { audiences: 0, teams: 0 };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await asAdmin(
      connection({ scope: "shared", ownerUserId: null, keepsReads: true }),
      undefined,
      held,
      { reads }
    );
    // Hidden: nothing read on the clock, however long.
    await visibility("hidden");
    const hiddenFrom = reads.audiences;
    await later(followErasingMs * 5);
    const readWhileHidden = reads.audiences - hiddenFrom;
    // Shown again: followed again.
    await visibility("visible");
    const shownFrom = reads.audiences;
    await later(followErasingMs);
    const readOnceShown = reads.audiences - shownFrom;
    // Core refuses the next read: said, and not asked again on the clock.
    held.refusingReads = true;
    await later(followErasingMs);
    const refusedFrom = reads.audiences;
    await later(followErasingMs * 5);
    const readAfterRefusal = reads.audiences - refusedFrom;
    const refused = {
      ...card(),
      saysWhy: document.body.textContent.includes(refusal),
    };
    // The window comes back once core answers again: read, and followed on.
    held.refusingReads = false;
    await returnToWindow();
    const backFrom = reads.audiences;
    await later(followErasingMs);

    expect({
      readWhileHidden,
      readOnceShown,
      readAfterRefusal,
      refused,
      followedAgain: reads.audiences - backFrom,
      back: {
        ...card(),
        saysWhy: document.body.textContent.includes(refusal),
      },
    }).toStrictEqual({
      readWhileHidden: 0,
      readOnceShown: 1,
      readAfterRefusal: 0,
      refused: { shown: "nobody", disabled: true, says: true, saysWhy: true },
      followedAgain: 1,
      back: { shown: "nobody", disabled: true, says: true, saysWhy: false },
    });
  });

  it("keeps a refused erase's reason on the page after the audience is read again, and a refused change's too", async () => {
    const kept = connection({
      scope: "shared",
      ownerUserId: null,
      keepsReads: true,
    });
    await asAdmin(kept, { kind: "everyone" }, undefined, {
      refusing: "erase",
    });
    await press("Erase what the Brain kept");
    await press("Erase for good");
    await act(async () => {
      await Promise.resolve();
    });
    const afterErase = document.body.textContent.includes(refusal);
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await asAdmin(kept, { kind: "everyone" }, undefined, {
      refusing: "change",
    });
    await choose("Nobody");
    await act(async () => {
      await Promise.resolve();
    });

    expect({
      afterErase,
      afterChange: document.body.textContent.includes(refusal),
    }).toStrictEqual({ afterErase: true, afterChange: true });
  });

  it("reads the audiences and the teams once for all the shared connections shown, and once again after a change", async () => {
    const reads: Reads = { audiences: 0, teams: 0 };
    await asAdmin(shared, { kind: "everyone" }, undefined, {
      others: [
        connection({ id: "c2", scope: "shared", ownerUserId: null }),
        connection({ id: "c3", scope: "shared", ownerUserId: null }),
      ],
      reads,
    });
    const opened = { ...reads };
    // The first card's choice: narrowing, so no question.
    await choose("Nobody");
    await act(async () => {
      await Promise.resolve();
    });

    expect({ opened, changed: reads }).toStrictEqual({
      opened: { audiences: 1, teams: 1 },
      changed: { audiences: 2, teams: 1 },
    });
  });

  it("says the audience changed meanwhile when a choice was made from an old one, shows the one held now, and asks before opening it from there", async () => {
    const held: Held = { audience: { kind: "everyone" }, erasing: false };
    await asAdmin(shared, undefined, held);
    // Another admin closes it to nobody; this card still shows everyone.
    held.audience = { kind: "nobody" };
    // From everyone, a team narrows: no question, and core refuses it.
    await choose("Team Sales");
    await act(async () => {
      await Promise.resolve();
    });
    const after = {
      says: document.body.textContent.includes(
        "Who may use Notes was changed in the meantime. This is who may use it now: choose again if you still want to change it."
      ),
      shown: audienceSelect()?.value,
      held: held.audience,
    };
    await choose("Team Sales");

    expect({
      after,
      asking: dialogText().includes(
        "Everyone in Sales will be able to use Notes in their own chats, with everything it reaches, whatever their own permissions there, change things through it once they confirm each change, be given Apps that use it, and find in the Brain what came from it, including what was kept before. To open only part of it, connect an account that reaches only that part, or have each person connect their own."
      ),
    }).toStrictEqual({
      after: { says: true, shown: "nobody", held: { kind: "nobody" } },
      asking: true,
    });
  });

  it("reads the audience again when the window comes back, so an erasure that ended frees the choice", async () => {
    const held: Held = { audience: { kind: "nobody" }, erasing: true };
    await asAdmin(shared, undefined, held);
    const whileErasing = audienceSelect()?.disabled;
    held.erasing = false;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
    });

    expect({
      whileErasing,
      back: audienceSelect()?.disabled,
    }).toStrictEqual({ whileErasing: true, back: false });
  });

  it("refuses a widening confirmed after another admin changed the audience behind the open question", async () => {
    const held: Held = { audience: { kind: "nobody" }, erasing: false };
    const asked = await asAdmin(shared, undefined, held);
    await choose("Everyone in the company");
    const asking = dialogText() !== "";
    // Another admin opens it to Sales; the window comes back and the
    // card reads it again behind the question.
    held.audience = { kind: "team", teamId: "t1" };
    await returnToWindow();
    await press("Open it to them");
    await act(async () => {
      await Promise.resolve();
    });

    expect({
      asking,
      asked,
      held: held.audience,
      says: document.body.textContent.includes(
        "Who may use Notes was changed in the meantime."
      ),
    }).toStrictEqual({
      asking: true,
      asked: [
        [
          "setAudience",
          "c1",
          { kind: "everyone" },
          { kind: "nobody" },
          { kind: "everyone" },
        ],
      ],
      held: { kind: "team", teamId: "t1" },
      says: true,
    });
  });

  it("reads one at a time: a return or a change while a read is on its way starts the next only once it is in, and only one, and none once the page is gone", async () => {
    const held: Held = { audience: { kind: "everyone" }, erasing: false };
    const reads: Reads = { audiences: 0, teams: 0 };
    await asAdmin(shared, undefined, held, { reads });
    const before = reads.audiences;
    let answer = Promise.withResolvers<boolean>();
    held.answerOnce = answer.promise;
    await returnToWindow();
    // While the first is on its way: two returns and a change.
    await returnToWindow();
    await choose("Nobody");
    await returnToWindow();
    const whileOnItsWay = reads.audiences - before;
    held.audience = { kind: "team", teamId: "t1" };
    held.answerOnce = undefined;
    await act(async () => {
      answer.resolve(true);
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
    const afterIn = reads.audiences - before;
    const shown = audienceSelect()?.value;
    // Gone while one is on its way and another asked for: neither lands.
    answer = Promise.withResolvers<boolean>();
    held.answerOnce = answer.promise;
    await returnToWindow();
    await returnToWindow();
    const gone = reads.audiences;
    act(() => {
      root?.unmount();
    });
    root = undefined;
    await act(async () => {
      answer.resolve(true);
      await Promise.resolve();
    });

    expect({
      whileOnItsWay,
      afterIn,
      shown,
      readAfterGone: reads.audiences - gone,
    }).toStrictEqual({
      whileOnItsWay: 1,
      afterIn: 2,
      shown: "t1",
      readAfterGone: 0,
    });
  });

  it("keeps the card through a refused re-read, saying why, and is whole again on the next one, also when the first read was refused", async () => {
    const held: Held = { audience: { kind: "everyone" }, erasing: false };
    const reads: Reads = { audiences: 0, teams: 0 };
    await asAdmin(shared, undefined, held, { reads });
    held.refusingReads = true;
    await returnToWindow();
    const refused = {
      shown: audienceSelect()?.value,
      says: document.body.textContent.includes(refusal),
    };
    held.refusingReads = false;
    held.audience = { kind: "team", teamId: "t1" };
    await returnToWindow();
    const back = {
      shown: audienceSelect()?.value,
      says: document.body.textContent.includes(refusal),
      // After the refusal, a whole read: the teams too.
      teamsRead: reads.teams,
    };
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    const firstRefused: Held = {
      audience: { kind: "everyone" },
      erasing: false,
      refusingReads: true,
    };
    await asAdmin(shared, undefined, firstRefused);
    const opened = audienceSelect();
    firstRefused.refusingReads = false;
    await returnToWindow();

    expect({
      refused,
      back,
      opened,
      later: audienceSelect()?.value,
    }).toStrictEqual({
      refused: { shown: "everyone", says: true },
      back: { shown: "t1", says: false, teamsRead: 2 },
      opened: null,
      later: "everyone",
    });
  });

  it("says what the Brain kept is hidden, not erased, while the connection needs someone to sign in again", async () => {
    const hidden =
      "Nobody can find what the Brain kept from Notes until someone signs in again. None of it is erased.";
    await asAdmin({ ...shared, status: "needs_reauth" }, { kind: "everyone" });
    const waiting = document.body.textContent.includes(hidden);
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await asAdmin(shared, { kind: "everyone" });
    expect({
      waiting,
      active: document.body.textContent.includes(hidden),
    }).toStrictEqual({ waiting: true, active: false });
  });

  it("is never shown to someone who isn't an admin, nor on a person's own connection", async () => {
    await asAdmin(connection({}));
    const own = audienceSelect();
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    // The person, not an admin, on a shared connection.
    await disconnectDialog(shared);
    const member = audienceSelect();

    expect({ own, member }).toStrictEqual({ own: null, member: null });
  });
});
