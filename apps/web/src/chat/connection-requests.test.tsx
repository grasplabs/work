// @vitest-environment happy-dom
import type {
  ChatConnectionRequest,
  ChatWaitsPart,
} from "@grasp-os/shared/chat";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useLayoutEffect, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { useAnswersPause } from "../answer-pause.tsx";
import { withSessionOn } from "../test-core.ts";
import { ConnectionRequests } from "./connection-requests.tsx";
import { useWaitingForYou } from "./waiting-for-you.tsx";

// The connections a chat's agent asked to use, as core sends them with
// the chat (`ChatWaitingKinds.connection`), and its decisions as the page
// reaches them over RPC, faked: the person grants or denies their own
// connection, naming only the request, each press named for the
// connection it decides; a refusal is said on the card. A card that moves up
// into the place of one decided holds its answers a moment.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const own: ChatConnectionRequest = {
  id: "request-1",
  connectionId: "connection-1",
  name: "Gmail",
  accountName: "sanne@acme.test",
  resource: null,
  actions: ["send"],
  binding: "sanne@acme.test",
  reason: "To send the invoice to Northwind.",
  requestedAt: "2026-11-17T10:00:00.000Z",
};

const other: ChatConnectionRequest = {
  ...own,
  id: "request-3",
  connectionId: "connection-3",
  name: "Outlook",
  accountName: "sanne@acme.test",
};

let root: Root | undefined;

/** What core sent of the chat's requests last, and who hears when it sends again. */
const sent: {
  requests: ChatWaitsPart<ChatConnectionRequest[]> | undefined;
  listeners: Set<() => void>;
} = { requests: undefined, listeners: new Set() };

/** Core sends `requests` with the chat, as its follow does. */
const send = (requests: ChatWaitsPart<ChatConnectionRequest[]>): void => {
  sent.requests = requests;
  for (const listener of sent.listeners) {
    listener();
  }
};

/** What core sent of the chat's requests last, as the page has it. */
const useSent = () =>
  useSyncExternalStore(
    (listener) => {
      sent.listeners.add(listener);
      return () => {
        sent.listeners.delete(listener);
      };
    },
    () => sent.requests
  );

/** The name a screen reader gives each button: its label, else its words. */
const buttonNames = (): string[] =>
  [...document.querySelectorAll("button")].map(
    (each) => each.getAttribute("aria-label") ?? each.textContent.trim()
  );

/**
 * Whether the button `label` is held, out of use, and what it is described
 * by while it is, as a screen reader hears it.
 */
const holding = (label: string): { held: boolean; said: string } => {
  const button = document.querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"]`
  );
  const said = (button?.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) =>
      id === "" ? "" : document.querySelector(`#${id}`)?.textContent
    )
    .join("");
  return {
    held:
      button !== null &&
      (button.disabled || button.getAttribute("aria-disabled") === "true"),
    said,
  };
};

/** Each button's name and whether it is held, at each commit to the page (`Probe`). */
const commits: { label: string; held: boolean }[][] = [];

/**
 * Notes the buttons as each commit of `requests` leaves them, before the
 * page is painted: drawn again with each, its prop changing.
 */
const Probe = ({ requests }: { requests: unknown }) => {
  useLayoutEffect(() => {
    if (requests !== undefined) {
      commits.push(
        buttonNames()
          .filter((label) =>
            /^(?:Cancel: |Allow (?:Gmail|Outlook),)/u.test(label)
          )
          .map((label) => ({ label, held: holding(label).held }))
      );
    }
  }, [requests]);
  return null;
};

/** Everything that waits under the chat's answer, the requests among it, and the probe. */
const Waiting = () => {
  const requests = useSent();
  const waiting = useWaitingForYou({
    chatId: "chat-1",
    onApproved: () => {
      // No packages here.
    },
    onConfirmed: () => {
      // No held writes here.
    },
    running: false,
    sourceNames: new Map(),
    waits:
      requests === undefined
        ? undefined
        : {
            at: 1,
            // Nothing else waits beside them.
            waiting:
              "found" in requests
                ? requests.found.map((item) => ({
                    kind: "connection" as const,
                    item,
                  }))
                : [],
            more: {},
            refused:
              "refused" in requests
                ? [{ kind: "connection", stop: requests.refused }]
                : [],
          },
  });
  return (
    <>
      {waiting}
      <Probe requests={requests} />
    </>
  );
};

/** The requests with the pause the chat's answers share. */
const Requests = () => {
  const requests = useSent();
  return (
    <ConnectionRequests
      chatId="chat-1"
      pause={useAnswersPause()}
      requests={requests}
      sourceNames={new Map()}
    />
  );
};

