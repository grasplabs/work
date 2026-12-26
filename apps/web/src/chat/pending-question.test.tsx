// @vitest-environment happy-dom
import type { ChatMessage } from "@grasp-os/shared/chat";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { forgetTyped } from "../core-connection.ts";
import { keepStill } from "../souls/kept-stills.ts";
import { withRoomFor } from "../test-storage.ts";
import { forgetChat } from "./active-chat.ts";
import { startOf, startRefused } from "./chat-starts.ts";
import {
  askQuestion,
  forgetQuestion,
  questionsIn,
  restoreQuestions,
  settleQuestion,
  taken,
  takenBack,
} from "./pending-question.ts";
import type {
  NotSent,
  PendingFile,
  PendingQuestion,
} from "./pending-question.ts";

// What the person asked that core has no copy of yet. These start from the
// ways it could go wrong: drawn twice once core's copy is there, gone
// before it is, its words lost as the page goes, or found by the next
// person on the browser.

const at = "2026-11-26T09:00:00.000Z";

const asked = (id: number, text: string, key?: string): ChatMessage => ({
  id,
  role: "user",
  text,
  ...(key === undefined ? {} : { key }),
  at,
});

const pending: PendingQuestion = {
  chatId: "chat-1",
  userId: "ada",
  text: "Yes",
  mentions: [],
  files: [],
  at,
  queues: false,
  key: "key-1",
  told: { model: "openai/gpt-5" },
  asked: "",
  owner: "start",
  state: "sending",
};

const refusal: NotSent = { why: "Grasp can't be reached.", mayPass: true };

/** What the browser's storage holds, by key. */
const keptNow = (): [string, string][] =>
  Array.from({ length: localStorage.length }, (_, index) => {
    const key = localStorage.key(index) ?? "";
    return [key, localStorage.getItem(key) ?? ""];
  });

/** Loads the page anew: what the browser stored is all there is. */
const reloaded = (userId: string): void => {
  const stored = keptNow();
  forgetTyped();
  for (const [key, value] of stored) {
    localStorage.setItem(key, value);
  }
  restoreQuestions(userId);
};

const file = (id: string, offset?: number): PendingFile => ({
  id,
  file: new File(["a"], `${id}.csv`),
  ...(offset === undefined ? {} : { offset }),
});

describe("the question on its way", () => {
  it("is core's once its copy comes, never by an earlier question in the same words", () => {
    const before = [asked(1, "Yes"), asked(2, "Done?")];

    expect({
      waiting: taken(pending, before),
      there: taken(pending, [...before, asked(3, "Yes", "key-1")]),
    }).toStrictEqual({ waiting: false, there: true });
  });

  it("sent while Grasp works and withdrawn by a stop before its send came back, is core's once it keeps it as not answered under its key", () => {
    const before = [asked(1, "Send Ben the invoice.")];
    const kept: ChatMessage = {
      id: 2,
      role: "unanswered",
      text: "Yes",
      key: "key-1",
      at,
    };

    expect({
      onItsWay: taken(pending, before),
      kept: taken(pending, [...before, kept]),
    }).toStrictEqual({ onItsWay: false, kept: true });
  });

  it("sent in the words of a question queued already, or asked meanwhile from another tab, is core's only under its own key", () => {
    const older = { id: "7", text: "Yes", key: "key-0" };
    const otherTab = asked(4, "Yes", "key-2");

    expect({
      older: taken(pending, [], [older]),
      otherTab: taken(pending, [otherTab], [older]),
      own: taken(
        pending,
        [otherTab],
        [older, { id: "8", text: "Yes", key: "key-1" }]
      ),
    }).toStrictEqual({ older: false, otherTab: false, own: true });
  });
});

