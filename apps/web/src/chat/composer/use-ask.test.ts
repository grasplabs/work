import { agentErrors } from "@grasp-os/shared/agent";
import {
  chatFileMaxBytes,
  chatFileTextMaxBytes,
  chatPictureMaxBytes,
} from "@grasp-os/shared/chat-files";
import { describe, expect, it } from "vite-plus/test";

import { failureText } from "../../errors/error-words.ts";
import {
  askedWith,
  draftAfterStarter,
  problemOf,
  questionKeyFor,
} from "./use-ask.ts";

// Asking again after a question failed to send, which may have reached
// core with only its answer lost on the way: the same question goes with
// the same key, which core takes once. These start from the ways it can
// go wrong: a question changed since (another file, model, subject or chat)
// swallowed by core as the first one, or a key going to another chat
// (core refuses a key another chat took).

const asked = {
  question: "Who owes us?",
  chatId: undefined,
  model: "openai/gpt-5",
  effort: undefined,
  files: ["file-1"],
  mentions: [],
  subject: undefined,
};

const unsent = { key: "key-1", asked: askedWith(asked) };

describe("asking again after a question failed to send", () => {
  it("goes with the key it failed with when asked with all the same", () => {
    expect(questionKeyFor(unsent, askedWith({ ...asked }))).toBe("key-1");
  });

  it("goes with a new key once anything it is asked with changed", () => {
    const keys = [
      { question: "Something else" },
      { chatId: "chat-2" },
      { model: "anthropic/claude-sonnet-4-6" },
      { effort: "high" },
      { files: ["file-1", "file-2"] },
      { mentions: [{ kind: "app", id: "app-1" }] },
      { subject: { kind: "app", id: "app-1" } as const },
      { viewing: { kind: "app", id: "app-1" } as const },
    ].map((changed) => {
      const now = { ...asked, ...changed };
      return questionKeyFor(unsent, askedWith(now));
    });
    keys.push(questionKeyFor(undefined, unsent.asked));
    expect(keys).not.toContain("key-1");
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("draft cleanup after a starter send succeeds", () => {
  const prompt =
    "Ask me which process I want to automate and how I do it today.";
  const mention = {
    kind: "app",
    id: "app-1",
    label: "Invoices",
    trigger: "@",
  } as const;

  it("keeps text the person typed themselves when no failed send restored that starter", () => {
    const exact = { text: prompt, mentions: [mention] };
    const prefixed = {
      text: `${prompt}\n\nKeep my notes`,
      mentions: [mention],
    };

    expect({
      exact: draftAfterStarter(exact, prompt, null),
      prefixed: draftAfterStarter(prefixed, prompt, null),
      otherStarter: draftAfterStarter(exact, prompt, "Catch me up."),
    }).toStrictEqual({
      exact,
      prefixed,
      otherStarter: exact,
    });
  });

  it("strips only a prompt that a prior failed send of the same starter restored", () => {
    expect({
      alone: draftAfterStarter({ text: prompt, mentions: [] }, prompt, prompt),
      aboveTyped: draftAfterStarter(
        { text: `${prompt}\n\nKeep my notes`, mentions: [mention] },
        prompt,
        prompt
      ),
      edited: draftAfterStarter(
        { text: `${prompt} For invoices.`, mentions: [] },
        prompt,
        prompt
      ),
    }).toStrictEqual({
      alone: { text: "", mentions: [] },
      aboveTyped: { text: "Keep my notes", mentions: [mention] },
      edited: { text: `${prompt} For invoices.`, mentions: [] },
    });
  });
});

/** A file of `bytes` letters after `start`. */
const fileOf = (name: string, bytes: number, start = "") =>
  new File([start, new Uint8Array(bytes).fill(0x61)], name);

describe("picking a file core would refuse", () => {
  const tooLarge = failureText(agentErrors.create("agent.file_too_large"));
  const unsupported = failureText(agentErrors.create("agent.file_unsupported"));

  it.each(["notes.txt", "rows.CSV", "plan.md", "data.json"])(
    "refuses %s past the text core keeps, counted in bytes",
    (name) => {
      const mark = "\u{FEFF}";
      // A byte order mark is no part of the text: core takes a full file with one.
      expect(problemOf(fileOf(name, chatFileTextMaxBytes))).toBeUndefined();
      expect(
        problemOf(fileOf(name, chatFileTextMaxBytes, mark))
      ).toBeUndefined();
      expect(problemOf(fileOf(name, chatFileTextMaxBytes + 1, mark))).toBe(
        tooLarge
      );
      // Two bytes a letter, so half as many letters fill it.
      expect(
        problemOf(new File(["é".repeat(chatFileTextMaxBytes / 2 + 2)], name))
      ).toBe(tooLarge);
    }
  );

  it.each(["scan.pdf", "brief.docx", "budget.xlsx", "deck.pptx"])(
    "takes %s up to its own limit, as its text may be short",
    (name) => {
      expect(problemOf(fileOf(name, chatFileMaxBytes))).toBeUndefined();
      expect(problemOf(fileOf(name, chatFileMaxBytes + 1))).toBe(tooLarge);
    }
  );

  it("takes a picture up to its own limit", () => {
    expect(problemOf(fileOf("photo.png", chatPictureMaxBytes))).toBeUndefined();
    expect(problemOf(fileOf("photo.png", chatPictureMaxBytes + 1))).toBe(
      tooLarge
    );
    expect(
      problemOf(
        new File([new Uint8Array(chatPictureMaxBytes)], "pasted", {
          type: "image/png",
        })
      )
    ).toBeUndefined();
    expect(
      problemOf(
        new File([new Uint8Array(chatPictureMaxBytes + 1)], "pasted", {
          type: "image/png",
        })
      )
    ).toBe(tooLarge);
  });

  it("refuses an unsupported file", () => {
    expect(problemOf(fileOf("setup.exe", 10))).toBe(unsupported);
    expect(problemOf(fileOf("notes", 10))).toBe(unsupported);
  });
});
