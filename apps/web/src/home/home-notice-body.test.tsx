// @vitest-environment happy-dom
import type { ChatMessage } from "@grasp-os/shared/chat";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { at, chatOfAda } from "./home-fixtures.ts";
import { closeHome, openHome, pickRow } from "./home-harness.tsx";

// What Home's card of a Soul's chat says of how the chat stands.

/** A chat in which Ada, asked about a parcel, said `text` and put `questions`, as core gives it: a call and its result. */
const askedBack = (text: string, questions: string[]): ChatMessage[] => [
  { id: 1, role: "user", text: "Where is it?", at },
  {
    id: 2,
    role: "assistant",
    text,
    code: [],
    tools: [],
    asked: {
      callId: "ask-1",
      questions: questions.map((question) => ({
        kind: "choice",
        question,
        options: [],
      })),
    },
    end: "done",
    calls: true,
    at,
  },
  {
    id: 3,
    role: "result",
    callId: "ask-1",
    text: "Shown to the person.",
    failed: false,
    at,
  },
];

/** Which of these words the card of chat `title` says. */
const says = async (title: string) => {
  const { textContent } = await pickRow(`teammateChat:${title}`);
  return [
    "I found two parcels.",
    "Which order is it?",
    "Who receives it?",
    "Which city?",
    "Which street?",
    "Opening",
    "Open",
  ].flatMap((words) =>
    textContent
      .split(words)
      .slice(1)
      .map(() => words)
  );
};

/** How the Soul's face stands on the card of chat `title`. */
const moodOf = async (title: string) => {
  const card = await pickRow(`teammateChat:${title}`);
  return card.querySelector<HTMLElement>("[data-mood]")?.dataset.mood;
};

describe("a Soul's chat on Home", () => {
  afterEach(closeHome);

  it("shows what the Soul asks, with the words before it, and only the way to the chat once it is answered elsewhere", async () => {
    const chats = {
      Waits: askedBack("I found two parcels. Which order is it?", [
        "Which order is it?",
        "Who receives it?",
      ]),
      Wordless: askedBack("", ["Which city?"]),
      Answered: [
        ...askedBack("", ["Which street?"]),
        { id: 4, role: "user", text: "The first.", at } as const,
      ],
    };
    const items = Object.keys(chats).map((title) => chatOfAda(title, "asks"));
    await openHome({ items, chatMessages: chats });

    await vi.waitFor(async () => {
      expect({
        waits: await says("Waits"),
        wordless: await says("Wordless"),
        answered: await says("Answered"),
      }).toStrictEqual({
        waits: [
          "I found two parcels.",
          "Which order is it?",
          "Who receives it?",
          "Open",
        ],
        wordless: ["Which city?", "Open"],
        answered: ["Open"],
      });
    });
  });

  it("keeps a Soul awake that waits for the person, and has only one that stopped asleep", async () => {
    await openHome({
      items: [
        chatOfAda("Asks", "asks"),
        chatOfAda("Stopped", "stopped"),
        chatOfAda("Done", "done"),
      ],
      chatMessages: {},
    });
    expect({
      asks: await moodOf("Asks"),
      stopped: await moodOf("Stopped"),
      done: await moodOf("Done"),
    }).toStrictEqual({ asks: "watching", stopped: "paused", done: "watching" });
  });
});