describe("a question core didn't take", () => {
  beforeEach(() => {
    vi.setSystemTime(at);
  });

  afterEach(() => {
    vi.useRealTimers();
    forgetTyped();
    localStorage.clear();
  });

  it("comes back after a reload with its key and all it was asked with, the chat it was starting still to start", () => {
    const start = {
      key: "6f1c1f0e-1c2b-4b4e-9d6e-0a7c4d3e2b1a",
      title: "Yes",
    };
    const question: PendingQuestion = {
      ...pending,
      chatId: "chat-new",
      told: {
        model: "openai/gpt-5",
        effort: "high",
        viewing: { kind: "app", id: "app-1" },
        planMode: true,
      },
      start,
    };
    askQuestion(question);
    settleQuestion(question, refusal);

    reloaded("ada");

    expect({
      questions: questionsIn("chat-new"),
      start: startOf("chat-new"),
    }).toStrictEqual({
      questions: [{ ...question, owner: "", state: refusal }],
      start,
    });
  });

  it("comes back after a reload for the Soul it was asked of", () => {
    const about = {
      kind: "teammate",
      id: "tm_0b5d2bd2-7b07-402d-8000-000000000001",
    } as const;
    const question: PendingQuestion = {
      ...pending,
      chatId: "chat-ada",
      told: { model: "openai/gpt-5", about },
      start: {
        key: "6f1c1f0e-1c2b-4b4e-9d6e-0a7c4d3e2b1a",
        title: "Yes",
        about,
      },
    };
    askQuestion(question);
    settleQuestion(question, refusal);

    reloaded("ada");

    expect(questionsIn("chat-ada")).toStrictEqual([
      { ...question, owner: "", state: refusal },
    ]);
  });

  it("restores legacy unsent questions saved with start.companyBrain and strips the retired field", () => {
    const start = {
      key: "6f1c1f0e-1c2b-4b4e-9d6e-0a7c4d3e2b1a",
      title: "Legacy",
    };
    const question: PendingQuestion = {
      ...pending,
      chatId: "chat-legacy",
      start,
    };
    askQuestion(question);
    settleQuestion(question, refusal);
    const key = localStorage.key(0);
    if (key === null) {
      throw new Error("Expected stored unsent question");
    }
    const raw = localStorage.getItem(key) ?? "";
    localStorage.setItem(
      key,
      raw.replace(`"title":"Legacy"`, `"title":"Legacy","companyBrain":true`)
    );

    reloaded("ada");

    expect({
      questions: questionsIn("chat-legacy"),
      start: startOf("chat-legacy"),
    }).toStrictEqual({
      questions: [{ ...question, owner: "", state: refusal }],
      start,
    });
  });

  it("takes the room of the pictures of Souls where storage is full, and comes back after a reload", () => {
    keepStill("ada-open-28", "data:image/png;base64,AA", true);
    const full = vi
      .spyOn(globalThis, "localStorage", "get")
      .mockReturnValue(withRoomFor(1, localStorage));
    askQuestion(pending);
    settleQuestion(pending, refusal);
    full.mockRestore();

    reloaded("ada");

    expect(questionsIn("chat-1")).toMatchObject([{ text: "Yes" }]);
  });

  it("that carried files comes back as its words alone, to be taken back but not sent again without them", () => {
    const question: PendingQuestion = {
      ...pending,
      text: "Compare [Attachment 1]",
      draftText: "Compare ",
      files: [{ id: "file", file: new File(["a"], "a.csv"), offset: 8 }],
    };
    askQuestion(question);
    settleQuestion(question, refusal);

    reloaded("ada");

    expect(questionsIn("chat-1")).toMatchObject([
      { text: "Compare ", files: [], state: { mayPass: false } },
    ]);
  });

  it("is gone after a week, from storage too, as is one that can't be read, and the chat it was starting is started no more", () => {
    const old: PendingQuestion = {
      ...pending,
      chatId: "chat-left",
      start: { key: "6f1c1f0e-1c2b-4b4e-9d6e-0a7c4d3e2b1a", title: "Yes" },
    };
    askQuestion(old);
    settleQuestion(old, refusal);
    const late: PendingQuestion = {
      ...pending,
      at: "2026-11-27T09:00:00.000Z",
    };
    askQuestion(late);
    settleQuestion(late, refusal);
    localStorage.setItem("grasp.chat.unsent.ada.chat-1.key-9", "{");
    startRefused("chat-left");

    vi.setSystemTime("2026-12-03T09:00:00.000Z");
    reloaded("ada");

    expect({
      old: questionsIn("chat-left"),
      starts: startOf("chat-left"),
      late: questionsIn("chat-1").length,
      stored: keptNow().map(([key]) => key),
    }).toStrictEqual({
      old: [],
      starts: undefined,
      late: 1,
      stored: ["grasp.chat.unsent.ada.chat-1.key-1"],
    });
  });

  it("stays in storage while it is sent again, and goes from it once core took it", () => {
    const question = { ...pending, state: refusal };
    askQuestion(pending);
    settleQuestion(pending, refusal);
    askQuestion({ ...question, state: "sending" });
    const onItsWay = localStorage.length;
    settleQuestion(pending, "sent");

    expect({ onItsWay, taken: localStorage.length }).toStrictEqual({
      onItsWay: 1,
      taken: 0,
    });
  });

  it.each([
    {
      when: "it is taken back, twice",
      go: () => [forgetQuestion(pending), forgetQuestion(pending)],
      said: [true, false],
    },
    {
      when: "its chat is deleted",
      go: () => {
        forgetChat("chat-1");
      },
      said: undefined,
    },
    {
      when: "its person signs out",
      go: () => {
        forgetTyped();
      },
      said: undefined,
    },
    {
      when: "someone else signs in",
      go: () => {
        forgetTyped({ but: "ben" });
      },
      said: undefined,
    },
  ])(
    "is gone from the page and from storage once $when, and a try that ends later doesn't bring it back",
    ({ go, said }) => {
      askQuestion(pending);
      settleQuestion(pending, refusal);
      const kept = [questionsIn("chat-1").length, localStorage.length];

      const went = go();
      settleQuestion(pending, refusal);

      expect({
        kept,
        went,
        left: [questionsIn("chat-1").length, localStorage.length],
      }).toStrictEqual({ kept: [1, 1], went: said, left: [0, 0] });
    }
  );
});

describe("a question taken back into the box", () => {
  it("goes before what the box holds, one quote over both, each file in the words where it was", () => {
    const { draft, files } = takenBack(
      {
        ...pending,
        text: "> Paid\n\nCompare [Attachment 1]",
        draftText: "> Paid\n\nCompare ",
        files: [file("theirs", 8)],
      },
      { text: "> Late\n\nAnd these", mentions: [] },
      [file("own", 4)]
    );

    expect({
      text: draft.text,
      offsets: files.map(({ id, offset }) => [id, offset]),
    }).toStrictEqual({
      text: "> Paid\n>\n> Late\n\nCompare \n\nAnd these",
      offsets: [
        ["theirs", 8],
        // After "Compare ", the blank line and "And ".
        ["own", 14],
      ],
    });
  });

  it("keeps a quote waiting in the box a quote", () => {
    expect(
      takenBack(pending, { text: "> Late\n\n", mentions: [] }, []).draft.text
    ).toBe("> Late\n\nYes");
  });
});
