// @vitest-environment happy-dom
import { setImmediate } from "node:timers/promises";

import type { ThinkingGround } from "@grasp-os/shared/brain";
import type {
  ChatMessage,
  ChatPartial,
  ChatQueued,
  ChatReading,
} from "@grasp-os/shared/chat";
import type { ChatFile } from "@grasp-os/shared/chat-files";
import { chatFilePath } from "@grasp-os/shared/chat-files";
import type { ChatToolEvent } from "@grasp-os/shared/chat-tools";
import type { ModelWait } from "@grasp-os/shared/models";
import { durations } from "@grasp-os/ui/lib/tokens.values";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { logoOf } from "../../connections/saved-logos.ts";
import type { HeldStatus } from "../chat-states.ts";
import type { PendingQuestion } from "../composer/pending-question.ts";
import type { ThreadSoul } from "./soul-line.tsx";
import { ChatSources } from "./sources.tsx";
import { ChatThread } from "./thread.tsx";

// Live narration and steps stay in one answer. A finished turn folds its
// work, with raw reasoning and vendor actions behind their own disclosures.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// An answer's thinking as a card, which the thread loads on its own (`lazy`)
// once an answer shows one: fetched while this file loads, before any hook or
// test runs, so none of the time one is given goes to it, however busy the
// machine is.
await import("../cards/thinking-card.tsx");

let root: Root | undefined;

/** The memories the page undid, by id, in order. */
const forgotten: string[] = [];

/** How often the thread asked for the queued questions to be sent now. */
const sentNow: string[] = [];

/** What core answers the page's undo of a memory. */
let forgetAnswer: "done" | "nothing" = "done";

/** An answer. */
const answerBy = (id: number, text: string): ChatMessage => ({
  id,
  role: "assistant",
  text,
  code: [],
  tools: [],
  end: "done",
  at: "2026-10-27T09:00:01.000Z",
});
/** A question. */
const questionOf = (id: number, text: string): ChatMessage => ({
  id,
  role: "user",
  text,
  at: "2026-10-27T09:00:00.000Z",
});

/** What each sent file shows as: a picture by its button's name, another file by its chip's. */
const filesShown = () =>
  [
    ...document.querySelectorAll(
      'ul:is([aria-label="Pictures"], [aria-label="Files"]) > li'
    ),
  ].map(
    (each) =>
      each.querySelector("button")?.getAttribute("aria-label") ??
      each.querySelector('[data-slot="attachment-title"]')?.textContent
  );

const asked: ChatMessage = {
  id: 1,
  role: "user",
  text: "What is 2 + 2?",
  at: "2026-10-27T09:00:00.000Z",
};

/** What a thread shows of its turn: its messages, the reply being written, and whether it runs. */
interface TurnShown {
  messages: readonly ChatMessage[];
  partial: ChatPartial | null;
  running: boolean;
  /** How far the call that reads many files is, as core says. */
  reading?: ChatReading;
  /** The steps waiting for the person's OK, as the page passes them. */
  held?: ReadonlyMap<string, HeldStatus>;
}

/** Goes on in the thread shown: `next` in place of what it shows of its turn. */
let goOn: (next: TurnShown) => void = () => {
  throw new Error("No thread is shown.");
};
const showNext = (next: TurnShown): void => {
  act(() => {
    goOn(next);
  });
};

/**
 * The thread of `messages`, with `partial` being written while it runs,
 * and the calls its code made (`tools`), on a page of its own.
 */
