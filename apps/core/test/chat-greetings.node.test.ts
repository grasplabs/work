import { describe, expect, it } from "vite-plus/test";

import { isBareGreeting, isBareGreetingTurn } from "../src/chat/greetings.ts";

// A chat's first question that only greets is answered at the model's
// least effort (chat/assistant/conversation.ts `#greetingEffort`); anything
// that asks for something keeps the model's own. Pure words, tested on their
// own.

describe("a question that only greets", () => {
  it.each([
    "hi",
    "Hi!",
    "hello",
    "  Hello there.  ",
    "hey!!",
    "Hoi",
    "hallo",
    "Bonjour !",
    "salut",
    "hola",
  ])("is %j", (text) => {
    expect(isBareGreeting(text)).toBeTruthy();
  });

  it.each([
    "hi, check my emails",
    "hello, what's on my calendar today?",
    "hey can you help",
    "hi?",
    "hi there, how do I build an App",
    "yes",
    "ok",
    "thanks",
    "hii",
    "good morning",
    "",
  ])("is never %j, which asks or answers something", (text) => {
    expect(isBareGreeting(text)).toBeFalsy();
  });
});

describe("a bare greeting turn", () => {
  const context = {
    continues: false,
    files: [],
    subject: undefined,
    mentions: [],
    built: undefined,
    planMode: false,
    make: null,
  };

  it("lowers effort only when the greeting has no other context", () => {
    expect([
      isBareGreetingTurn("Hi", context),
      isBareGreetingTurn("Hi", { ...context, files: ["file-id"] }),
      isBareGreetingTurn("Hi", { ...context, subject: { id: "app" } }),
      isBareGreetingTurn("Hi", { ...context, mentions: ["person"] }),
      isBareGreetingTurn("Hi", { ...context, planMode: true }),
      isBareGreetingTurn("Hi", { ...context, make: { id: "task" } }),
    ]).toStrictEqual([true, false, false, false, false, false]);
  });
});