const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/**
 * The chat's connection requests, `asked` (or core's refusal of them), as
 * core sends them, against a core that refuses decisions when `refuse`
 * says so and sends what waits again once one is taken, unless `told` is
 * false (its notice lost). Every other call the page makes of its chats
 * is kept (`calls`): none should be. With `waiting`, everything that
 * waits under the answer shows, probed at each commit (`commits`). With
 * `answering`, core answers no decision before it settles.
 */
const shown = async (
  asked: ChatConnectionRequest[] | { code: string; message: string },
  refuse = false,
  {
    told = true,
    waiting = false,
    answering = Promise.resolve(),
  }: { told?: boolean; waiting?: boolean; answering?: Promise<unknown> } = {}
) => {
  const decided: string[] = [];
  const calls: string[] = [];
  const left = (): ChatWaitsPart<ChatConnectionRequest[]> =>
    Array.isArray(asked)
      ? {
          found: asked.filter(
            ({ id }) => !decided.some((each) => each.endsWith(id))
          ),
        }
      : { refused: asked };
  send(left());
  const decide = async (decision: string): Promise<void> => {
    await answering;
    if (refuse) {
      throw new Error("Someone decided meanwhile.");
    }
    decided.push(decision);
    if (told) {
      send(left());
    }
  };
  const session = {
    chats: new Proxy(
      {
        grantConnection: async (_chat: string, id: string): Promise<void> => {
          await decide(`grant ${id}`);
        },
        denyConnection: async (_chat: string, id: string): Promise<void> => {
          await decide(`deny ${id}`);
        },
        // Nothing else waits beside them: no held step or App write.
      },
      {
        get: (target, method): unknown => {
          if (!(method in target)) {
            calls.push(String(method));
          }
          return Reflect.get(target, method);
        },
      }
    ),
  };
  const core = { withSession: withSessionOn(session) };
  const router = createRouter({
    routeTree: createRootRoute({
      component: waiting ? Waiting : Requests,
    }),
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
  await act(async () => {
    for (const card of document.querySelectorAll("[data-slot=chat-card]")) {
      card
        .querySelector<HTMLButtonElement>("button[aria-expanded=false]")
        ?.click();
    }
    await Promise.resolve();
  });
  return { decided, calls };
};

/** Presses the button named `label`. */
const press = async (label: string): Promise<void> => {
  const button = [...document.querySelectorAll("button")].find(
    (each) =>
      (each.getAttribute("aria-label") ?? each.textContent.trim()) === label
  );
  if (button === undefined) {
    throw new TypeError(`No button ${label}`);
  }
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
  await settled();
};

/** Waits out the moment the answers hold after a decision moved the cards. */
const pastThePause = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    // Longer than the pause (answer-pause.tsx).
    setTimeout(() => {
      resolve(true);
    }, 1100);
    await promise;
  });
};

/** The pause, as it is said. */
const pauseSaid = "You can answer this in a moment.";

