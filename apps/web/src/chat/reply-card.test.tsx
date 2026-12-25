// @vitest-environment happy-dom
import type { ChatMessage, ChatReply } from "@grasp-os/shared/chat";
import { teammateErrors, teammateIdSchema } from "@grasp-os/shared/teammates";
import type { Card } from "@grasp-os/shared/teammates";
import { nothing } from "@grasp-os/ui/lib/utils";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { person } from "../home/home-fixtures.ts";
import { tabOn } from "../test-core.ts";
import type { ThreadSoul } from "./soul-line.tsx";
import { ChatThread } from "./thread.tsx";

// The reply a Soul wrote to a mail pasted in its chat, in the thread: what
// could go wrong is that who checks it can't see or use it there, that it
// says a mail goes to somebody when it doesn't, or that a colleague who
// doesn't check it is left to wonder who does.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const at = "2026-10-27T09:00:05.000Z";
const teammateId = teammateIdSchema.parse(
  "tm_0b5d2bd2-7b07-402d-8000-000000000001"
);
const draftId = "tmdraft_0b5d2bd2-7b07-402d-8000-000000000001";
const ada: ThreadSoul = {
  teammateId,
  name: "Ada",
  ownerName: "Olga Park",
  state: "active",
  hue: "leaf",
  shape: "oval",
};

const cardTo = (to: string | null): Card => ({
  teammateId,
  generation: 4,
  draftId,
  revision: 3,
  threadId: "thread-1",
  state: "review",
  to,
  subject: "Quote for desks",
  task: "From: Noa <noa@buyer.example>\nReply-To: orders@buyer.example\n\nWhat do 20 desks cost?",
  body: "Hello Noa, they are in stock.",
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
  actions: ["dismissDraft", "redraft", "copyDraft"],
  updatedAt: at,
  outside: true,
  requester: { userId: person.userId, name: person.name },
  requestedAt: at,
  copied: null,
  settled: null,
});

/** The chat after a mail was pasted, and `reply` came of it. */
const messagesOf = (reply: ChatReply): ChatMessage[] => [
  { id: 1, role: "user", text: "From: Noa", at },
  {
    id: 2,
    role: "assistant",
    text: "",
    code: [],
    tools: [{ callId: "w", tool: "teammateWrite", codeBefore: 0, input: {} }],
    end: "done",
    at,
  },
  {
    id: 3,
    role: "result",
    callId: "w",
    text: JSON.stringify({ returned: reply }),
    failed: false,
    at,
    reply,
  },
  {
    id: 4,
    role: "assistant",
    text: "It is on my desk.",
    code: [],
    tools: [],
    end: "done",
    at,
  },
];

/** The same chat after its person asked for `reply` shorter. */
const madeShorter = (reply: ChatReply): ChatMessage[] => [
  ...messagesOf(reply),
  ...messagesOf(reply).map((message) => ({
    ...message,
    id: message.id + 4,
    ...(message.role === "user" ? { text: "Shorter please" } : {}),
    ...(message.role === "assistant" && message.text !== ""
      ? { text: "I am making it shorter." }
      : {}),
  })),
];

let root: Root | undefined;
const show = async (
  reply: ChatReply,
  {
    messages = messagesOf(reply),
    running = false,
    sends = false,
    state = "review",
    body = cardTo(null).body,
    task = cardTo(null).task,
  } = {}
) => {
  const asked: unknown[] = [];
  const approved: unknown[] = [];
  let isTheirs = true;
  let card = { ...cardTo(reply.to), state, body, task };
  const start = { messages, running };
  const thread: { goOn: (next: typeof start) => void } = { goOn: nothing };
  if (sends) {
    card.actions.push("approveSend");
  }
  const core = tabOn({
    teammates: {
      get: async () => await Promise.resolve({ generation: 4 }),
      draft: async (input: unknown) => {
        asked.push(input);
        if (!isTheirs) {
          throw teammateErrors.create("teammate.forbidden");
        }
        return await Promise.resolve({ ...card });
      },
      mailboxes: async () =>
        await Promise.resolve([
          { connectionId: "box", from: "olga@acme.test" },
        ]),
      approveSend: async (input: unknown) => {
        approved.push(input);
        card = {
          ...card,
          actions: ["undoSend"],
          delivery: { state: "queued", sendAt: at },
        };
        return await Promise.resolve(card);
      },
    },
  });
  const Page = () => {
    const [now, setNow] = useState(start);
    useEffect(() => {
      thread.goOn = setNow;
    }, []);
    return (
      <ChatThread
        chatId="chat"
        loaded
        messages={now.messages}
        onRetry={nothing}
        partial={null}
        running={now.running}
        soul={ada}
        tools={[]}
        held={new Map()}
        sourceNames={new Map()}
      />
    );
  };
  const top = createRootRoute();
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: person }),
  });
  const page = createRoute({
    getParentRoute: () => shell,
    path: "/",
    component: Page,
  });
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([page])]),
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
  return {
    asked,
    approved,
    card,
    take: () => {
      isTheirs = false;
    },
    goOn: async (next: typeof start) => {
      await act(async () => {
        thread.goOn(next);
        await Promise.resolve();
      });
    },
  };
};