const thread = async (
  messages: readonly ChatMessage[],
  partial: ChatPartial | null = null,
  tools: readonly ChatToolEvent[] = [],
  /** What core says a picture of thinking is drawn from; it can't be read without. */
  ground?: ThinkingGround,
  /** Whether the turn runs on past its answer, checking its drafts. */
  checking?: boolean,
  /** What the chat read, as the page passes it. */
  sources?: ReactNode,
  /** What the turn's model request waits on, as core says. */
  modelWait?: ModelWait,
  /** The questions queued behind the answer, as core says. */
  queued?: readonly ChatQueued[],
  /** The question on its way, as the page passes it. */
  pending?: PendingQuestion,
  /** The connections' names, by ID, as the page passes them. */
  sourceNames?: ReadonlyMap<
    string,
    { name: string; provider: string; logo: string | null }
  >,
  /** Whether the box under it shows how hard the model thinks. */
  thinkingControl?: boolean,
  /** The steps waiting for the person's OK, as the page passes them. */
  held?: ReadonlyMap<string, HeldStatus>,
  /** What waits for the person, as the page passes it. */
  forYou?: ReactNode,
  /** What the thread shows after it, such as the line a stop says. */
  after?: ReactNode,
  /** The Soul the chat is with, as the page passes it. */
  soul?: ThreadSoul
): Promise<void> => {
  const core = {
    withSession: async <T,>(
      action: (session: {
        brain: { thinking: () => Promise<ThinkingGround> };
        brainMemories: {
          forget: (memory: string) => Promise<"done" | "nothing">;
        };
      }) => Promise<T>
    ): Promise<T> =>
      await action({
        brainMemories: {
          forget: async (memory) => {
            await Promise.resolve();
            forgotten.push(memory);
            return forgetAnswer;
          },
        },
        brain: {
          thinking: async () => {
            await Promise.resolve();
            if (ground === undefined) {
              throw new Error("Core can't be reached.");
            }
            return ground;
          },
        },
      }),
  };
  const Page = () => {
    const [turn, setTurn] = useState<TurnShown>({
      messages,
      partial,
      running:
        partial !== null || checking !== undefined || modelWait !== undefined,
    });
    useEffect(() => {
      goOn = setTurn;
    }, []);
    return (
      <ChatThread
        chatId="chat"
        soul={soul}
        loaded
        messages={turn.messages}
        onRetry={() => {
          // Not asked again here.
        }}
        partial={turn.partial}
        running={turn.running}
        reading={turn.reading}
        checking={checking}
        modelWait={modelWait ?? null}
        queued={queued}
        onSendNow={() => {
          sentNow.push("now");
        }}
        tools={tools}
        sources={sources}
        pending={pending}
        sourceNames={sourceNames ?? new Map()}
        held={turn.held ?? held ?? new Map()}
        forYou={forYou}
        thinkingControl={thinkingControl}
      >
        {after}
      </ChatThread>
    );
  };
  const page = createRootRoute({ component: Page });
  const router = createRouter({
    routeTree: page,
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
};

/**
 * What an element says, as a screen reader reads its words: without the
 * copies drawn for the eye alone, and without a line's status in words.
 */
const spoken = (element: Element | null | undefined): string | undefined => {
  const copy = element?.cloneNode(true);
  if (!(copy instanceof Element)) {
    return undefined;
  }
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
    hidden.remove();
  }
  return copy.textContent.replace(/, (?:Working|Failed|Waiting)$/u, "");
};

/** The words of a line that folds open: its title. */
const titleOf = (line: Element | null | undefined) =>
  spoken(line?.querySelector('[data-slot="work-words"]') ?? line);

/** The first step that folds open: its line, whether it is open, and what it shows. */
const firstStep = () => {
  const line = document.querySelector(
    "button[aria-expanded]:not([aria-haspopup])"
  );
  const shows = line?.getAttribute("aria-controls");
  const open = line?.getAttribute("aria-expanded") === "true";
  return {
    line: titleOf(line),
    open,
    // What it shows while open: a folded panel keeps its words, unseen.
    shows:
      !open || shows === null || shows === undefined
        ? undefined
        : document.querySelector(`#${shows}`)?.textContent,
  };
};

/** Grasp's answer in the thread. */
const answer = () =>
  document.querySelector<HTMLElement>('article[aria-label="Grasp"]');

/** The sources named under each answer, in order. */
const sourcesByAnswer = (by = "Grasp") =>
  [...document.querySelectorAll(`article[aria-label="${by}"]`)].map((each) =>
    [...each.querySelectorAll('ul[aria-label="Sources"] li')].map(
      (chip) => chip.textContent
    )
  );

/** What the line over the answer says while Grasp works on it. */
const workingLine = () =>
  spoken(
    document.querySelector(
      '[data-slot="working"], section[aria-busy="true"] button[aria-expanded]'
    )
  );

/** The words for thinking that show now: the one that comes, without the light's copy. */
const thinkingWords = () =>
  document.querySelector(
    '[data-slot="working"] [data-slot="shimmer"][data-active] > :first-child'
  )?.textContent;

/** The answer's steps, in order: each step's words. */
const stepLines = () =>
  [...document.querySelectorAll('section[aria-label="What Grasp did"] li')].map(
    (step) => titleOf(step.querySelector("button[aria-expanded]") ?? step)
  );

/** Opens the answer's steps, as a press on their line does. */
const openSteps = async () => {
  await act(async () => {
    document
      .querySelector<HTMLElement>(
        'section[aria-label="What Grasp did"] button[aria-expanded]'
      )
      ?.click();
    await Promise.resolve();
  });
};

/** Whether a card with a picture says exactly `text`: an answer's thinking, drawn. */
const cardSays = (text: string): boolean =>
  [...document.querySelectorAll("svg")].some(
    (picture) => picture.parentElement?.textContent === text
  );

/** The line a Soul works on, over the thread: its head, and whether it says the search it does. */
const soulLine = () => {
  const shown = document.querySelector('[data-slot="soul-line"]');
  return (
    shown && {
      head: shown.querySelector('[data-slot="soul-head"]') !== null,
      says: shown.textContent.includes("Searching the brain for Notion"),
    }
  );
};

/** Lets `ms` go by as they do in a page: what comes of one timer is there before the next. */
const pass = (ms: number) => {
  for (let gone = 0; gone <= ms; gone += 50) {
    act(() => {
      vi.advanceTimersByTime(gone === 0 ? 0 : 50);
    });
  }
};

/** What that line says `ms` on: the words that stand, not those on their way out. */
const lineSays = (ms: number) => {
  pass(ms);
  const line =
    document.querySelector('[data-slot="soul-line"]')?.textContent ?? "";
  if (line.endsWith("Searching the brain for Notion")) {
    return "searches";
  }
  return line.endsWith("Thinking") ? "thinks" : line;
};

const lineFor = async (
  messages: readonly ChatMessage[],
  modelWait: ModelWait
) => {
  await thread(messages, null, [], undefined, undefined, undefined, modelWait);
  const line = workingLine();
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
  return line;
};

/** The first thing a Soul says in its answer. */
const firstSaid = () =>
  document.querySelector('article[aria-label="Ada"] [data-slot="bubble"]');

/**
 * What the stopped answer holds: its words, and each Stopped a screen reader
 * is told (it is never shown).
 */
const stoppedShown = () => ({
  status: answer()?.dataset.status,
  notes: [
    ...(answer()?.querySelectorAll('[data-slot="message-stopped"]') ?? []),
  ].map((note) => note.textContent),
  words: [
    ...(answer()?.querySelectorAll('[data-slot="message-response"]') ?? []),
  ].map((response) => response.textContent),
});

/** The first step line a thread of `messages` shows, with `decided` as connect decided its calls. */
const shownWith = async (
  messages: readonly ChatMessage[],
  partial: ChatPartial | null,
  decided: ReadonlyMap<string, HeldStatus>
): Promise<string | undefined> => {
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
  await thread(
    messages,
    partial,
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    decided
  );
  return firstStep().line;
};

/** A web search, as stored: what it looked for, and the pages it found. */
const searchOf = (
  id: number,
  input: Record<string, unknown>,
  webSources: { title: string; url: string; host: string; id?: string }[],
  failed = false,
  callId = `search-${id}`
): ChatMessage[] => [
  {
    id,
    role: "assistant",
    text: "",
    code: [],
    end: "done",
    calls: true,
    at: asked.at,
    tools: [{ callId, tool: "webSearch", codeBefore: 0, input }],
  },
  {
    id: id + 1,
    role: "result",
    callId,
    text: "{}",
    failed,
    at: asked.at,
    webSources,
  },
];
const weather = {
  title: "Forecast",
  url: "https://weather.example.com/today",
  host: "weather.example.com",
};
const river = {
  title: "River levels",
  url: "https://rivers.example.org/?a=1&b=2",
  host: "rivers.example.org",
};
const unused = {
  title: "Unused",
  url: "https://example.com/",
  host: "example.com",
};
/** Each answer's words, its numbers among them, once its Markdown has come. */
const answerWords = async (): Promise<string[]> => {
  await vi.waitFor(async () => {
    // A turn of the event loop: the numbers come one after the Markdown.
    await act(async () => {
      await setImmediate();
    });
    expect(
      document.querySelector('[data-slot="message-response"] > p:only-child')
    ).toBeNull();
  });
  return [...document.querySelectorAll('[data-slot="message-response"]')].map(
    (each) => each.textContent
  );
};

/** The button that shows every page the answer's searches found. */
const sourcesButton = () =>
  [...document.querySelectorAll("button")].find((button) =>
    /^Sources? \(\d+\)$/u.test(button.textContent)
  );

/** What a screen reader hears of `element`: its words, but no site's mark. */
const heard = (element: Element) => {
  let words = element.textContent;
  for (const mark of element.querySelectorAll('[aria-hidden="true"]')) {
    words = words.replace(mark.textContent, "");
  }
  return words;
};

/** The pages the open list names, each with where it leads. */
const sourceLinks = () =>
  [...document.querySelectorAll('[data-slot="source-link"]')].map((link) => [
    heard(link),
    link.getAttribute("href"),
  ]);

/** A Soul asked for a part of the work. */
const askOf = (callId: string, soul: string) => ({
  callId,
  tool: "askSoul",
  codeBefore: 0,
  input: { soul, task: "Count the parcels" },
});
/** What a call gave back. */
const gaveOf = (id: number, callId: string, text: string, failed = false) =>
  ({
    id,
    role: "result",
    callId,
    text,
    failed,
    at: asked.at,
  }) satisfies ChatMessage;

describe(ChatThread, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    forgotten.length = 0;
    forgetAnswer = "done";
    sentNow.length = 0;
  });

  it.each([
    [
      true,
      "Here is the first part. The answer reached its length limit. A lower thinking level leaves more room.",
    ],
    [false, "Here is the first part. The answer reached its length limit."],
  ])(
    "keeps the words of an answer cut off at the model's limit after it thought, and says what to do, a lower level only where the box shows one (%s)",
    async (thinkingControl, said) => {
      const cut: ChatMessage = {
        id: 2,
        role: "assistant",
        text: "Here is the first part.",
        code: [],
        tools: [],
        reasoning: { text: "", ms: 188_000 },
        end: "cut_off",
        at: asked.at,
      };
      await thread(
        [asked, cut],
        null,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        thinkingControl
      );

      expect(
        [...(answer()?.querySelectorAll("p") ?? [])]
          .map(({ textContent }) => textContent.trim())
          .filter((text) => text !== "")
          .join(" ")
      ).toContain(said);
    }
  );

  it("leads from a Soul it asked to the chat that Soul worked in, and nowhere where none was asked", async () => {
    const chat = "0b5d2bd2-7b07-402d-8000-000000000041";
    await thread([
      asked,
      {
        id: 2,
        role: "assistant",
        text: "",
        code: [],
        end: "done",
        calls: true,
        at: asked.at,
        tools: [askOf("mia", "Mia"), askOf("finn", "Finn")],
      },
      gaveOf(
        3,
        "mia",
        JSON.stringify({ returned: { soul: "Mia", chat, answer: "Seven." } })
      ),
      gaveOf(
        4,
        "finn",
        JSON.stringify({
          status: "threw",
          error:
            "Not asked: no Soul at work has this name.\nGive `soul` as one of these.",
        }),
        true
      ),
      answerBy(5, "Seven parcels."),
    ]);
    await openSteps();
    await act(async () => {
      for (const line of document.querySelectorAll<HTMLElement>(
        'section[aria-label="What Grasp did"] li button[aria-expanded="false"]'
      )) {
        line.click();
      }
      await Promise.resolve();
    });
    expect({
      steps: stepLines(),
      links: [...document.querySelectorAll("a")].map((link) => [
        link.textContent,
        link.getAttribute("href"),
      ]),
    }).toStrictEqual({
      steps: ["Asked Mia", "Asked Finn"],
      links: [["Open Mia's chat", `/chats/${chat}`]],
    });
    expect(answer()?.textContent).toContain(
      "Not asked: no Soul at work has this name."
    );
    // The rest is the model's.
    expect(answer()?.textContent).not.toContain("Give");
  });

  it("draws the questions queued behind the answer last, in order, each saying so, Send now on the newest", async () => {
    await thread(
      [asked],
      {
        text: "Four",
        reasoning: "",
        code: [],
        tools: [],
      },
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      [
        { id: "7", text: "And 3 + 3?" },
        { id: "8", text: "And 4 + 4?" },
      ]
    );
    const rows = [...document.querySelectorAll('[data-slot="message"]')];
    const sendNow = [...document.querySelectorAll("button")].filter(
      (button) => button.textContent.trim() === "Send now"
    );
    act(() => {
      sendNow[0]?.click();
    });

    expect({
      // The question, the answer being written, then each queued one.
      last: rows.slice(-2).map((row) => row.textContent),
      sendNow: sendNow.length,
      newest: rows.at(-1)?.contains(sendNow[0] ?? null),
      sentNow,
    }).toStrictEqual({
      last: ["And 3 + 3?Queued", "And 4 + 4?QueuedSend now"],
      sendNow: 1,
      newest: true,
      sentNow: ["now"],
    });
  });

  it("keeps sent mentions readable once alongside the agent dot and the person's initial", async () => {
    const text = "/Review with @Support Triage and @Éva.";
    await thread([
      {
        ...asked,
        text,
        mentions: [
          { kind: "skill", id: "review", label: "Review" },
          { kind: "agent", id: "triage", label: "Support Triage" },
          { kind: "person", id: "eva", label: "Éva" },
        ],
      },
    ]);
    const bubble = document.querySelector('[data-slot="bubble-content"]');
    expect(bubble?.textContent).toBe(text);
    expect(
      bubble?.querySelector('[title="@Support Triage"] [aria-hidden="true"]')
    ).toBeInstanceOf(HTMLSpanElement);
    expect(
      bubble?.querySelector<HTMLElement>('[title="@Éva"] [aria-hidden="true"]')
        ?.dataset.initial
    ).toBe("É");
  });

  it("says over a question another chat asked that the person didn't", async () => {
    await thread([
      { ...asked, fromChat: true },
      answerBy(2, "4"),
      questionOf(3, "And 3 + 3?"),
      answerBy(4, "6"),
    ]);
    const words = document.body.textContent;

    expect(words.split("Asked from another chat")).toHaveLength(2);
    expect(words.indexOf("Asked from another chat")).toBeLessThan(
      words.indexOf("What is 2 + 2?")
    );
  });

  it("shows queued attachments once while sending and after core takes the queue", async () => {
    await thread(
      [asked],
      { text: "Four", reasoning: "", code: [], tools: [] },
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      [
        {
          id: "7",
          text: "/Check [Attachment 1] against [File: literal.txt]",
          mentions: [{ kind: "skill", id: "check", label: "Check" }],
          files: [
            {
              id: "picture",
              name: "before.png",
              type: "png",
              bytes: 42,
              createdAt: asked.at,
            },
          ],
        },
      ],
      {
        text: "[Attachment 1]",
        files: [{ id: "local", file: new File(["notes"], "notes.txt") }],
        mentions: [],
        at: asked.at,
        queues: true,
        key: "key",
        chatId: "chat",
        userId: "ada",
        told: { model: "openai/gpt-5" },
        asked: "",
        owner: "box",
        state: "sending",
      }
    );
    const waiting = [
      ...document.querySelectorAll('[data-slot="message"]'),
    ].slice(-2);
    expect(
      waiting.map((row) => ({
        file: row.querySelector('[data-slot="attachment-title"]')?.textContent,
        picture: row.querySelector("li button")?.getAttribute("aria-label"),
        bubble: row.querySelector('[data-slot="bubble"]')?.textContent,
        queued: row.textContent.includes("Queued"),
      }))
    ).toStrictEqual([
      {
        file: undefined,
        picture: "Open before.png",
        bubble: "/Check against [File: literal.txt]",
        queued: true,
      },
      {
        file: "notes.txt",
        picture: undefined,
        bubble: undefined,
        queued: true,
      },
    ]);
  });

  it("says under a call of remember who or what it is about, when it isn't the person", async () => {
    const at = "2026-10-27T09:00:05.000Z";
    await thread([
      asked,
      {
        id: 2,
        role: "assistant",
        text: "",
        code: [],
        tools: [
          {
            callId: "remember",
            tool: "remember",
            codeBefore: 0,
            input: { statement: "Prefers answers by mail" },
          },
        ],
        end: "done",
        at,
      },
      {
        id: 3,
        role: "result",
        callId: "remember",
        text: "Saved.",
        failed: false,
        at,
        saved: {
          memory: "3f1c4a8e-5d6b-4c2a-9e7f-1a2b3c4d5e6f",
          type: "fact",
          statement: "Prefers answers by mail",
          about: "Bob",
        },
      },
    ]);

    expect(document.body.textContent).toContain(
      "About Bob: Prefers answers by mail"
    );
  });

  it("says under a call of remember what the memory replaced", async () => {
    const at = "2026-10-27T09:00:05.000Z";
    await thread([
      asked,
      {
        id: 2,
        role: "assistant",
        text: "",
        code: [],
        tools: [
          {
            callId: "remember",
            tool: "remember",
            codeBefore: 0,
            input: { statement: "Loves sushi" },
          },
        ],
        end: "done",
        at,
      },
      {
        id: 3,
        role: "result",
        callId: "remember",
        text: "Saved.",
        failed: false,
        at,
        saved: {
          memory: "3f1c4a8e-5d6b-4c2a-9e7f-1a2b3c4d5e6f",
          type: "preference",
          statement: "Loves sushi",
          replaced: ["Loves pizza", "Loves pasta"],
        },
      },
    ]);

    const saying = document.body.textContent;
    await act(async () => {
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === "Undo")
        ?.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Forgotten");
    });

    expect({
      saved: saying.includes("In place of: Loves pizza and Loves pasta"),
      undone: document.body.textContent.includes(
        "Restored: Loves pizza and Loves pasta"
      ),
    }).toStrictEqual({ saved: true, undone: true });
  });

  it("says when an undo found nothing to undo, never that it was forgotten", async () => {
    forgetAnswer = "nothing";
    const at = "2026-10-27T09:00:05.000Z";
    await thread([
      asked,
      {
        id: 2,
        role: "assistant",
        text: "",
        code: [],
        tools: [
          {
            callId: "remember",
            tool: "remember",
            codeBefore: 0,
            input: { statement: "Acme renews on 1 March" },
          },
        ],
        end: "done",
        at,
      },
      {
        id: 3,
        role: "result",
        callId: "remember",
        text: "Saved.",
        failed: false,
        at,
        saved: {
          memory: "3f1c4a8e-5d6b-4c2a-9e7f-1a2b3c4d5e6f",
          type: "fact",
          statement: "Acme renews on 1 March",
        },
      },
    ]);
    await act(async () => {
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === "Undo")
        ?.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(forgotten).toHaveLength(1);
    });
    const text = document.body.textContent;

    expect({
      told: text.includes("Already removed"),
      claimedRemoved: text.includes("Forgotten"),
    }).toStrictEqual({ told: true, claimedRemoved: false });
  });

  it("says under a call of remember what it saved to memory, in the person's words, and undoes it there", async () => {
    const at = "2026-10-27T09:00:05.000Z";
    const memory = "3f1c4a8e-5d6b-4c2a-9e7f-1a2b3c4d5e6f";
    await thread([
      asked,
      {
        id: 2,
        role: "assistant",
        text: "",
        code: [],
        tools: [
          {
            callId: "remember",
            tool: "remember",
            codeBefore: 0,
            input: { statement: "Acme renews on 1 March" },
          },
        ],
        end: "done",
        at,
      },
      {
        id: 3,
        role: "result",
        callId: "remember",
        text: "Saved.",
        failed: false,
        at,
        saved: { memory, type: "fact", statement: "Acme renews on 1 March" },
      },
    ]);
    // The steps are drawn once opened.
    const summary = firstStep().line;
    await openSteps();
    const steps = stepLines();
    const shown = document.body.textContent;
    const undo = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Undo"
    );
    await act(async () => {
      undo?.focus();
      undo?.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "Forgotten Acme renews on 1 March"
      );
    });

    expect({
      summary,
      line: steps,
      notice: shown.includes("Remembered Acme renews on 1 March"),
      forgotten,
      undoLeft: [...document.querySelectorAll("button")].some(
        (button) => button.textContent === "Undo"
      ),
      focusInAnswer: document.activeElement === answer(),
    }).toStrictEqual({
      summary: "Worked for 5s",
      line: ["Saved to memory"],
      notice: true,
      forgotten: [memory],
      undoLeft: false,
      focusInAnswer: true,
    });
  });

  it("keeps raw reasoning behind a disclosure beside the live thinking indicator", async () => {
    await thread([asked], {
      text: "",
      code: [],
      tools: [],
      reasoning: "Add two to two.",
    });
    const closed = firstStep();
    const shimmer = answer()?.querySelector(
      '[data-slot="working"] [data-slot="shimmer"][data-active]'
    );
    await openSteps();

    expect(shimmer?.textContent).toBeTruthy();
    expect({ closed, open: firstStep() }).toStrictEqual({
      closed: { line: "Thinking", open: false, shows: undefined },
      // Still arriving, as the answer's words do: its last word once whole.
      open: { line: "Thinking", open: true, shows: "Add two to" },
    });
  });

  it("shows a thought still arriving without its unfinished marks", async () => {
    await thread([asked], {
      text: "",
      code: [],
      tools: [],
      reasoning: "Adding **two to",
    });
    await openSteps();

    // The open bold drawn whole, the last word once whole, as the answer's words are.
    expect(firstStep().shows).toBe("Adding two");
  });

  it("says Thinking again on the same one line after a reply of its answer", async () => {
    await thread(
      [
        asked,
        {
          id: 2,
          role: "assistant",
          text: "Let me check.",
          code: [],
          tools: [],
          end: "done",
          at: "2026-10-27T09:00:05.000Z",
        },
      ],
      { text: "", code: [], tools: [], reasoning: "Add two to two." }
    );

    expect({
      line: workingLine(),
      lines: document.querySelectorAll('section[aria-label="What Grasp did"]')
        .length,
    }).toStrictEqual({ line: "Thinking", lines: 1 });
  });

  const aboutNotion: ChatMessage = {
    ...asked,
    text: "Tell me more about Notion",
  };

  it("thinks from the first moment, in one word after another, read out once, and in the model's own titles as they come", async () => {
    // Which word comes first goes by the clock.
    vi.useFakeTimers({
      now: 0,
      toFake: ["Date", "setInterval", "clearInterval"],
    });
    try {
      // Nothing of the answer is here yet.
      await thread([aboutNotion], null, [], undefined, false);
      const seen = [thinkingWords()];
      for (const _turn of [1, 2]) {
        act(() => {
          vi.advanceTimersByTime(2400);
        });
        seen.push(thinkingWords());
      }

      expect({ seen, read: workingLine() }).toStrictEqual({
        seen: ["Thinking", "Pondering", "Working it out"],
        read: "Thinking",
      });
    } finally {
      vi.useRealTimers();
    }
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await thread([aboutNotion], {
      text: "",
      code: [],
      tools: [],
      reasoning:
        "**Reading the question**\n\nNotion.\n\n**Comparing workspace options**\n\n",
    });

    expect(thinkingWords()).toBe("Comparing workspace options");
  });

  it("says the step Grasp is at over what the model thinks", async () => {
    await thread([aboutNotion], {
      text: "",
      code: [],
      tools: [
        {
          callId: "search",
          tool: "searchBrain",
          codeBefore: 0,
          input: { question: "Notion" },
        },
      ],
      reasoning: "**Comparing workspace options**\n\n",
    });

    expect({ line: workingLine(), thinking: thinkingWords() }).toStrictEqual({
      line: "Searching the brain for Notion",
      thinking: undefined,
    });
  });

  it("says how many of the files it was given are read, once one is", async () => {
    const files = Array.from({ length: 40 }, (_, at) => `file${String(at)}`);
    const messages: ChatMessage[] = [
      asked,
      {
        id: 2,
        role: "assistant",
        text: "",
        code: [],
        tools: [
          { callId: "all", tool: "readAlone", codeBefore: 0, input: { files } },
        ],
        end: "done",
        at: "2026-10-27T09:00:01.000Z",
      },
    ];
    await thread(messages);
    const saidAt = (read: number, callId = "all") => {
      showNext({
        messages,
        partial: null,
        running: true,
        ...(read === 0 ? {} : { reading: { callId, read, of: 40 } }),
      });
      const { textContent } = document.body;
      return [
        textContent.includes("Reading 40 files, each by itself"),
        textContent.includes(`${String(read)} of 40 files read`),
      ];
    };

    expect({
      none: saidAt(0),
      some: saidAt(12),
      another: saidAt(12, "other"),
    }).toStrictEqual({
      none: [true, false],
      some: [false, true],
      another: [true, false],
    });
  });

  it("says what a Soul works on in one line of its own, once it takes a moment, read out in its answer, and gone with the turn", async () => {
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "performance",
      ],
    });
    try {
      const searching = {
        text: "",
        code: [],
        tools: [
          {
            callId: "search",
            tool: "searchBrain",
            codeBefore: 0,
            input: { question: "Notion" },
          },
        ],
        reasoning: "",
      };
      await thread(
        [aboutNotion],
        searching,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { name: "Ada", hue: "leaf", shape: "oval" }
      );
      const wait = (ms: number) => {
        pass(ms);
        return soulLine();
      };
      // The chat was opened while it is at it: there from the start.
      const opened = wait(0);
      const answers = document.querySelector('article[aria-label="Ada"]');
      const readOut = answers?.textContent.includes(
        "Searching the brain for Notion"
      );
      showNext({
        messages: [aboutNotion, answerBy(2, "It is there.")],
        partial: null,
        running: false,
      });
      // It stands under its words too until the last is out: they come over it.
      const answered = soulLine();
      const over = wait(2000);
      // A turn that is over before its line comes never shows one.
      showNext({ messages: [aboutNotion], partial: searching, running: true });
      wait(300);
      showNext({
        messages: [aboutNotion, answerBy(2, "It is there.")],
        partial: null,
        running: false,
      });
      const brief = wait(400);

      expect({
        opened,
        readOut,
        answered,
        over,
        brief,
      }).toStrictEqual({
        opened: { head: true, says: true },
        readOut: true,
        answered: { head: true, says: true },
        over: null,
        brief: null,
      });
      // The model's own title for its thought is for the eye alone.
      showNext({
        messages: [aboutNotion],
        partial: {
          text: "",
          code: [],
          tools: [],
          reasoning: "**Comparing workspace options**\n\n",
        },
        running: true,
      });
      wait(1000);

      expect(
        document.querySelector('[data-slot="soul-line"]')?.textContent
      ).toContain("Comparing workspace options");
      expect(
        document.querySelector('article[aria-label="Ada"]')?.textContent
      ).toMatch(/^Thinking/u);
    } finally {
      vi.useRealTimers();
    }
  });

  it("works from the moment a question is sent to its Soul, and never flashes a step that is over at once", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const soul: ThreadSoul = { name: "Ada", hue: "leaf", shape: "oval" };
      const searching = {
        text: "",
        code: [],
        tools: [
          {
            callId: "search",
            tool: "searchBrain" as const,
            codeBefore: 0,
            input: { question: "Notion" },
          },
        ],
        reasoning: "",
      };
      const thinks = { ...searching, tools: [], reasoning: "Hm." };
      await thread(
        [asked, answerBy(2, "Four.")],
        null,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        {
          text: "And Notion?",
          mentions: [],
          files: [],
          at: "2026-10-27T09:00:05.000Z",
          queues: false,
          key: "key-1",
          chatId: "chat",
          userId: "ada",
          told: { model: "openai/gpt-5" },
          asked: "",
          owner: "box",
          state: "sending",
        },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        soul
      );
      const sent = lineSays(400);
      showNext({ messages: [aboutNotion], partial: searching, running: true });
      const searches = lineSays(300);
      showNext({ messages: [aboutNotion], partial: thinks, running: true });
      const over = lineSays(1200);
      showNext({ messages: [aboutNotion], partial: searching, running: true });
      const longer = lineSays(800);

      expect({ sent, searches, over, longer }).toStrictEqual({
        sent: "thinks",
        searches: "thinks",
        over: "thinks",
        longer: "searches",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps to the first word for thinking, still, under reduced motion", async () => {
    const { matchMedia } = globalThis;
    vi.stubGlobal("matchMedia", (query: string) =>
      query.includes("prefers-reduced-motion")
        ? Object.assign(new EventTarget(), { matches: true, media: query })
        : matchMedia(query)
    );
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      await thread([aboutNotion], null, [], undefined, false);
      act(() => {
        vi.advanceTimersByTime(4800);
      });
      const words = document.querySelectorAll(
        '[data-slot="working"] [data-slot="shimmer"]'
      );

      expect({
        words: [...words].map(({ textContent }) => textContent),
        moving: thinkingWords(),
      }).toStrictEqual({ words: ["Thinking"], moving: undefined });
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("says it checks the App while its turn checks the drafts it wrote, past its answer", async () => {
    const answered: ChatMessage[] = [
      asked,
      {
        id: 2,
        role: "assistant",
        text: "The desk is written.",
        code: [],
        tools: [],
        end: "done",
        at: "2026-10-27T09:00:05.000Z",
      },
    ];
    await thread(answered, null, [], undefined, true);
    const checking = workingLine();
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    // Its last word is saved a moment before the turn ends: no line comes
    // over it for that moment.
    await thread(answered, null, [], undefined, false);

    expect({ checking, otherwise: workingLine() }).toStrictEqual({
      checking: "Checking the app…",
      otherwise: undefined,
    });
  });

  it("says while the model waits on its provider's rate limit, or which model answers instead, before its answer and between its replies", async () => {
    const answered: ChatMessage[] = [
      asked,
      {
        id: 2,
        role: "assistant",
        text: "Let me look.",
        code: [],
        tools: [],
        end: "done",
        at: "2026-10-27T09:00:05.000Z",
      },
    ];

    expect({
      before: await lineFor([asked], { kind: "rate_limited", seconds: 20 }),
      between: await lineFor(answered, { kind: "rate_limited", seconds: 1 }),
      instead: await lineFor([asked], {
        kind: "fallback",
        model: "mistral/mistral-large-latest",
      }),
    }).toStrictEqual({
      before: "Your AI provider is busy. Trying again in 20s.",
      between: "Your AI provider is busy. Trying again in 1s.",
      instead: "Answering with mistral-large-latest instead.",
    });
  });

  it("shows just the answer when Grasp thought for 4999 ms, however long it wrote", async () => {
    await thread([
      asked,
      {
        id: 2,
        role: "assistant",
        text: "Four.",
        code: [],
        tools: [],
        reasoning: { text: "Add two to two.", ms: 4999 },
        end: "done",
        at: "2026-10-27T09:00:30.000Z",
      },
    ]);

    expect(answer()?.textContent).toMatch(/^Four\./u);
  });

  it("keeps a short answer's reasoning together behind a second disclosure", async () => {
    await thread([
      asked,
      {
        id: 2,
        role: "assistant",
        text: "",
        reasoning: { text: "Check `2 + 2`.", ms: 500 },
        code: [{ callId: "sum", code: "return 2 + 2;", description: "" }],
        tools: [],
        end: "done",
        at: "2026-10-27T09:00:01.000Z",
      },
      {
        id: 3,
        role: "result",
        callId: "sum",
        text: '{"returned":4}',
        failed: false,
        at: "2026-10-27T09:00:02.000Z",
      },
      {
        id: 4,
        role: "assistant",
        text: "Four.",
        reasoning: { text: "The sum is four.", ms: 600 },
        code: [],
        tools: [],
        end: "done",
        at: "2026-10-27T09:00:03.000Z",
      },
    ]);

    expect(firstStep().line).toBe("Worked for 3s");
    await openSteps();
    expect(stepLines()).toStrictEqual(["Ran a code step", "Reasoning"]);
    await act(async () => {
      answer()?.querySelector<HTMLElement>("li button")?.click();
      await Promise.resolve();
    });
    expect(answer()?.textContent).toContain("The sum is four.");
    expect(answer()?.querySelector("li code")?.textContent).toBe("2 + 2");
  });

  it("keeps a question visible even when the answer took less than five seconds", async () => {
    await thread([
      asked,
      {
        id: 2,
        role: "assistant",
        text: "",
        code: [],
        tools: [],
        asked: {
          callId: "format",
          questions: [
            {
              kind: "choice",
              header: "Format",
              question: "How should I show the answer?",
              options: [{ label: "Words" }, { label: "Numbers" }],
            },
          ],
        },
        end: "done",
        at: "2026-10-27T09:00:01.000Z",
      },
    ]);
    await openSteps();
    expect(stepLines()).toStrictEqual(["Asked you about Format"]);
  });

  it("starts with the answer even after six seconds when Grasp reported no reasoning or steps", async () => {
    await thread([
      asked,
      {
        id: 2,
        role: "assistant",
        text: "Four.",
        code: [],
        tools: [],
        end: "done",
        at: "2026-10-27T09:00:06.000Z",
      },
    ]);

    expect(answer()?.textContent).toMatch(/^Four\./u);
  });

  it("shows elapsed time as plain text when the model shares no thought text to open", async () => {
    await thread([
      asked,
      {
        id: 2,
        role: "assistant",
        text: "Four.",
        code: [],
        tools: [],
        reasoning: { text: "", ms: 5900 },
        end: "done",
        at: "2026-10-27T09:00:06.000Z",
      },
    ]);

    expect(answer()?.textContent).toContain("Thought for 6s");
    expect(
      answer()?.querySelector("button[aria-expanded]:not([aria-haspopup])")
    ).toBeNull();
  });

  it.each([
    ["no line over a thought of 4999 ms", 4999, "done", undefined],
    ["its line over a thought of 5000 ms", 5000, "done", "Thought for 5s"],
    ["no line over a thought nobody timed", undefined, "done", undefined],
    [
      "no line over a brief thought it was stopped after",
      900,
      "cancelled",
      undefined,
    ],
    [
      "its line over a long thought it was stopped after",
      6000,
      "cancelled",
      "Thought for 6s",
    ],
  ] as const)(
    "has %s from the first word, through the answer's keeping, to the turn's end",
    async (_, ms, end, line) => {
      const writing: ChatPartial = {
        text: "Four",
        code: [],
        tools: [],
        reasoning: "Add two to two.",
        ...(ms === undefined ? {} : { thinkingMs: ms }),
      };
      const kept: ChatMessage[] = [
        asked,
        {
          id: 2,
          role: "assistant",
          text: "Four.",
          code: [],
          tools: [],
          reasoning: { text: "Add two to two.", ms: ms ?? null },
          end,
          at: "2026-10-27T09:00:20.000Z",
        },
      ];
      await thread([asked], { ...writing, text: "" });
      const lines = [workingLine()];
      for (const next of [
        { messages: [asked], partial: writing, running: true },
        { messages: kept, partial: null, running: true },
        { messages: kept, partial: null, running: false },
      ]) {
        showNext(next);
        lines.push(workingLine() ?? firstStep().line);
      }

      expect(lines).toStrictEqual(["Thinking", line, line, line]);
    }
  );

  it("says from the first word how long it thought where the model shares none of it, the same once kept", async () => {
    const writing: ChatPartial = {
      text: "Four",
      code: [],
      tools: [],
      reasoning: "",
      thinkingMs: 7000,
    };
    const kept: ChatMessage[] = [
      asked,
      {
        id: 2,
        role: "assistant",
        text: "Four.",
        code: [],
        tools: [],
        reasoning: { text: "", ms: 7000 },
        end: "done",
        at: "2026-10-27T09:00:20.000Z",
      },
    ];
    await thread([asked], writing);
    const said = [answer()?.textContent];
    for (const running of [true, false]) {
      showNext({ messages: kept, partial: null, running });
      said.push(answer()?.textContent);
    }

    expect(said).toStrictEqual([
      expect.stringMatching(/^Thought for 7s/u),
      expect.stringMatching(/^Thought for 7s/u),
      expect.stringMatching(/^Thought for 7s/u),
    ]);
  });

  it.each([
    [
      "Thinking",
      "stopped to call something the thread draws no step of",
      true,
      "done",
    ],
    [undefined, "failed", false, "failed"],
    [undefined, "was cut off", false, "cut_off"],
  ] as const)(
    "says %s over a reply just kept that %s, before its turn ends",
    async (line, _, calls, end) => {
      await thread([asked], {
        text: "Four",
        code: [],
        tools: [],
        reasoning: "",
      });
      showNext({
        messages: [
          asked,
          {
            id: 2,
            role: "assistant",
            text: "Four.",
            code: [],
            tools: [],
            end,
            ...(calls ? { calls } : {}),
            at: "2026-10-27T09:00:20.000Z",
          },
        ],
        partial: null,
        running: true,
      });

      expect(workingLine()).toBe(line);
    }
  );

  it("keeps a brief thought its reader opened, for them to fold", async () => {
    const thinks: ChatPartial = {
      text: "",
      code: [],
      tools: [],
      reasoning: "Add two to two.",
      thinkingMs: 900,
    };
    await thread([asked], thinks);
    await openSteps();
    showNext({
      messages: [asked],
      partial: { ...thinks, text: "Four" },
      running: true,
    });

    expect(firstStep()).toMatchObject({ line: "Thought for 1s", open: true });
    await openSteps();
    expect(firstStep()).toMatchObject({ line: "Thought for 1s", open: false });
  });

  it("keeps the timeline at exactly five seconds and unfolds what Grasp thought", async () => {
    await thread([
      asked,
      {
        id: 2,
        role: "assistant",
        text: "Four.",
        code: [],
        tools: [],
        reasoning: { text: "Add two to two.", ms: 5000 },
        end: "done",
        at: "2026-10-27T09:00:05.000Z",
      },
    ]);
    const folded = firstStep();
    await openSteps();

    expect([folded, firstStep()]).toStrictEqual([
      { line: "Thought for 5s", open: false, shows: undefined },
      { line: "Thought for 5s", open: true, shows: "Add two to two." },
    ]);
  });

  it("adds up what each round thought, the same while it writes and once kept", async () => {
    const first: ChatMessage = {
      id: 2,
      role: "assistant",
      text: "Let me check.",
      code: [],
      tools: [],
      reasoning: { text: "Look it up.", ms: 5000 },
      end: "done",
      at: "2026-10-27T09:00:05.000Z",
    };
    // The second round has thought and is writing its words.
    await thread([asked, first], {
      text: "Fo",
      code: [],
      tools: [],
      reasoning: "Add two to two.",
      thinkingMs: 3000,
    });
    const writing = firstStep().line;
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await thread([
      asked,
      first,
      {
        id: 3,
        role: "assistant",
        text: "Four.",
        code: [],
        tools: [],
        reasoning: { text: "Add two to two.", ms: 3000 },
        end: "done",
        at: "2026-10-27T09:00:09.000Z",
      },
    ]);

    expect({ writing, saved: firstStep().line }).toStrictEqual({
      writing: "Thought for 8s",
      saved: "Thought for 8s",
    });
  });

  it("never says it worked less as the same run answers after its person decided a change it held: what it worked before the wait, then with the answer, never the wait", async () => {
    const held: ChatMessage = {
      id: 2,
      role: "assistant",
      text: "",
      code: [
        {
          callId: "call-1",
          code: "return 1;",
          description: "Putting the call-back in your calendar",
        },
      ],
      tools: [],
      reasoning: { text: "Put it in.", ms: 2000 },
      end: "done",
      at: "2026-10-27T09:00:09.000Z",
    };
    // Core keeps the step's result as it holds the change.
    const result: ChatMessage = {
      id: 3,
      role: "result",
      callId: "call-1",
      text: '{"pending":{"id":"held"}}',
      failed: false,
      at: "2026-10-27T09:00:09.000Z",
    };
    // Decided, its run still parked; then the same run answers the next
    // morning, its words arriving; then they are kept.
    const parked = await shownWith(
      [asked, held, result],
      null,
      new Map([["call-1", "done"]])
    );
    const answering = await shownWith(
      [asked, held, result],
      { text: "Done: it's in", code: [], tools: [], reasoning: "" },
      new Map()
    );
    const answered = await shownWith(
      [
        asked,
        held,
        result,
        {
          id: 4,
          role: "assistant",
          text: "Done: it's in your calendar.",
          code: [],
          tools: [],
          end: "done",
          durationMs: 3800,
          at: "2026-10-28T08:14:04.000Z",
        },
      ],
      null,
      new Map()
    );

    expect({ parked, answering, answered }).toStrictEqual({
      parked: "Worked for 9s",
      answering: "Worked for 9s",
      answered: "Worked for 13s",
    });
  });

  it("shows each file once, keeping the person's other bracketed text and omitting empty bubbles", async () => {
    const picture: ChatFile = {
      id: "a",
      name: "shot [1].png",
      type: "png",
      bytes: 42,
      createdAt: asked.at,
    };
    await thread([
      {
        ...asked,
        role: "user",
        text: "Read [Attachment 1] and [Attachment 2]",
        files: [picture],
      },
      {
        ...asked,
        role: "user",
        id: 2,
        text: "[Attachment 1]",
        files: [{ ...picture, id: "b" }],
      },
    ]);
    expect({
      pictures: [...document.querySelectorAll("li img")].map((node) =>
        node.getAttribute("src")
      ),
      words: [...document.querySelectorAll('[data-slot="bubble-content"]')].map(
        (node) => node.textContent
      ),
    }).toStrictEqual({
      pictures: [chatFilePath("chat", "a"), chatFilePath("chat", "b")],
      words: ["Read and [Attachment 2]"],
    });
  });

  it("shows a sent picture before the other files, opens it large, and shows its chip where it can't be read", async () => {
    await thread([
      {
        ...asked,
        role: "user",
        text: "[Attachment 1] [Attachment 2]",
        files: [
          {
            id: "a",
            name: "costs.csv",
            type: "csv",
            bytes: 42,
            createdAt: asked.at,
          },
          {
            id: "b",
            name: "roof.png",
            type: "png",
            bytes: 42,
            createdAt: asked.at,
          },
        ],
      },
    ]);
    expect(filesShown()).toStrictEqual(["Open roof.png", "costs.csv"]);

    await act(async () => {
      document
        .querySelector<HTMLElement>('[aria-label="Open roof.png"]')
        ?.click();
      await setImmediate();
    });
    const large = document.querySelector('[role="dialog"], dialog');
    expect({
      name: large?.querySelector("h2")?.textContent,
      picture: large?.querySelector("img")?.getAttribute("src"),
    }).toStrictEqual({ name: "roof.png", picture: chatFilePath("chat", "b") });

    await act(async () => {
      document.querySelector("li img")?.dispatchEvent(new Event("error"));
      document.querySelector<HTMLElement>('[aria-label="Close"]')?.click();
      await setImmediate();
    });
    await vi.waitFor(() => {
      expect(filesShown()).toStrictEqual(["roof.png", "costs.csv"]);
    });
  });

  it("draws a question on its way as the person's own at once, after the chat's last answer", async () => {
    const at = "2026-10-27T09:00:05.000Z";
    await thread(
      [
        asked,
        {
          id: 2,
          role: "assistant",
          text: "Four.",
          code: [],
          tools: [],
          end: "done",
          at,
        },
      ],
      null,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        text: "[Attachment 1] And 3 + 3?",
        mentions: [],
        files: [{ id: "f1", file: new File(["1,2"], "sums.csv") }],
        at,
        queues: false,
        key: "key-1",
        chatId: "chat",
        userId: "ada",
        told: { model: "openai/gpt-5" },
        asked: "",
        owner: "box",
        state: "sending",
      }
    );

    const rows = [...document.querySelectorAll("article")].map(
      (row) => `${row.getAttribute("aria-label") ?? "You"}: ${row.textContent}`
    );
    expect(rows).toStrictEqual([
      expect.stringMatching(/^You: What is 2 \+ 2\?/u),
      expect.stringMatching(/^Grasp: Four\./u),
      expect.stringMatching(/^You: sums\.csv.*And 3 \+ 3\?/u),
    ]);
  });

  it("draws a question asked again after it stopped once, its new answer after the one that stopped; the same words after an answer that ended are a new question", async () => {
    const at = "2026-10-27T09:00:05.000Z";
    const reply = (
      id: number,
      text: string,
      end: "done" | "cancelled"
    ): ChatMessage => ({
      id,
      role: "assistant",
      text,
      code: [],
      tools: [],
      end,
      at,
    });
    await thread([
      asked,
      reply(2, "Let me", "cancelled"),
      { ...asked, id: 3 },
      reply(4, "Four.", "done"),
      { ...asked, id: 5 },
      reply(6, "Still four.", "done"),
    ]);

    const rows = [...document.querySelectorAll("article")].map(
      (row) => `${row.getAttribute("aria-label") ?? "You"}: ${row.textContent}`
    );
    expect(rows).toStrictEqual([
      expect.stringMatching(/^You: What is 2 \+ 2\?/u),
      expect.stringMatching(/^Grasp: Let me.*Stopped/u),
      expect.stringMatching(/^Grasp: Four\./u),
      expect.stringMatching(/^You: What is 2 \+ 2\?/u),
      expect.stringMatching(/^Grasp: Still four\./u),
    ]);
  });

  it("answers a question asked again in a row of its own while it is written, and draws the same words with a file of their own as a new question", async () => {
    const at = "2026-10-27T09:00:05.000Z";
    const stopped: ChatMessage = {
      id: 2,
      role: "assistant",
      text: "Let me",
      code: [],
      tools: [],
      end: "failed",
      at,
    };
    await thread(
      [
        asked,
        stopped,
        {
          ...asked,
          id: 3,
          files: [
            {
              id: "f1",
              name: "sums.csv",
              type: "csv",
              bytes: 3,
              createdAt: at,
            },
          ],
        },
        { ...stopped, id: 4 },
        { ...asked, id: 5 },
      ],
      { text: "Four", code: [], tools: [], reasoning: "" }
    );

    const rows = [...document.querySelectorAll("article")].map(
      (row) => `${row.getAttribute("aria-label") ?? "You"}: ${row.textContent}`
    );
    expect(rows).toStrictEqual([
      expect.stringMatching(/^You: What is 2 \+ 2\?/u),
      expect.stringMatching(/^Grasp: Let me/u),
      expect.stringMatching(/^You: sums\.csv.*What is 2 \+ 2\?/u),
      expect.stringMatching(/^Grasp: Let me/u),
      // The answer being written: a row of its own.
      expect.stringMatching(/^Grasp/u),
    ]);
  });

  it("draws a question asked again after it stopped, on its way, with no second bubble, its answer coming under the one that stopped", async () => {
    const at = "2026-10-27T09:00:05.000Z";
    await thread(
      [
        asked,
        {
          id: 2,
          role: "assistant",
          text: "Let me",
          code: [],
          tools: [],
          end: "cancelled",
          at,
        },
      ],
      null,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        text: asked.text,
        mentions: [],
        files: [],
        at,
        queues: false,
        key: "key-1",
        chatId: "chat",
        userId: "ada",
        told: { model: "openai/gpt-5" },
        asked: "",
        owner: "box",
        state: "sending",
      }
    );

    const rows = [...document.querySelectorAll("article")].map(
      (row) => row.getAttribute("aria-label") ?? "You"
    );
    expect(rows).toStrictEqual(["You", "Grasp", "Grasp"]);
  });

  it("numbers the web pages its own search found, and leaves every other link as it was", async () => {
    await thread([
      asked,
      ...searchOf(2, { query: "Amsterdam weather" }, [weather, river, unused]),
      answerBy(
        4,
        `Dry. ([Forecast](${weather.url}), [River levels](${river.url})) It is [sunny](${weather.url}), see [the docs](https://docs.example.com/). \`[code](${unused.url})\``
      ),
      questionOf(5, "Tomorrow?"),
      answerBy(6, `[Tomorrow](${weather.url})`),
    ]);

    await expect(answerWords()).resolves.toStrictEqual([
      `Dry. 1 2 It is sunny1, see the docs. [code](${unused.url})`,
      "Tomorrow",
    ]);
    expect(
      [
        ...document.querySelectorAll('[data-slot="message-response"] a[href]'),
      ].map((link) => [
        link.textContent,
        link.getAttribute("aria-label"),
        link.getAttribute("href"),
        link.getAttribute("target"),
        link.getAttribute("rel"),
      ])
    ).toStrictEqual([
      ["1", "Source 1: Forecast", weather.url, "_blank", "noopener noreferrer"],
      [
        "2",
        "Source 2: River levels",
        river.url,
        "_blank",
        "noopener noreferrer",
      ],
      ["1", "Source 1: Forecast", weather.url, "_blank", "noopener noreferrer"],
    ]);
  });

  it("cites a page by its short ID as by its address, never leads to an ID, and copies addresses", async () => {
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue();
    await thread([
      asked,
      ...searchOf(2, { queries: ["weather"] }, [
        { ...weather, id: "w1" },
        { ...river, id: "w2" },
        { ...unused, id: "w3" },
        { ...unused, url: "https://example.com/other", id: "w3" },
      ]),
      answerBy(
        4,
        `It is sunny [1](w1). Rivers are low [2](${river.url}). Both [3](w3) unknown [4](w99).`
      ),
      questionOf(5, "Tomorrow?"),
      answerBy(6, "The same [1](w1)."),
    ]);

    await expect(answerWords()).resolves.toStrictEqual([
      "It is sunny 1. Rivers are low 2. Both 3 unknown [4].",
      "The same [1].",
    ]);
    expect(
      [...document.querySelectorAll('[data-slot="message-response"] a')].map(
        (link) => [link.getAttribute("aria-label"), link.getAttribute("href")]
      )
    ).toStrictEqual([
      ["Source 1: Forecast", weather.url],
      ["Source 2: River levels", river.url],
    ]);
    await act(async () => {
      document
        .querySelector<HTMLElement>('button[aria-label="Copy the answer"]')
        ?.click();
      await Promise.resolve();
    });
    const copied = writeText.mock.calls;
    vi.restoreAllMocks();

    expect(copied).toStrictEqual([
      [
        String.raw`It is sunny [1](${weather.url}). Rivers are low [2](${river.url}). Both 3 unknown \[4\].`,
      ],
    ]);
  });

  it("cites no page of a search that failed", async () => {
    await thread([
      asked,
      ...searchOf(2, { query: "weather" }, [weather], true),
      answerBy(4, `It is [sunny](${weather.url}).`),
    ]);

    await expect(answerWords()).resolves.toStrictEqual(["It is sunny."]);
    expect(document.querySelector("a[href]")).toBeNull();
    expect(sourcesButton()).toBeUndefined();
  });

  it("cites no page a later turn's search found under the same call", async () => {
    const reply = `It is [sunny](${weather.url}).`;
    await thread([
      asked,
      ...searchOf(2, { query: "weather" }, [], true, "call_0"),
      answerBy(4, reply),
      questionOf(5, "And now?"),
      ...searchOf(6, { query: "weather" }, [weather], false, "call_0"),
      answerBy(8, reply),
    ]);
    await answerWords();

    expect(
      [...document.querySelectorAll('article[aria-label="Grasp"]')].map(
        (each) => [
          each.querySelector('[data-slot="message-response"]')?.textContent,
          each.querySelectorAll('[aria-label^="Source "]').length,
          each.textContent.includes("Source (1)"),
        ]
      )
    ).toStrictEqual([
      ["It is sunny.", 0, false],
      ["It is sunny1.", 1, true],
    ]);
  });

  it.each([
    "[1](https://weather.example.com/to",
    "([Forecast](https://weather.exa",
    "https://weather.",
    "[1](w",
    "[1](w1",
  ])("shows nothing of a citation still being written: %s", async (coming) => {
    // With less motion all there is shows at once, the last word too.
    vi.spyOn(window, "matchMedia").mockImplementation((query) =>
      Object.assign(new EventTarget(), {
        matches: query === "(prefers-reduced-motion: reduce)",
        media: query,
        onchange: null,
        addListener: vi.fn<() => void>(),
        removeListener: vi.fn<() => void>(),
      })
    );
    await thread(
      [asked, ...searchOf(2, { query: "weather" }, [{ ...weather, id: "w1" }])],
      {
        text: `It is sunny. ${coming}`,
        reasoning: "",
        code: [],
        tools: [],
      }
    );

    const words = await answerWords();
    vi.restoreAllMocks();

    expect(words).toStrictEqual(["It is sunny."]);
  });

  it("keeps all the pages its searches found behind one button, those it cites first", async () => {
    await thread([
      asked,
      ...searchOf(2, { query: "weather" }, [unused, weather]),
      ...searchOf(4, { query: "rivers" }, [weather, river]),
      answerBy(
        6,
        `Dry. [Rivers](${river.url}) are low, and it is sunny ([1](${weather.url})).`
      ),
    ]);
    await answerWords();
    const before = sourceLinks();
    const button = sourcesButton();
    await act(async () => {
      button?.click();
      await Promise.resolve();
    });

    expect({
      before,
      button: button?.textContent,
      links: sourceLinks(),
    }).toStrictEqual({
      before: [],
      button: "Sources (3)",
      links: [
        ["1, rivers.example.org, River levels", river.url],
        ["2, weather.example.com, Forecast", weather.url],
        ["example.com, Unused", unused.url],
      ],
    });
  });

  it("names a running web search by its first question on its one line, and by all of them in the work it opens to", async () => {
    const [call] = searchOf(
      2,
      { queries: ["Rutte today", "NATO summit", "Kyiv"] },
      []
    );
    await thread(
      [asked, ...(call === undefined ? [] : [call])],
      null,
      [],
      undefined,
      false
    );
    const line = workingLine();
    await openSteps();

    expect({ line, steps: stepLines() }).toStrictEqual({
      line: "Searching the web for Rutte today",
      steps: ["Searching the web for Rutte today, NATO summit, and Kyiv"],
    });
  });

  const nato = {
    title: "",
    url: "https://www.nato.int/1",
    host: "www.nato.int",
  };
  const nos = { title: "", url: "https://nos.nl/1", host: "nos.nl" };
  const others = [
    weather,
    river,
    unused,
    { ...nos, host: "bbc.com", url: "https://bbc.com/" },
  ];

  it.each([
    [[nato], "Reading nato.int"],
    [
      [nato, nos, { ...nato, url: "https://www.nato.int/2" }],
      "Reading nato.int and nos.nl",
    ],
    [[nato, nos, weather], "Reading nato.int, nos.nl and 1 more"],
    [[nato, nos, ...others], "Reading nato.int, nos.nl and 4 more"],
    [[{ ...nato, url: "http://www.nato.int/1" }], "Thinking"],
    [[], "Thinking"],
  ])(
    "says which sites it reads once a web search found them (case %#)",
    async (webSources, line) => {
      const searched = [asked, ...searchOf(2, { query: "NATO" }, webSources)];
      await thread(searched, null, [], undefined, false);

      expect(workingLine()).toBe(line);
    }
  );

  it("goes on saying which sites it reads while it thinks, until its first word", async () => {
    const searched = [asked, ...searchOf(2, { query: "NATO" }, [nato, nos])];
    const partial = {
      text: "",
      reasoning: "**Comparing**\n\n",
      code: [],
      tools: [],
    };
    await thread(searched, partial);
    const thinking = { line: workingLine(), turns: thinkingWords() };
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await thread(searched, { ...partial, text: "They met today. " });

    expect({
      thinking,
      writes: answer()?.textContent.includes("Reading"),
    }).toStrictEqual({
      thinking: { line: "Reading nato.int and nos.nl", turns: undefined },
      writes: false,
    });
  });

  it.each([
    ["a search that failed", searchOf(2, {}, [nato], true)],
    [
      "a search it went on from",
      [
        ...searchOf(2, {}, [nato]),
        {
          id: 4,
          role: "assistant",
          text: "Wait.",
          tools: [],
          end: "done",
          calls: true,
          at: asked.at,
          code: [{ callId: "sum", code: "2 + 2", description: "" }],
        },
        {
          id: 5,
          role: "result",
          callId: "sum",
          text: "{}",
          failed: false,
          at: asked.at,
        },
      ] satisfies ChatMessage[],
    ],
  ])("says nothing of the sites of %s", async (_, messages) => {
    await thread([asked, ...messages], null, [], undefined, false);

    expect(workingLine()).toBe("Thinking");
  });

  it("says what a web search looked for, whether one question or a few", async () => {
    await thread([
      asked,
      ...searchOf(2, { query: "Amsterdam weather" }, []),
      ...searchOf(4, { queries: ["river levels"] }, []),
      ...searchOf(6, { queries: ["Rutte today", "NATO summit", "Kyiv"] }, []),
      // Of one that Grasp kept a query back of, what went out.
      ...searchOf(8, { queries: ["Celeste news", "tides today"] }, []).map(
        (message) =>
          message.role === "result"
            ? { ...message, webQueries: ["tides today"] }
            : message
      ),
      answerBy(10, "Done."),
    ]);
    await openSteps();

    expect(
      stepLines().filter(
        (line) => line?.startsWith("Searched the web") === true
      )
    ).toStrictEqual([
      "Searched the web for Amsterdam weather",
      "Searched the web for river levels",
      "Searched the web for Rutte today, NATO summit, and Kyiv",
      "Searched the web for tides today",
    ]);
  });

  it("says what each call of Grasp's tools did in one line", async () => {
    const at = "2026-10-27T09:00:05.000Z";
    await thread([
      asked,
      {
        id: 2,
        role: "assistant",
        text: "",
        code: [],
        tools: [
          {
            callId: "write",
            tool: "writeFile",
            codeBefore: 0,
            input: {
              app: "app_1",
              files: { "src/routes/index.tsx": "export default" },
            },
          },
          {
            callId: "search",
            tool: "searchBrain",
            codeBefore: 0,
            input: { question: "expense policy" },
          },
          {
            callId: "skill",
            tool: "skillsSelect",
            codeBefore: 0,
            input: { task: "Summarise the board pack" },
          },
          {
            callId: "other",
            tool: "someNewTool",
            codeBefore: 0,
            input: {},
          },
        ],
        end: "done",
        at,
      },
      {
        id: 3,
        role: "result",
        callId: "write",
        text: '{"returned":{"changed":["src/routes/index.tsx"]}}',
        failed: false,
        at,
      },
    ]);
    await openSteps();
    const lines = stepLines();

    expect({
      lines,
      stopped: document
        .querySelectorAll("li")[1]
        ?.textContent.includes(", Stopped"),
      code: document.body.textContent.includes("code step"),
    }).toStrictEqual({
      // The search has no result yet, and Grasp has stopped: it never ran.
      // A tool with no words of its own says that a step was taken, never its name.
      lines: [
        "Wrote src/routes/index.tsx",
        "Searching the brain for expense policy",
        "Looking for a skill",
        "Taking a step",
      ],
      stopped: true,
      code: false,
    });
  });

  it("shows every line of an answer's work in order and keeps a waiting step in view while the work is closed", async () => {
    const at = "2026-10-27T09:00:05.000Z";
    await thread(
      [
        asked,
        {
          id: 2,
          role: "assistant",
          text: "",
          reasoning: {
            text: "**Checking the invoices**\nI'll look them up first.",
            ms: 2000,
          },
          code: [
            { callId: "count", code: "return 12;", description: "" },
            {
              callId: "send",
              code: "await tools.mailSend();",
              description: "",
            },
          ],
          tools: [
            {
              callId: "search",
              tool: "searchBrain",
              codeBefore: 0,
              input: { question: "open invoices" },
            },
            {
              callId: "read",
              tool: "readFile",
              codeBefore: 1,
              input: { app: "app_1", path: "notes.md" },
            },
          ],
          end: "done",
          at,
        },
        {
          id: 3,
          role: "result",
          callId: "search",
          text: '{"returned":[]}',
          failed: false,
          at,
        },
        {
          id: 4,
          role: "result",
          callId: "count",
          text: '{"returned":12}',
          failed: false,
          at,
        },
        {
          id: 5,
          role: "result",
          callId: "read",
          text: "The file could not be read.",
          failed: true,
          at,
        },
      ],
      null,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      // The last code step's call waits for the person's OK.
      new Map([["send", "waiting"]])
    );
    const closed = {
      line: firstStep().line,
      kept: stepLines(),
      // Each step's line as it reads: that it waits, to a screen reader
      // alone, as the card under the answer says what waits.
      says: [...document.querySelectorAll("li")].map(
        (each) => each.textContent
      ),
    };
    await openSteps();
    const opened = stepLines();
    const failed = [...document.querySelectorAll("li")].find((each) =>
      each.textContent.includes("notes.md")
    );

    expect({
      closed,
      opened,
      waiting: [...document.querySelectorAll('[data-slot="work-line"]')].some(
        (each) => each.textContent.includes("Ran a code step, Waiting for you")
      ),
      // Stephen, who waits, stands before that step alone.
      heads: [...document.querySelectorAll("li")]
        .filter(
          (each) =>
            each.querySelector(":scope > [aria-hidden] [data-soul=stephen]") !==
            null
        )
        .map(
          (each) => each.querySelector('[data-slot="work-line"]')?.textContent
        ),
      failedSays: failed?.textContent,
    }).toStrictEqual({
      // The folded heading says why the work paused.
      closed: {
        // The work waits on the person, and its line says so.
        line: "Waiting for you",
        kept: [],
        says: [],
      },
      waiting: true,
      heads: ["Ran a code step, Waiting for you"],
      opened: [
        "Searched the brain for open invoices",
        "Ran a code step",
        "Read notes.md",
        "Ran a code step",
        "Reasoning",
      ],
      failedSays: "Read notes.md, Didn't work",
    });
  });

  it("thinks before the first word", async () => {
    const mail: ChatMessage = {
      id: 1,
      role: "user",
      text: "Hi, what do 20 desks cost?",
      at: "2026-10-27T09:00:00.000Z",
    };
    await thread([mail], null, [], undefined, false);

    expect(document.body.textContent).toContain("Thinking");
  });

  it("shows a Soul's hello as a message of its own, with one set of actions for the whole answer", async () => {
    const hello: Parameters<typeof thread> = [
      [
        { ...asked, text: "Hi" },
        {
          id: 2,
          role: "assistant",
          text: "Hi, I'm Ada 👋\n\nI write your quotes.",
          code: [],
          tools: [],
          end: "done",
          at: asked.at,
        },
      ],
    ];
    // The Soul is the last of what `thread` takes.
    hello[14] = { name: "Ada", hue: "coral", shape: "pill" };
    await thread(...hello);

    expect({
      said: [...document.querySelectorAll('[data-slot="bubble-content"]')].map(
        (node) => node.textContent
      ),
      actions: document.querySelectorAll('article button[aria-label="More"]')
        .length,
    }).toStrictEqual({
      said: ["Hi", "Hi, I'm Ada 👋", "I write your quotes."],
      // The question's own, and the answer's once.
      actions: 2,
    });
  });

  it("leaves a Soul's hello where it stood, with no head beside it, as more comes, and says once that it was stopped", async () => {
    const partial: ChatPartial = {
      text: "Hi, I'm Ada 👋",
      code: [],
      tools: [],
      reasoning: "",
    };
    const hello: Parameters<typeof thread> = [[asked], partial];
    // The Soul is the last of what `thread` takes.
    hello[14] = { name: "Ada", hue: "coral", shape: "pill" };
    await thread(...hello);
    const before = firstSaid();
    showNext({
      messages: [asked],
      partial: { ...partial, text: `${partial.text}\n\nI write your quotes.` },
      running: true,
    });
    await vi.waitFor(() => {
      expect(firstSaid()?.textContent).toBe("Hi, I'm Ada 👋");
    });
    const split = {
      same: firstSaid() === before,
      says: firstSaid()?.textContent,
    };
    showNext({
      messages: [
        asked,
        {
          id: 2,
          role: "assistant",
          text: `${partial.text}\n\nI write your quotes.`,
          code: [],
          tools: [],
          end: "cancelled",
          at: asked.at,
        },
      ],
      partial: null,
      running: false,
    });

    expect({
      split,
      heads: document.querySelectorAll('article [data-slot="soul-head"]')
        .length,
      stopped: document.querySelectorAll('[data-slot="message-stopped"]')
        .length,
    }).toStrictEqual({
      split: { same: true, says: "Hi, I'm Ada 👋" },
      heads: 0,
      stopped: 1,
    });
  });

  it("hides the work summary in a Soul's chat, while still showing what waits or failed", async () => {
    const at = "2026-10-27T09:00:05.000Z";
    const soul: ThreadSoul = {
      name: "Ada",
      hue: "coral",
      shape: "pill",
    };
    const question: ChatMessage = {
      id: 1,
      role: "user",
      text: "Check my mail",
      at: "2026-10-27T09:00:00.000Z",
    };

    // Completed work in a Soul's chat has no "Worked for ..." summary.
    await thread(
      [
        question,
        {
          id: 2,
          role: "assistant",
          text: "All clear.",
          code: [],
          tools: [
            {
              callId: "search",
              tool: "searchBrain",
              codeBefore: 0,
              input: { question: "mail" },
            },
          ],
          end: "done",
          at,
        },
        {
          id: 3,
          role: "result",
          callId: "search",
          text: '{"returned":[]}',
          failed: false,
          at,
        },
      ],
      null,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      soul
    );
    const doneSteps = document.querySelectorAll(
      '[aria-label="What Grasp did"]'
    ).length;

    // Waiting work in a Soul's chat still shows "Waiting for you".
    await act(async () => {
      root?.unmount();
      document.body.innerHTML = "";
      await Promise.resolve();
    });
    await thread(
      [
        question,
        {
          id: 2,
          role: "assistant",
          text: "",
          code: [
            {
              callId: "send",
              code: "await tools.mailSend();",
              description: "",
            },
          ],
          tools: [],
          end: "done",
          at,
        },
      ],
      null,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new Map([["send", "waiting"]]),
      undefined,
      undefined,
      soul
    );
    const waitingLine = firstStep().line;

    // A failed step in a Soul's chat still shows its summary so the person can inspect it.
    await act(async () => {
      root?.unmount();
      document.body.innerHTML = "";
      await Promise.resolve();
    });
    await thread(
      [
        question,
        {
          id: 2,
          role: "assistant",
          text: "Could not read that file.",
          code: [],
          tools: [
            {
              callId: "read",
              tool: "readFile",
              codeBefore: 0,
              input: { app: "app_1", path: "notes.md" },
            },
          ],
          end: "done",
          at,
        },
        {
          id: 3,
          role: "result",
          callId: "read",
          text: "The file could not be read.",
          failed: true,
          at,
        },
      ],
      null,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      soul
    );
    const failedSteps = document.querySelectorAll(
      '[aria-label="What Grasp did"]'
    ).length;

    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "performance",
      ],
    });
    try {
      const readFailed: ChatMessage[] = [
        question,
        {
          id: 2,
          role: "assistant",
          text: "",
          code: [],
          tools: [
            {
              callId: "read",
              tool: "readFile",
              codeBefore: 0,
              input: { app: "app_1", path: "notes.md" },
            },
          ],
          end: "done",
          at,
        },
        {
          id: 3,
          role: "result",
          callId: "read",
          text: "The file could not be read.",
          failed: true,
          at,
        },
      ];
      // It goes on after that: its own line says so, and the summary waits
      // until the last word is out, even once the turn itself is over.
      showNext({
        messages: readFailed,
        partial: { text: "I could not", code: [], tools: [], reasoning: "" },
        running: true,
      });
      const whileItWrites = document.querySelectorAll(
        '[aria-label="What Grasp did"]'
      ).length;
      showNext({
        messages: [
          ...readFailed,
          {
            id: 4,
            role: "assistant",
            text: "I could not read that file right now.",
            code: [],
            tools: [],
            end: "done",
            at,
          },
        ],
        partial: null,
        running: false,
      });
      const whileWordsCome = document.querySelectorAll(
        '[aria-label="What Grasp did"]'
      ).length;
      pass(2000);
      const afterLastWord = document.querySelectorAll(
        '[aria-label="What Grasp did"]'
      ).length;

      expect({
        doneSteps,
        waitingLine,
        failedSteps,
        whileItWrites,
        whileWordsCome,
        afterLastWord,
      }).toStrictEqual({
        doneSteps: 0,
        waitingLine: "Waiting for you",
        failedSteps: 1,
        whileItWrites: 0,
        whileWordsCome: 0,
        afterLastWord: 1,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("defers a closed work summary after approval in a Soul's chat until the last word, keeping open details visible", async () => {
    const at = "2026-10-27T09:00:05.000Z";
    const soul: ThreadSoul = {
      name: "Ada",
      hue: "coral",
      shape: "pill",
    };
    const question: ChatMessage = {
      id: 1,
      role: "user",
      text: "Send that mail",
      at: "2026-10-27T09:00:00.000Z",
    };
    const heldStep: ChatMessage = {
      id: 2,
      role: "assistant",
      text: "",
      code: [
        {
          callId: "send",
          code: "await tools.mailSend();",
          description: "",
        },
      ],
      tools: [],
      end: "done",
      at,
    };
    const heldResult: ChatMessage = {
      id: 3,
      role: "result",
      callId: "send",
      text: '{"returned":true}',
      failed: false,
      at,
    };
    const finished: ChatMessage = {
      id: 4,
      role: "assistant",
      text: "Done, I sent the email for you.",
      code: [],
      tools: [],
      end: "done",
      at,
    };

    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "performance",
      ],
    });
    try {
      // Open and close the waiting steps, then approve: the closed summary
      // waits until the last word is out.
      await thread(
        [question, heldStep],
        null,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        new Map([["send", "waiting"]]),
        undefined,
        undefined,
        soul
      );
      await openSteps();
      await openSteps();
      showNext({
        messages: [question, heldStep, heldResult],
        partial: { text: "Done", code: [], tools: [], reasoning: "" },
        running: true,
        held: new Map(),
      });
      const closedWhileWriting = document.querySelectorAll(
        '[aria-label="What Grasp did"]'
      ).length;
      showNext({
        messages: [question, heldStep, heldResult, finished],
        partial: null,
        running: false,
        held: new Map(),
      });
      const closedWhileWordsCome = document.querySelectorAll(
        '[aria-label="What Grasp did"]'
      ).length;
      pass(2000);
      const closedAfterLastWord = document.querySelectorAll(
        '[aria-label="What Grasp did"]'
      ).length;

      // Left open through approval: the details stay visible while it answers.
      act(() => {
        root?.unmount();
      });
      document.body.replaceChildren();
      await thread(
        [question, heldStep],
        null,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        new Map([["send", "waiting"]]),
        undefined,
        undefined,
        soul
      );
      await openSteps();
      showNext({
        messages: [question, heldStep, heldResult],
        partial: { text: "Done", code: [], tools: [], reasoning: "" },
        running: true,
        held: new Map(),
      });
      const openWhileWriting = {
        open: firstStep().open,
        steps: stepLines(),
      };
      showNext({
        messages: [question, heldStep, heldResult, finished],
        partial: null,
        running: false,
        held: new Map(),
      });
      const openWhileWordsCome = firstStep().open;

      expect({
        closedWhileWriting,
        closedWhileWordsCome,
        closedAfterLastWord,
        openWhileWriting,
        openWhileWordsCome,
      }).toStrictEqual({
        closedWhileWriting: 0,
        closedWhileWordsCome: 0,
        closedAfterLastWord: 1,
        openWhileWriting: { open: true, steps: ["Ran a code step"] },
        openWhileWordsCome: true,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens a step that didn't work to one plain sentence of why, and only where there is one", async () => {
    const at = "2026-10-27T09:00:05.000Z";
    const failed = (
      id: number,
      callId: string,
      status: string,
      error: string
    ) => ({
      id,
      role: "result" as const,
      callId,
      text: JSON.stringify({ status, error }),
      failed: true,
      at,
    });
    await thread([
      asked,
      {
        id: 2,
        role: "assistant",
        text: "Here is what I found.",
        code: [
          { callId: "look", code: "return 1;", description: "" },
          { callId: "slow", code: "return 2;", description: "" },
          { callId: "own", code: "return 3;", description: "" },
        ],
        tools: [
          {
            callId: "ask",
            tool: "someNewTool",
            codeBefore: 3,
            input: {},
          },
        ],
        end: "done",
        at,
      },
      // As core gives a run its sandbox couldn't start.
      failed(
        3,
        "look",
        "crashed",
        "Script error:\nScript sandbox failed: Remote sandbox failed: The sandbox that runs code isn't available right now.\n\nNo tool calls were made."
      ),
      failed(4, "slow", "wall_expired", "Script error:\nScript timed out: 30s"),
      // The code's own error: nothing a person could use.
      failed(
        5,
        "own",
        "threw",
        "Script error:\nTypeError: rows.map is not a function\n    at run (script.ts:3:7)"
      ),
      // A tool core refused, in core's words, as it passed them on.
      failed(
        6,
        "ask",
        "threw",
        "Error: You can't read this calendar.\n    at call (agent-tools.ts:9:1)"
      ),
    ]);
    const closed = stepLines();
    await openSteps();
    const steps = [
      ...document.querySelectorAll<HTMLElement>(
        'section[aria-label="What Grasp did"] li'
      ),
    ];
    await act(async () => {
      for (const step of steps) {
        step.querySelector<HTMLElement>("button[aria-expanded]")?.click();
      }
      await Promise.resolve();
    });

    expect({
      closed,
      steps: steps.map((step) => ({
        says: step.textContent,
        opens: step.querySelector("button[aria-expanded]") !== null,
      })),
    }).toStrictEqual({
      // The answer went on: nothing of the steps in view while the work is closed.
      closed: [],
      steps: [
        {
          says: "Ran a code step, Didn't workGrasp couldn't run this step right now.",
          opens: true,
        },
        {
          says: "Ran a code step, Didn't workThis step took too long, so Grasp stopped it.",
          opens: true,
        },
        { says: "Ran a code step, Didn't work", opens: false },
        {
          says: "Took a step, Didn't workYou can't read this calendar.",
          opens: true,
        },
      ],
    });
  });

  it("lists the calls a code step's code made in its detail, in order, each with how it ended", async () => {
    const at = "2026-10-27T09:00:05.000Z";
    const call = (
      id: number,
      method: string,
      outcome: ChatToolEvent["outcome"]
    ): ChatToolEvent => ({
      id,
      callId: "run",
      method,
      target: null,
      summary: {},
      outcome,
      reason: outcome === "refused" ? "agent.permission_denied" : null,
      at,
    });
    await thread(
      [
        asked,
        {
          id: 2,
          role: "assistant",
          text: "",
          code: [
            {
              callId: "run",
              code: "await tools.brainRecall();",
              description: "",
            },
          ],
          tools: [],
          end: "done",
          at,
        },
        {
          id: 3,
          role: "result",
          callId: "run",
          text: '{"returned":null}',
          failed: false,
          at,
        },
      ],
      null,
      [
        call(1, "brain.recall", "ok"),
        call(2, "connections.call", "refused"),
        // Held once, and decided since: its step holds nothing for the person now.
        call(3, "connections.call", "pending"),
      ]
    );
    await openSteps();
    const triggers = answer()?.querySelectorAll<HTMLButtonElement>(
      "li button[aria-expanded]"
    );
    expect([...(triggers ?? [])].map((button) => spoken(button))).toStrictEqual(
      ["Ran a code step", "Used a connection, 2 calls, Refused"]
    );
    await act(async () => {
      for (const button of triggers ?? []) {
        button.click();
      }
      await Promise.resolve();
    });
    expect(
      [...document.querySelectorAll("li li")].map((each) => each.textContent)
    ).toStrictEqual([
      "Looked in the brain",
      "Used a connection, Refused",
      "Used a connection",
    ]);
  });

  it("shows narration, then branded calls across scripts, without exposing their inputs or results", async () => {
    const at = "2026-10-27T09:00:05.000Z";
    const messages: ChatMessage[] = [asked];
    for (const callId of ["one", "two"]) {
      messages.push(
        {
          id: messages.length + 1,
          role: "assistant",
          at,
          end: "done",
          tools: [],
          text: callId === "one" ? "Checking the inbox." : "",
          code: [{ callId, description: "", code: "private script" }],
        },
        {
          id: messages.length + 2,
          role: "result",
          callId,
          at,
          failed: false,
          text: '{"returned":"private result"}',
        }
      );
    }
    const calls: ChatToolEvent[] = Array.from({ length: 46 }, (_, id) => ({
      id,
      callId: id < 23 ? "one" : "two",
      at,
      method: "connections.call",
      outcome: "ok",
      reason: null,
      target: null,
      summary: {
        connectionId: "inbox",
        action: "get_inbox_conversation",
        query: "private query",
      },
    }));
    const names = new Map([
      ["inbox", { provider: "lemlist", name: "Lemlist", logo: null }],
    ]);
    await thread(
      messages,
      {
        text: "",
        code: [],
        tools: [
          {
            callId: "describe",
            tool: "connectionsDescribe",
            codeBefore: 0,
            input: { connection: "inbox", actions: ["private input"] },
          },
        ],
        reasoning: "",
      },
      calls,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      names
    );
    const live = stepLines();
    await openSteps();
    const group = answer()?.querySelector<HTMLButtonElement>("li button");
    expect({
      live,
      group: spoken(group),
      expanded: group?.getAttribute("aria-expanded"),
    }).toStrictEqual({
      live: ["Checking the inbox."],
      group: "Used Lemlist, 46 calls",
      expanded: "false",
    });
    await act(async () => {
      group?.click();
      await Promise.resolve();
    });
    const rows = [...document.querySelectorAll('li [data-slot="work-line"]')];
    expect(rows.map((row) => spoken(row))).toStrictEqual([
      "Used Lemlist, 46 calls",
      "Get Inbox Conversation, 46 calls",
      "Checking a connected app",
    ]);
    const marks = rows.map((row) =>
      row.closest("li")?.querySelector("img")?.getAttribute("src")
    );
    expect(marks[0]).toBe(logoOf("lemlist", null));
    expect(new Set(marks).size).toBe(1);
    expect(answer()?.textContent).not.toContain("private");
  });

  it("shows what waits for the person in the last answer, under its words", async () => {
    await thread(
      [
        asked,
        {
          id: 2,
          role: "assistant",
          text: "Both wait for your OK.",
          code: [],
          tools: [],
          end: "done",
          at: "2026-10-27T09:00:05.000Z",
        },
      ],
      null,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      <p>2 things wait for your OK</p>
    );

    expect(answer()?.textContent).toContain(
      "Both wait for your OK.2 things wait for your OK"
    );
  });

  it("says on its one line the step Grasp is at while it works", async () => {
    await thread([asked], {
      text: "",
      code: [],
      tools: [
        {
          callId: "search",
          tool: "searchBrain",
          codeBefore: 0,
          input: { question: "open invoices" },
        },
      ],
      reasoning: "",
    });

    expect(workingLine()).toBe("Searching the brain for open invoices");
  });

  it("opens a code step to where it read from, by the names the person knows, and nothing it logged or returned", async () => {
    const at = "2026-10-27T09:00:05.000Z";
    await thread(
      [
        asked,
        {
          id: 2,
          role: "assistant",
          text: "",
          code: [
            {
              callId: "run",
              code: "return await tools.gmailList();",
              description: "",
            },
          ],
          tools: [],
          end: "done",
          at,
        },
        {
          id: 3,
          role: "result",
          callId: "run",
          text: JSON.stringify({
            readFrom: [
              "connection conn-1 (messages.list)",
              "connection conn-2",
              "connection conn-3",
            ],
            logs: ["Reading the inbox", "Found 2"],
            returned: { unread: 2, from: ["Acme", "Globex"] },
            cut: true,
          }),
          failed: false,
          at,
        },
      ],
      null,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new Map([["conn-1", { name: "Gmail", provider: "gmail", logo: null }]])
    );
    await openSteps();
    await act(async () => {
      document.querySelector<HTMLElement>("li button[aria-expanded]")?.click();
      await Promise.resolve();
    });

    expect(document.querySelector("li")?.textContent).toBe(
      "Ran a code stepRead from Gmail and 2 connections"
    );
  });

  it("shows a response's tool calls and code steps in the order it made them", async () => {
    const at = "2026-10-27T09:00:05.000Z";
    const done = (id: number, callId: string): ChatMessage => ({
      id,
      role: "result",
      callId,
      text: '{"returned":null}',
      failed: false,
      at,
    });
    await thread([
      asked,
      {
        id: 2,
        role: "assistant",
        text: "",
        code: [
          {
            callId: "call",
            code: "await tools.buildCall({ app: 'app_1', method: 'notes.list' })",
            description: "",
          },
        ],
        tools: [
          {
            callId: "write",
            tool: "writeFile",
            codeBefore: 0,
            input: {
              app: "app_1",
              files: { "src/routes/index.tsx": "", "app.ts": "" },
            },
          },
          {
            callId: "edit",
            tool: "editFile",
            codeBefore: 1,
            input: { app: "app_1", path: "app.ts" },
          },
        ],
        end: "done",
        at,
      },
      done(3, "write"),
      done(4, "call"),
      done(5, "edit"),
    ]);

    await openSteps();

    expect(stepLines()).toStrictEqual([
      "Wrote 2 files",
      "Ran a code step",
      "Edited app.ts",
    ]);
  });

  it("shows an answer as it is written, busy until it is kept, then done, with Ask again under it and nothing said to have failed", async () => {
    await thread([asked], {
      text: "It adds up.\n\nFour, as **two** and two.",
      code: [],
      tools: [],
      reasoning: "",
    });
    await vi.waitFor(() => {
      expect(answer()?.textContent).toContain("It adds up.");
    });
    const writing = {
      status: answer()?.dataset.status,
      words: answer()?.textContent.includes("It adds up."),
    };
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await thread([
      asked,
      {
        id: 2,
        role: "assistant",
        text: "Four, as **two** and two.",
        code: [],
        tools: [],
        end: "done",
        at: "2026-10-27T09:00:05.000Z",
      },
    ]);

    expect({
      writing,
      kept: {
        status: answer()?.dataset.status,
        again:
          answer()?.querySelector('button[aria-label="Ask again"]') !== null,
        failed: answer()?.querySelectorAll('[role="alert"]').length,
      },
    }).toStrictEqual({
      writing: { status: "streaming", words: true },
      kept: { status: "done", again: true, failed: 0 },
    });
  });

  it("draws a question sent again in the words of one a stop withdrew as a question of its own, its answer under it, the withdrawn one still saying it wasn't answered", async () => {
    await thread(
      [
        asked,
        {
          id: 2,
          role: "assistant",
          text: "",
          code: [],
          tools: [],
          end: "cancelled",
          at: "2026-10-27T09:00:05.000Z",
        },
        {
          id: 3,
          role: "unanswered",
          text: "And 3 + 3?",
          at: "2026-10-27T09:00:06.000Z",
        },
        {
          id: 4,
          role: "user",
          text: "And 3 + 3?",
          at: "2026-10-27T09:01:00.000Z",
        },
        {
          id: 5,
          role: "assistant",
          text: "Six.",
          code: [],
          tools: [],
          end: "done",
          at: "2026-10-27T09:01:05.000Z",
        },
      ],
      null,
      []
    );
    const drawn = [...document.querySelectorAll("*")];
    const bubbles = [
      ...document.querySelectorAll('[data-slot="message"]'),
    ].filter((row) => row.textContent.includes("And 3 + 3?"));
    const six = [
      ...document.querySelectorAll('article[aria-label="Grasp"]'),
    ].find((each) => each.textContent.includes("Six."));

    expect({
      notAnswered: bubbles.map((row) =>
        row.textContent.endsWith("Not answered")
      ),
      // The answer under the question sent again.
      underIt:
        drawn.indexOf(six ?? document.body) >
        drawn.indexOf(bubbles[1] ?? six ?? document.body),
    }).toStrictEqual({ notAnswered: [true, false], underIt: true });
  });

  it("draws a question queued once Grasp goes on after a stop under the questions that stop withdrew, the answer going on above them", async () => {
    await thread(
      [
        asked,
        {
          id: 2,
          role: "assistant",
          text: "Working on it",
          code: [],
          tools: [],
          end: "cancelled",
          at: "2026-10-27T09:00:05.000Z",
        },
        {
          id: 3,
          role: "unanswered",
          text: "And 3 + 3?",
          at: "2026-10-27T09:00:06.000Z",
        },
      ],
      // Continued: Grasp goes on in the answer the stop cut off.
      { text: "Four", reasoning: "", code: [], tools: [] },
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      [{ id: "8", text: "And 4 + 4?" }]
    );
    const rows = [...document.querySelectorAll('[data-slot="message"]')];
    const at = (text: string) =>
      rows.findIndex((row) => row.textContent.includes(text));

    expect({
      answerAbove: at("Four") < at("And 3 + 3?"),
      withdrawnAbove: at("And 3 + 3?") < at("And 4 + 4?"),
      queuedLast: at("And 4 + 4?") === rows.length - 1,
    }).toStrictEqual({
      answerAbove: true,
      withdrawnAbove: true,
      queuedLast: true,
    });
  });

  it("keeps the questions a stop withdrew together under the line that says it stopped, over midnight too", async () => {
    // The stop's questions kept either side of midnight, where the reader is.
    const lateAt = new Date(2026, 9, 27, 23, 59, 59, 999).toISOString();
    const earlyAt = new Date(2026, 9, 28, 0, 0, 0, 1).toISOString();
    await thread(
      [
        { ...asked, at: new Date(2026, 9, 27, 23, 50).toISOString() },
        {
          id: 2,
          role: "assistant",
          text: "",
          code: [],
          tools: [],
          end: "cancelled",
          at: lateAt,
        },
        { id: 3, role: "unanswered", text: "And 3 + 3?", at: lateAt },
        { id: 4, role: "unanswered", text: "And 4 + 4?", at: earlyAt },
      ],
      null,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      <p data-testid="stop">Grasp stopped.</p>
    );
    const items = [
      ...document.querySelectorAll('[data-slot="message-scroller-item"]'),
    ];
    const rowOf = (selector: string) =>
      items.findIndex((item) => item.querySelector(selector) !== null);
    const rowSaying = (text: string) =>
      items.findIndex((item) => item.textContent.includes(text));

    expect({
      // One row, the stop's line just over it.
      together: rowSaying("And 3 + 3?") === rowSaying("And 4 + 4?"),
      under: rowSaying("And 3 + 3?") - rowOf('[data-testid="stop"]'),
      last: rowSaying("And 4 + 4?") === items.length - 1,
    }).toStrictEqual({ together: true, under: 1, last: true });
  });

  it("draws the questions a stop withdrew unanswered as the person's own under the line that says it stopped, each saying it wasn't answered, with its files, Ask again staying under the answer to the last question asked", async () => {
    const files: ChatFile[] = [
      {
        id: "f1",
        name: "invoice.pdf",
        type: "pdf",
        bytes: 2048,
        createdAt: "2026-10-27T09:00:06.000Z",
      },
    ];
    await thread(
      [
        asked,
        {
          id: 2,
          role: "assistant",
          text: "Four.",
          code: [],
          tools: [],
          end: "done",
          at: "2026-10-27T09:00:05.000Z",
        },
        {
          id: 3,
          role: "unanswered",
          text: "And 3 + 3?",
          files,
          at: "2026-10-27T09:00:06.000Z",
        },
        {
          id: 4,
          role: "unanswered",
          text: "And 4 + 4?",
          at: "2026-10-27T09:00:07.000Z",
        },
      ],
      null,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      <p data-testid="stop">Grasp stopped.</p>
    );
    const stop = document.querySelector('[data-testid="stop"]');
    const rows = [...document.querySelectorAll('[data-slot="message"]')];
    const unasked = rows.slice(-2);
    // Every element, in the order the page draws them.
    const drawn = [...document.querySelectorAll("*")];

    expect({
      // Each the person's words, then that it wasn't answered.
      last: unasked.map((row) => [
        ["And 3 + 3?", "And 4 + 4?"].find((text) =>
          row.textContent.includes(text)
        ),
        row.textContent.endsWith("Not answered"),
      ]),
      // Under the line that says it stopped.
      below: unasked.map(
        (row) => drawn.indexOf(row) > drawn.indexOf(stop ?? row)
      ),
      file: unasked[0]?.textContent.includes("invoice.pdf"),
      again: answer()?.querySelector('button[aria-label="Ask again"]') !== null,
    }).toStrictEqual({
      last: [
        ["And 3 + 3?", true],
        ["And 4 + 4?", true],
      ],
      below: [true, true],
      file: true,
      again: true,
    });
  });

  it("folds what the chat read under its last answer's words once that is done, and under no other", async () => {
    const read = (
      <ChatSources
        names={
          new Map([
            ["conn-1", { name: "Gmail", provider: "gmail", logo: null }],
            ["conn-3", { name: "Orders", provider: "custom", logo: null }],
            ["conn-5", { name: "Miro", provider: "miro", logo: null }],
          ])
        }
        sources={["conn-1", "conn-2", "conn-3", "conn-4", "conn-5"]}
      />
    );
    const four: ChatMessage = {
      id: 2,
      role: "assistant",
      text: "Four.",
      code: [],
      tools: [],
      end: "done",
      at: "2026-10-27T09:00:05.000Z",
    };
    const again: ChatMessage = { ...asked, id: 3, text: "And 3 + 3?" };
    const six: ChatMessage = { ...four, id: 4, text: "Six." };
    await thread(
      [asked, four, again],
      { text: "Six", code: [], tools: [], reasoning: "" },
      [],
      undefined,
      undefined,
      read
    );
    const writing = sourcesByAnswer();
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await thread(
      [asked, four, again, six],
      null,
      [],
      undefined,
      undefined,
      read
    );

    expect({ writing, done: sourcesByAnswer() }).toStrictEqual({
      writing: [[], []],
      done: [[], ["Gmail", "Orders", "Miro", "2 connections"]],
    });
    // The one whose logo the web app ships shows it; the others an icon.
    expect(
      [...document.querySelectorAll('ul[aria-label="Sources"] li img')].map(
        (image) => image.getAttribute("src")
      )
    ).toStrictEqual([logoOf("miro", null)]);
  });

  it("leaves it there once its Soul answers thanks with an emoji alone", async () => {
    const at = "2026-10-27T09:00:05.000Z";
    const four: ChatMessage = {
      id: 2,
      role: "assistant",
      text: "Four.",
      code: [],
      tools: [],
      end: "done",
      at,
    };
    await thread(
      [
        asked,
        four,
        { ...asked, id: 3, text: "Thanks!" },
        { ...four, id: 4, text: "", calls: true },
        {
          id: 5,
          role: "result",
          callId: "react-1",
          text: "It is on their message.",
          failed: false,
          reacted: "❤️",
          at,
        },
      ],
      null,
      [],
      undefined,
      undefined,
      <ChatSources
        names={
          new Map([
            ["conn-1", { name: "Gmail", provider: "gmail", logo: null }],
          ])
        }
        sources={["conn-1"]}
      />,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { name: "Ada", hue: "leaf", shape: "oval" }
    );

    expect(sourcesByAnswer("Ada")).toStrictEqual([["Gmail"]]);
  });

  describe("an answer stopped part way tells a screen reader so once", () => {
    const at = "2026-10-27T09:00:05.000Z";
    /** A reply of the answer, ended as `end`. */
    const reply = (
      id: number,
      text: string,
      end: "done" | "cancelled"
    ): ChatMessage => ({
      id,
      role: "assistant",
      text,
      code: [],
      tools: [],
      end,
      at,
    });

    it("with two written parts", async () => {
      await thread([
        asked,
        reply(2, "Let me look.", "done"),
        reply(3, "It is four, as", "cancelled"),
      ]);

      expect(stoppedShown()).toStrictEqual({
        status: "stopped",
        notes: ["Stopped"],
        words: ["Let me look.It is four, as"],
      });
    });

    it("with one", async () => {
      await thread([asked, reply(2, "It is four, as", "cancelled")]);

      expect(stoppedShown()).toStrictEqual({
        status: "stopped",
        notes: ["Stopped"],
        words: ["It is four, as"],
      });
    });

    it("stopped before any words", async () => {
      await thread([asked, reply(2, "", "cancelled")]);

      expect(stoppedShown()).toStrictEqual({
        status: "stopped",
        notes: ["Stopped"],
        words: [""],
      });
    });
  });

  it("carries an answer's thinking as a picture", async () => {
    const at = "2026-10-27T09:00:05.000Z";
    const thought: ChatMessage[] = [
      asked,
      {
        id: 2,
        role: "result",
        callId: "step",
        text: "Shown in the card in your answer.",
        failed: false,
        at,
        thinking: {
          text: "Reading the work",
          notes: ["wf-report"],
          shape: "hours",
          move: "work",
        },
      },
      {
        id: 3,
        role: "assistant",
        text: "The weekly report takes most.",
        code: [],
        tools: [],
        end: "done",
        at,
      },
    ];
    await thread(thought, null, [], {
      teams: [],
      statements: [],
      workflows: [{ id: "wf-report", name: "Weekly report", hours: 6 }],
    });
    await vi.waitFor(async () => {
      await act(async () => {
        await Promise.resolve();
      });
      // The step, and the workflow's name as its title and under it.
      expect(
        cardSays("Reading the workWeekly reportWeekly report")
      ).toBeTruthy();
    });
  });
});

describe("message times", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("keeps a continuous conversation across days with the age beside each message", async () => {
    vi.useFakeTimers({ now: new Date(2026, 10, 25, 12), toFake: ["Date"] });
    const dates = [
      new Date(2024, 10, 25),
      new Date(2026, 8, 25),
      new Date(2026, 9, 28),
      new Date(2026, 10, 18),
      new Date(2026, 10, 20, 10, 38),
      new Date(2026, 10, 24, 23, 59),
      new Date(2026, 10, 25, 10, 38),
      new Date(2026, 10, 25, 11),
    ];
    await thread(
      dates.map((date, index) => ({
        ...(index % 2 === 0
          ? questionOf(index + 1, `Question ${index}`)
          : answerBy(index + 1, `Answer ${index}`)),
        at: date.toISOString(),
      }))
    );
    const rows = [
      ...document.querySelectorAll('[role="log"] [data-message-id]'),
    ];
    expect(
      rows.map(
        (row) =>
          row.querySelector('[data-slot="message-footer"] time')?.textContent
      )
    ).toStrictEqual([
      "2 years ago",
      "2 months ago",
      "4 weeks ago",
      "1 week ago",
      "5 days ago",
      "yesterday",
      "10:38 AM",
      "11:00 AM",
    ]);
  });

  it("keeps a message with an invalid date readable and shows the next timestamp", async () => {
    const reply = answerBy(2, "Friday.");
    await thread([{ ...questionOf(1, "When?"), at: "invalid" }, reply]);
    const log = document.querySelector('[role="log"]');
    expect(log?.textContent).toContain("When?");
    expect(
      [...document.querySelectorAll("time")].map((time) => time.dateTime)
    ).toStrictEqual([reply.at]);
  });

  it("updates today's clock time to yesterday when the tab returns after midnight", async () => {
    const at = new Date(2026, 11, 31, 23, 59);
    vi.useFakeTimers({ now: at, toFake: ["Date"] });
    await thread([{ ...questionOf(1, "Still there?"), at: at.toISOString() }]);
    const time = document.querySelector("time");
    expect(time?.textContent).toBe("11:59 PM");
    vi.setSystemTime(new Date(2027, 0, 1, 0, 1));
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(time?.textContent).toBe("yesterday");
  });

  it("shows the exact local date and time when the timestamp receives keyboard focus", async () => {
    vi.useFakeTimers({ now: new Date(2026, 10, 25, 12), toFake: ["Date"] });
    const at = new Date(2026, 10, 20, 10, 38).toISOString();
    await thread([{ ...questionOf(1, "When?"), at }]);
    const time = document.querySelector("time");
    expect(time?.getAttribute("datetime")).toBe(at);
    expect(time?.tabIndex).toBe(0);
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true })
      );
      time?.focus();
      await Promise.resolve();
    });
    const tooltip = document.querySelector('[role="tooltip"][data-open]');
    expect(tooltip?.textContent).toBe("Nov 20, 2026, 10:38 AM");
    expect(time?.getAttribute("aria-describedby")).toContain(tooltip?.id);
  });

  it("shows the exact date and time when the person taps a relative age", async () => {
    vi.useFakeTimers({ now: new Date(2026, 10, 25, 12), toFake: ["Date"] });
    const at = new Date(2026, 9, 28, 10, 38).toISOString();
    await thread([{ ...questionOf(1, "When?"), at }]);
    const time = document.querySelector("time");
    expect(time?.textContent).toBe("4 weeks ago");
    await act(async () => {
      time?.click();
      await Promise.resolve();
    });
    expect(
      document.querySelector('[role="tooltip"][data-open]')?.textContent
    ).toBe("Oct 28, 2026, 10:38 AM");
  });

  it("shows the exact date on hover beside the answer actions", async () => {
    vi.useFakeTimers({ now: new Date(2026, 10, 25, 12), toFake: ["Date"] });
    const at = new Date(2026, 10, 20, 10, 38).toISOString();
    await thread([questionOf(1, "When?"), { ...answerBy(2, "Friday."), at }]);
    const time = [...document.querySelectorAll("time")].at(-1);
    vi.useFakeTimers();
    await act(async () => {
      time?.dispatchEvent(
        new PointerEvent("pointerenter", { pointerType: "mouse" })
      );
      vi.advanceTimersByTime(durations.tooltipDelay + 50);
      await Promise.resolve();
    });
    expect(
      document.querySelector('[role="tooltip"][data-open]')?.textContent
    ).toBe("Nov 20, 2026, 10:38 AM");
  });
});
