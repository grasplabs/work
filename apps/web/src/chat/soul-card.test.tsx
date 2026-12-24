// @vitest-environment happy-dom
import type { ChatMessage, ChatSoul } from "@grasp-os/shared/chat";
import { teammateIdSchema } from "@grasp-os/shared/teammates";
import type { SoulMade, SoulYes } from "@grasp-os/shared/teammates";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { lookFrom } from "../teammates/look.ts";
import { ChatThread } from "./thread.tsx";

// A Soul the agent proposes, as a card in the chat's thread: all of it is
// there to read before the yes, the yes names the message that proposed it
// and brings the look the chat gives it, and only the newest proposal has one. Core is faked
// at its session; the thread is the real one.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const at = "2026-11-11T09:00:00.000Z";

const playbook = Array.from(
  { length: 40 },
  (_, line) => `Rule ${line + 1}: ask for the order number.`
).join("\n");

const mira: ChatSoul = {
  callId: "call-soul",
  name: "Mira",
  role: "Answers parcel questions",
  starter: "answers",
  playbook,
};

const said = (id: number, text: string): ChatMessage => ({
  id,
  role: "user",
  text,
  at,
});

const proposes = (id: number, soul: ChatSoul): ChatMessage => ({
  id,
  role: "assistant",
  text: "Shall I?",
  code: [],
  tools: [],
  end: "done",
  at,
  soul,
});

const refused = (id: number, callId: string): ChatMessage => ({
  id,
  role: "result",
  callId,
  text: "Propose again, whole.",
  failed: true,
  at,
});

const teammateId = teammateIdSchema.parse(
  "tm_0b9f4c7e-52d7-4c0e-9f0a-3f3f0f6a1c11"
);

/** The thread of `messages`, whose yeses `makeSoul` takes. */
const thread = async (
  messages: readonly ChatMessage[],
  {
    running = false,
    readOnly = false,
    makeSoul = async (_chat, { hue, shape, variant }) =>
      await Promise.resolve({ teammateId, hue, shape, variant }),
  }: {
    running?: boolean;
    readOnly?: boolean;
    makeSoul?: (chatId: string, yes: SoulYes) => Promise<SoulMade>;
  } = {}
) => {
  const yeses: { chatId: string; yes: SoulYes }[] = [];
  const session = {
    chats: {
      makeSoul: async (chatId: string, yes: SoulYes) => {
        yeses.push({ chatId, yes });
        return await makeSoul(chatId, yes);
      },
    },
  };
  const core = {
    withSession: async <T,>(
      action: (given: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  const view: { show?: (next: readonly ChatMessage[]) => void } = {};
  const Page = () => {
    const [shown, setShown] = useState(messages);
    useEffect(() => {
      view.show = setShown;
    }, []);
    return (
      <ChatThread
        chatId="chat-1"
        held={new Map()}
        loaded
        messages={shown}
        onRetry={undefined}
        partial={null}
        readOnly={readOnly}
        running={running}
        sourceNames={new Map()}
        tools={[]}
      />
    );
  };
  const router = createRouter({
    routeTree: createRootRoute({ component: Page }),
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
    yeses,
    show: async (next: readonly ChatMessage[]): Promise<void> => {
      await act(async () => {
        view.show?.(next);
        await Promise.resolve();
      });
    },
  };
};

const cards = () => [
  ...document.querySelectorAll<HTMLElement>('[aria-label^="A new Soul"]'),
];

/** The yes each card offers, by its words; none where it offers none. */
const yesIn = (card: HTMLElement | undefined) =>
  [...(card?.querySelectorAll("button") ?? [])].find((each) =>
    each.textContent?.startsWith("Make")
  );

const wayIn = (card: HTMLElement | undefined) =>
  decodeURIComponent(
    card?.querySelector('a[href^="/teammates"]')?.getAttribute("href") ?? ""
  );

const press = async (target: HTMLElement | null | undefined) => {
  await act(async () => {
    target?.click();
    await Promise.resolve();
  });
};

describe("a Soul proposed in a chat's thread", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("shows all a yes makes, to the last line of how it works", async () => {
    await thread([
      said(1, "Get me somebody for the parcels."),
      proposes(2, { ...mira, starter: "quotes" }),
    ]);
    const [card] = cards();
    const words = card?.textContent ?? "";
    expect(words).toContain("Mira");
    expect(words).toContain("Answers parcel questions");
    expect(words).toContain(playbook);
    expect(words).toContain("Writes quotes from your prices");
    expect(words).toContain(
      "Someone checks each mail to people outside the company."
    );
  });

  it("makes it with the look its chat gives it, then is the way to it", async () => {
    const { yeses, show } = await thread([
      said(1, "Get me somebody for the parcels."),
      proposes(2, mira),
    ]);
    await press(yesIn(cards()[0]));
    expect(yeses).toStrictEqual([
      {
        chatId: "chat-1",
        yes: { messageId: 2, ...lookFrom("chat-1"), variant: null },
      },
    ]);
    const answered = { way: wayIn(cards()[0]), yes: yesIn(cards()[0]) };
    // As the chat itself has it from then on, in every tab: the look that stands.
    await show([
      said(1, "Get me somebody for the parcels."),
      proposes(2, {
        ...mira,
        made: { teammateId, hue: "mint", shape: "orb", variant: null },
      }),
    ]);
    expect({ answered, way: wayIn(cards()[0]) }).toStrictEqual({
      answered: { way: `/teammates?item=${teammateId}`, yes: undefined },
      way: `/teammates?item=${teammateId}`,
    });
  });

  it("says why it wasn't made, and can be asked again", async () => {
    await thread([proposes(2, mira)], {
      makeSoul: async () =>
        await Promise.reject(new Error("the connection dropped")),
    });
    await press(yesIn(cards()[0]));
    expect(
      cards()[0]?.querySelector('[data-slot="chat-note"], [role="alert"]')
    ).not.toBeNull();
    expect(yesIn(cards()[0])?.disabled).toBeFalsy();
    expect(wayIn(cards()[0])).toBe("");
  });

  it("offers a yes on the newest proposal alone, whatever was said since, and none on one that was refused", async () => {
    await thread([
      proposes(2, mira),
      said(3, "Call her Nora."),
      proposes(4, { ...mira, callId: "call-again", name: "Nora" }),
      said(5, "Hm, let me think."),
      proposes(6, { ...mira, callId: "call-refused", name: "Olga" }),
      refused(7, "call-refused"),
    ]);
    expect(cards().map((card) => yesIn(card)?.textContent)).toStrictEqual([
      undefined,
      "Make Nora",
    ]);
  });

  it("offers none while the chat works, or once it has ended", async () => {
    await thread([proposes(2, mira)], { running: true });
    const working = yesIn(cards()[0]);
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await thread([proposes(2, mira)], { readOnly: true });
    expect({ working, ended: yesIn(cards()[0]) }).toStrictEqual({
      working: undefined,
      ended: undefined,
    });
    expect(cards()).toHaveLength(1);
  });
});