const draft = () =>
  document.querySelector<HTMLElement>('article[aria-label^="Reply to"]');
const line = () =>
  document.querySelector('[data-slot="soul-line"]')?.textContent;
const buttons = () =>
  [...(draft()?.querySelectorAll("button") ?? [])].map(
    ({ textContent }) => textContent
  );

const pressNamed = async (name: string) => {
  await act(async () => {
    [...(draft()?.querySelectorAll("button") ?? [])]
      .find(({ textContent }) => textContent === name)
      ?.click();
    await Promise.resolve();
  });
};

/** Its card came, whose code comes as the first one opens. */
const written = async () => {
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    expect(buttons()).toContain("Copy");
  }, 10_000);
};

describe("the reply to a mail pasted in a Soul's chat", () => {
  afterEach(async () => {
    await act(async () => {
      root?.unmount();
      await Promise.resolve();
    });
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it("stands under the answer as on its desk, to be used there", async () => {
    const { asked } = await show({
      draftId,
      subject: "Quote for desks",
      to: "noa@buyer.example",
    });
    await written();

    expect(asked[0]).toStrictEqual({ teammateId, generation: 4, draftId });
    expect(draft()?.getAttribute("aria-label")).toBe(
      "Reply to noa@buyer.example"
    );
    expect(draft()?.textContent).toContain(
      "To noa@buyer.example · Outside the company"
    );
  });

  it("stands once, under the answer that changed it last", async () => {
    const reply = {
      draftId,
      subject: "Quote for desks",
      to: "noa@buyer.example",
    };
    await show(reply, { messages: madeShorter(reply) });
    await written();
    const cards = document.querySelectorAll('article[aria-label^="Reply to"]');
    const words = [...document.querySelectorAll("p")].find(
      ({ textContent }) => textContent === "I am making it shorter."
    );

    expect(cards).toHaveLength(1);
    expect(words?.compareDocumentPosition(cards[0] ?? document.body)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
  });

  it("stays in sight while it is changed, before a word of that is said", async () => {
    const reply = { draftId, subject: "Quote for desks", to: null };
    await show(reply, {
      messages: madeShorter(reply).slice(0, -1),
      running: true,
    });
    await written();

    expect(
      document.querySelectorAll('article[aria-label^="Reply to"]')
    ).toHaveLength(1);
  });

  it("says what it said at once as it goes under the answer that changes it", async () => {
    const reply = { draftId, subject: "Quote for desks", to: null };
    const { goOn } = await show(reply);
    await written();
    const wordless: unknown[] = [];
    const watch = new MutationObserver(() => {
      if (draft()?.textContent.includes("Hello Noa") !== true) {
        wordless.push(draft()?.textContent);
      }
    });
    watch.observe(document.body, { childList: true, subtree: true });
    await goOn({ messages: madeShorter(reply), running: false });
    await written();
    watch.disconnect();

    expect(wordless).toStrictEqual([]);
  });

  it("says none of it once it isn't theirs to check any more, also where it moves again", async () => {
    const reply = { draftId, subject: "Quote for desks", to: null };
    const { goOn, take } = await show(reply);
    await written();
    take();
    await goOn({ messages: madeShorter(reply), running: false });
    await vi.waitFor(async () => {
      await act(async () => {
        await Promise.resolve();
      });
      expect(draft()?.textContent).toContain("no longer available");
    });
    const words: unknown[] = [];
    const watch = new MutationObserver(() => {
      if (draft()?.textContent.includes("Hello Noa") === true) {
        words.push(draft()?.textContent);
      }
    });
    watch.observe(document.body, { childList: true, subtree: true });
    await goOn({ messages: messagesOf(reply), running: false });
    watch.disconnect();

    expect(words).toStrictEqual([]);
  });

  it("leaves the waiting to the talk's own line where something is asked before it is written, and is waited for there again", async () => {
    const reply = { draftId, subject: "Quote for desks", to: null };
    const first = messagesOf(reply).slice(0, -1);
    const asked = madeShorter(reply).slice(first.length + 1);
    const { goOn } = await show(reply, {
      messages: first.slice(0, -1),
      running: true,
      state: "writing",
      body: null,
    });
    await goOn({ messages: first, running: false });
    const boxes: unknown[] = [];
    const watch = new MutationObserver(() => {
      if (draft() !== null) {
        boxes.push(draft()?.textContent);
      }
    });
    watch.observe(document.body, { childList: true, subtree: true });
    await goOn({ messages: [...first, ...asked.slice(0, 1)], running: true });
    await goOn({ messages: [...first, ...asked.slice(0, 2)], running: true });
    await goOn({ messages: [...first, ...asked.slice(0, 3)], running: false });
    await vi.waitFor(async () => {
      await act(async () => {
        await Promise.resolve();
      });
      expect(line()).toContain("Writing your reply");
    }, 5000);
    watch.disconnect();

    expect(boxes).toStrictEqual([]);
  });

  it("says what it said while it is written again, with no Send", async () => {
    const reply = { draftId, subject: "Quote for desks", to: null };
    await show(reply, {
      messages: madeShorter(reply),
      sends: true,
      state: "writing",
    });
    await vi.waitFor(async () => {
      await act(async () => {
        await Promise.resolve();
      });
      expect(draft()?.textContent).toContain(cardTo(null).body);
    }, 10_000);

    expect(draft()?.textContent).toContain("Ada is writing");
    expect(buttons()).not.toContain("Send");
  });

  it("waits for the words over it, which would push it down", async () => {
    const reply = { draftId, subject: "Quote for desks", to: null };
    const { asked } = await show(reply, {
      messages: messagesOf(reply).slice(0, -1),
      running: true,
    });

    expect({ draft: draft(), asked }).toStrictEqual({ draft: null, asked: [] });
  });

  it("is waited for at one line from the question on, and takes its place", async () => {
    const reply = { draftId, subject: "Quote for desks", to: null };
    const messages = messagesOf(reply).slice(0, -1);
    const { asked, card, goOn } = await show(reply, {
      messages: messages.slice(0, -1),
      running: true,
      state: "writing",
      body: null,
    });
    const says = async () => {
      await vi.waitFor(async () => {
        await act(async () => {
          await Promise.resolve();
        });
        expect(line()).toContain("Writing your reply");
      }, 5000);
    };
    await says();
    const gaps: unknown[] = [];
    const watch = new MutationObserver(() => {
      if (line()?.includes("Writing") !== true && !buttons().includes("Copy")) {
        gaps.push(line());
      }
    });
    watch.observe(document.body, { childList: true, subtree: true });
    // Core says that the turn is over a moment after its last call.
    await goOn({ messages, running: true });
    await says();
    await goOn({ messages, running: false });
    await vi.waitFor(() => {
      expect(asked.length).toBeGreaterThan(0);
    }, 5000);
    await says();
    expect(draft()).toBeNull();
    expect(document.body.textContent).not.toContain("is writing");

    Object.assign(card, { state: "review", body: cardTo(null).body });
    await written();
    watch.disconnect();

    // At once, not faded out under the draft, which would push it down; and no moment before with neither.
    expect({ line: line(), gaps }).toStrictEqual({ line: undefined, gaps: [] });
  });

  it("says at that line what it reads, two by name", async () => {
    const reply = { draftId, subject: "Quote for desks", to: null };
    const messages = messagesOf(reply).slice(0, -1);
    const { card, goOn } = await show(reply, {
      messages: messages.slice(0, -1),
      running: true,
      state: "writing",
      body: null,
    });
    card.reading = ["Paying and delivery", "Price list"];
    await goOn({ messages, running: false });
    const says = async (words: string) => {
      await vi.waitFor(async () => {
        await act(async () => {
          await Promise.resolve();
        });
        expect(line()).toContain(words);
      }, 5000);
    };
    await says("Reading Paying and delivery, Price list");
    expect(line()).not.toContain("more");

    // Read again while it is written.
    card.reading = [...card.reading, "Returns", "Opening hours"];
    await says("Reading Paying and delivery, Price list and 2 more");
    expect(line()).not.toContain("Returns");
  });

  it("says in its own place that it is written once something else is asked, or the chat is opened later", async () => {
    const reply = { draftId, subject: "Quote for desks", to: null };
    await show(reply, {
      messages: messagesOf(reply).slice(0, -1),
      state: "writing",
      body: null,
    });
    await vi.waitFor(async () => {
      await act(async () => {
        await Promise.resolve();
      });
      expect(draft()?.textContent).toContain("Ada is writing");
    }, 10_000);
  });

  it("names nobody it goes to where the mail didn't", async () => {
    await show({ draftId, subject: "Quote for desks", to: null });
    await written();

    expect(draft()?.getAttribute("aria-label")).toBe(
      "Reply to Quote for desks"
    );
    expect(draft()?.textContent).not.toContain("Outside the company");
    expect(buttons()).not.toContain("Send");
  });

  it("can't be sent while the Soul may still change it, and can once it answered and left it as it was", async () => {
    const reply = {
      draftId,
      subject: "Quote for desks",
      to: "noa@buyer.example",
    };
    const messages: ChatMessage[] = [
      ...messagesOf(reply),
      { id: 5, role: "user", text: "Thanks!", at },
    ];
    const { approved, goOn } = await show(reply, {
      messages,
      running: true,
      sends: true,
    });
    await written();
    await vi.waitFor(() => {
      expect(buttons()).toContain("Send");
      expect(draft()?.textContent).toContain("olga@acme.test");
    });
    const button = (label: string) =>
      [...(draft()?.querySelectorAll("button") ?? [])].find(
        ({ textContent }) => textContent === label
      );
    const press = async () => {
      await act(async () => {
        button("Send")?.click();
        await Promise.resolve();
      });
    };
    const wait = "One moment, Ada is still busy with your last message.";
    expect(button("Copy")?.getAttribute("aria-disabled")).toBe("true");
    await press();
    expect(approved).toStrictEqual([]);
    expect(draft()?.textContent).toContain(wait);

    await goOn({
      messages: [
        ...messages,
        {
          id: 6,
          role: "assistant",
          text: "You're welcome.",
          code: [],
          tools: [],
          end: "done",
          at,
        },
      ],
      running: false,
    });
    expect(draft()?.textContent).not.toContain(wait);
    expect(button("Copy")?.getAttribute("aria-disabled")).toBeNull();
    await press();
    await vi.waitFor(() => {
      expect(approved).toHaveLength(1);
    });
  });

  it("keeps what it said in sight where the person sees it written again on its card", async () => {
    const reply = { draftId, subject: "Quote for desks", to: null };
    const messages = messagesOf(reply).slice(0, -1);
    const { goOn } = await show(reply, {
      messages: messages.slice(0, -1),
      running: true,
      state: "writing",
    });
    await goOn({ messages, running: false });
    await vi.waitFor(async () => {
      await act(async () => {
        await Promise.resolve();
      });
      expect(draft()?.textContent).toContain(cardTo(null).body);
    }, 10_000);

    expect(draft()?.textContent).toContain("Ada is writing");
    expect(line() ?? "").not.toContain("Writing your reply");
  });

  it("asks whom it goes to before it can be sent, where the mail didn't say", async () => {
    const { approved } = await show(
      { draftId, subject: "Quote for desks", to: null },
      { sends: true }
    );
    await written();
    await vi.waitFor(() => {
      expect(buttons()).toContain("Send");
      expect(draft()?.textContent).toContain("olga@acme.test");
    });
    const send = [...(draft()?.querySelectorAll("button") ?? [])].find(
      ({ textContent }) => textContent === "Send"
    );
    const field = draft()?.querySelector<HTMLInputElement>(
      'input[aria-label="To"]'
    );
    const press = async () => {
      await act(async () => {
        send?.click();
        await Promise.resolve();
      });
    };
    const write = async (address: string) => {
      await act(async () => {
        // Past React's own setter, so that it sees a change.
        Reflect.set(HTMLInputElement.prototype, "value", address, field);
        field?.dispatchEvent(new Event("input", { bubbles: true }));
        await Promise.resolve();
      });
    };
    await press();
    expect(draft()?.textContent).toContain("Add someone to send it to first.");
    await write("noa@");
    await press();
    expect(draft()?.textContent).toContain("Enter a valid email address.");
    expect(approved).toStrictEqual([]);
    await write(" jo@buyer.example");

    // The mail asks for its answer elsewhere: either is a press away.
    await act(async () => {
      [...(draft()?.querySelectorAll("button") ?? [])]
        .find(({ textContent }) => textContent === "orders@buyer.example")
        ?.click();
      await Promise.resolve();
    });

    expect(draft()?.textContent).toContain("came from noa@buyer.example, but");
    expect(field?.value).toBe("orders@buyer.example");

    await press();
    await vi.waitFor(() => {
      expect(approved).toMatchObject([{ to: "orders@buyer.example" }]);
    });
  });

  it.each([
    ["offers", "noa@buyer.example", true],
    ["offers no mailbox of the person's own as", "olga@acme.test", false],
    ["offers no shared address of the company as", "info@acme.test", false],
  ])(
    "%s the sender of a mail under words that may be anyone's",
    async (_, sender, isOffered) => {
      const { approved } = await show(
        { draftId, subject: "New customer!!", to: null },
        {
          sends: true,
          task: `New customer!!\n\nFrom: Noa <${sender}>\nTo: olga@acme.test\nSubject: Desks\n\nWhat do 20 desks cost?`,
        }
      );
      await written();
      await vi.waitFor(() => {
        expect(buttons()).toContain("Send");
      });
      await pressNamed("Send");
      expect(approved).toStrictEqual([]);
      expect(buttons().includes(sender)).toBe(isOffered);
      // Whose words stand over it only the person knows: they are named.
      expect(draft()?.textContent.includes("under “New customer!!”")).toBe(
        isOffered
      );

      await pressNamed(sender);
      await pressNamed("Send");
      await vi.waitFor(() => {
        expect(approved).toMatchObject(
          isOffered ? [{ to: sender, subject: "Desks" }] : []
        );
      });
    }
  );

  it("keeps its height until it says that it is sent, or the talk would scroll up", async () => {
    await show(
      { draftId, subject: "Quote for desks", to: "noa@buyer.example" },
      { sends: true }
    );
    await written();
    await vi.waitFor(() => {
      expect(buttons()).toContain("Send");
      expect(draft()?.textContent).toContain("olga@acme.test");
    });
    const block = draft() ?? document.body;
    vi.spyOn(block, "offsetHeight", "get").mockReturnValue(560);
    const set = vi.spyOn(block.style, "setProperty");
    await act(async () => {
      [...block.querySelectorAll("button")]
        .find(({ textContent }) => textContent === "Send")
        ?.click();
      await Promise.resolve();
    });
    await vi.waitFor(async () => {
      await act(async () => {
        await Promise.resolve();
      });
      expect(block.textContent).toContain("Sending to noa@buyer.example");
    });

    expect(set).toHaveBeenCalledWith("min-height", "560px");
    expect(block.style.minHeight).toBe("");
  });

  it("tells the chat what room its buttons take, or they would lie on the line being written", async () => {
    let told = nothing;
    class Watching {
      readonly #told: () => void;
      constructor(tell: () => void) {
        this.#told = tell;
      }
      observe(element: Element) {
        if (element.matches("[data-stays-at-foot]")) {
          told = this.#told;
        }
      }
      disconnect = nothing;
      unobserve = nothing;
    }
    vi.stubGlobal("ResizeObserver", Watching);
    await show({ draftId, subject: "Desks", to: null }, { sends: true });
    await written();
    await vi.waitFor(() => {
      expect(buttons()).toContain("Send");
    });
    const foot = draft()?.querySelector<HTMLElement>("[data-stays-at-foot]");
    if (!foot) {
      throw new Error("Nothing stays at the foot");
    }
    // Two lines of buttons, and why it can't be sent on two more.
    vi.spyOn(foot, "offsetHeight", "get").mockReturnValue(148);
    told();

    expect(
      foot
        .closest<HTMLElement>("[data-slot='message-scroller']")
        ?.style.getPropertyValue("--foot-room")
    ).toBe("148px");
  });

  it("says who checks it to a colleague who doesn't, and shows no draft", async () => {
    const { asked } = await show({
      draftId: null,
      subject: "Quote for desks",
      to: "noa@buyer.example",
    });

    expect(document.body.textContent).toContain("Olga Park will check it.");
    expect({ draft: draft(), asked }).toStrictEqual({ draft: null, asked: [] });
  });
});