describe("the chat's connection requests", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    sent.requests = undefined;
    commits.length = 0;
    document.body.replaceChildren();
  });

  it("shows what core sent, reading nothing of the chat itself", async () => {
    const { calls } = await shown([own]);

    expect({
      shown: document.body.textContent.includes("Allow Gmail"),
      calls,
    }).toStrictEqual({ shown: true, calls: [] });
  });

  it("shows the account and limit with the action, and names the exact tools in Details", async () => {
    await shown([
      {
        ...own,
        resource: "Invoices",
        actions: ["GMAIL_SEND_EMAIL"],
        binding: "billing",
      },
    ]);
    const card = document.querySelector('[role="group"]');
    expect(card?.textContent).toContain("sanne@acme.test");
    expect(card?.textContent).toContain("Send email");
    expect(card?.textContent).toContain("Invoices");
    await press("Details: Gmail, sanne@acme.test");
    const details = card?.querySelector('[aria-label^="Details:"]');
    const id = details?.getAttribute("aria-controls") ?? "";
    const panel = document.querySelector(`#${CSS.escape(id)}`);
    expect(panel?.textContent).toContain("GMAIL_SEND_EMAIL");
    expect(panel?.textContent).toContain("billing");
  });

  it("says why core couldn't read the requests, in the page's words for its code", async () => {
    await shown({
      code: "permission.person_inactive",
      message: "You're no longer a member of this organization.",
    });

    expect({
      // The page's own words for the code, not core's.
      said: document.body.textContent.includes(
        "You no longer have access to Grasp."
      ),
      cards: document.querySelectorAll("button").length,
    }).toStrictEqual({ said: true, cards: 0 });
  });

  it("names each Allow and Cancel for the connection it decides, so two requests read apart", async () => {
    await shown([own, other]);

    expect({
      names: buttonNames().filter((label) => label.includes(", sanne@")),
    }).toStrictEqual({
      names: [
        "Allow Gmail, sanne@acme.test",
        "Cancel: Gmail, sanne@acme.test",
        "Details: Gmail, sanne@acme.test",
        "Copy: Gmail, sanne@acme.test",
        "Allow Outlook, sanne@acme.test",
        "Cancel: Outlook, sanne@acme.test",
        "Details: Outlook, sanne@acme.test",
        "Copy: Outlook, sanne@acme.test",
      ],
    });
  });

  it("distinguishes Details for two requests on one account", async () => {
    await shown([own, { ...own, id: "request-2", binding: "billing" }]);
    expect(
      buttonNames().filter((label) => label.startsWith("Details:"))
    ).toStrictEqual([
      "Details: Gmail, sanne@acme.test, 1 of 2",
      "Details: Gmail, sanne@acme.test, 2 of 2",
    ]);
  });

  it("grants the person's own connection, naming only the request, and the card goes", async () => {
    const { decided } = await shown([own, other]);
    const asked = document.body.textContent.includes(
      "Allow Outlook in this chat"
    );

    await press("Allow Outlook, sanne@acme.test");

    expect({
      asked,
      decided,
      left: document.body.textContent.includes("Allow Outlook"),
      kept: document.body.textContent.includes("Allow Gmail"),
    }).toStrictEqual({
      asked: true,
      decided: ["grant request-3"],
      left: false,
      kept: true,
    });
  });

  it("holds the answers of the request that moved into the place of one just granted, a moment", async () => {
    const { decided } = await shown([own, other]);
    await press("Allow Gmail, sanne@acme.test");
    const moved = holding("Allow Outlook, sanne@acme.test");
    // The second press of a double click, on what is now under the pointer.
    await press("Allow Outlook, sanne@acme.test");
    const pressedInThePause = [...decided];
    await pastThePause();
    await press("Allow Outlook, sanne@acme.test");

    expect({ moved, pressedInThePause, decided }).toStrictEqual({
      moved: { held: true, said: pauseSaid },
      pressedInThePause: ["grant request-1"],
      decided: ["grant request-1", "grant request-3"],
    });
  });

  it("takes a card decided here away at once, though core sends nothing more of it", async () => {
    const { decided } = await shown([own, other], false, { told: false });

    await press("Allow Gmail, sanne@acme.test");

    expect({
      decided,
      left: document.body.textContent.includes("Allow Gmail"),
      kept: document.body.textContent.includes("Allow Outlook"),
    }).toStrictEqual({
      decided: ["grant request-1"],
      left: false,
      kept: true,
    });
  });

  it("keeps every card decided here away once their answers land, two decided at once included", async () => {
    const answers = Promise.withResolvers<boolean>();
    const { decided } = await shown([own, other], false, {
      told: false,
      answering: answers.promise,
    });
    // Both pressed before core answers either.
    await press("Allow Gmail, sanne@acme.test");
    await press("Allow Outlook, sanne@acme.test");
    await act(async () => {
      answers.resolve(true);
      await Promise.resolve();
    });
    await settled();

    expect({
      decided: decided.toSorted(),
      left: ["Allow Gmail", "Allow Outlook"].filter((card) =>
        document.body.textContent.includes(card)
      ),
    }).toStrictEqual({
      decided: ["grant request-1", "grant request-3"],
      left: [],
    });
  });

  it("holds a request core sends anew from the commit that first draws it, and nothing for what it sends again unchanged", async () => {
    await shown([own], false, { waiting: true });
    await pastThePause();
    await act(async () => {
      send({ found: [own, other] });
      await Promise.resolve();
    });
    const drawn = commits.find((commit) =>
      commit.some(({ label }) => label === "Allow Outlook, sanne@acme.test")
    );
    await pastThePause();
    // The same two again, in a list of its own.
    await act(async () => {
      send({ found: [own, other] });
      await Promise.resolve();
    });
    expect({
      drawn: drawn?.every(({ held }) => held),
      again: holding("Allow Outlook, sanne@acme.test").held,
    }).toStrictEqual({ drawn: true, again: false });
  });

  it("denies the person's own connection", async () => {
    const { decided } = await shown([own]);

    await press("Cancel: Gmail, sanne@acme.test");

    expect(decided).toStrictEqual(["deny request-1"]);
  });

  it("says a grant core refused on the card, and keeps it", async () => {
    await shown([own], true);

    await press("Allow Gmail, sanne@acme.test");

    expect({
      said: document.body.textContent.includes("Someone decided meanwhile."),
      kept: document.body.textContent.includes("Allow Gmail"),
    }).toStrictEqual({ said: true, kept: true });
  });
});
