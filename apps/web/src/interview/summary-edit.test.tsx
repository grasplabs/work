// @vitest-environment happy-dom
import type {
  InterviewProgress,
  InterviewSave,
} from "@grasp-os/shared/interview-links";
import { partFunction } from "@grasp-os/shared/interview-voice";
import type { VoiceSessionJoin } from "@grasp-os/shared/interview-voice";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { agentSockets } from "./agent-socket.ts";
import { leaveInterview } from "./api.ts";
import { FrameContext } from "./band.tsx";
import { Conversation } from "./conversation.tsx";
import { holdInterview, progressNow, releaseInterview } from "./kept.ts";
import { sendTyped, setLoopWords, startLoop, stopLoop } from "./loop.ts";
import { agentSdkLoaded } from "./test-agent-sdk.ts";
import { reachFakeInterview } from "./test-interview.ts";
import { useLoopWords } from "./words.ts";

// His summary once he has said it, on the page they answer it on: core's
// interview and ElevenLabs's side of the conversation faked, all between
// them the page's own. The ways it can fail, tried here:
//
// - A card changed on screen only, and the fact under it agreed to as it
//   was; or another fact than the one it says changed with it.
// - What they were writing lost as they press yes, or kept as they cancel.
// - His "What would you like to change?" taken for the change itself: the
//   box gone and the microphone off before they said anything.
// - The conversation over while they read: the summary gone from under
//   them, or "Change something" leading nowhere.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

await agentSdkLoaded();

/** What he wrote down, in his words; the summary says it in its own. */
const reading: InterviewProgress = {
  person: "progress",
  told: true,
  mode: "type",
  lines: [
    { from: "stephen", text: "What do you do with an invoice?" },
    { from: "person", text: "I check it, then I send it to Sam.", typed: true },
  ],
  facts: [
    {
      id: "f1",
      tag: "system",
      text: "You check each invoice in Exact.",
      record: "Checks each invoice in Exact.",
      share: "team",
    },
    {
      id: "f2",
      tag: "handoff",
      text: "You send it to Sam.",
      record: "Sends it to Sam.",
      share: "team",
    },
    {
      id: "f3",
      tag: "number",
      text: "About 400 invoices a month.",
      record: "400 invoices a month.",
      share: "team",
    },
  ],
  phase: "result",
  wants: "answer",
  startedAt: 1,
  confirmed: 0,
  adding: false,
  addedAt: 0,
};

const summary =
  "Thank you, here is my summary. Every morning you check each new invoice against its order in Exact, line by line. When it is right, you send it to Sam for approval. You handle about 400 invoices in a month. Is that right, or would you like to change something?";
const cards = [
  "Every morning you check each new invoice against its order in Exact, line by line.",
  "When it is right, you send it to Sam for approval.",
  "You handle about 400 invoices in a month.",
];

const join: VoiceSessionJoin = {
  signedUrl:
    "wss://api.eu.residency.elevenlabs.io/v1/convai/conversation?token=x",
  location: "eu-residency",
  context: "You are talking with Noor.",
  pass: "pass",
};

let root: Root;
let agents: ReturnType<typeof agentSockets>;
let saves: InterviewSave[];
let approved: string[];

const doing = async (what: () => void, ms = 0): Promise<void> => {
  await act(async () => {
    what();
    await vi.advanceTimersByTimeAsync(ms);
  });
};

/** The page as the interview's frame holds it, with its foot and the room under the tray. */
const Page = ({ band, under }: { band: HTMLElement; under: HTMLElement }) => {
  setLoopWords(useLoopWords("en"));
  return (
    <FrameContext
      value={{
        band,
        under,
        shell: true,
        hold: () => {
          // One size throughout.
        },
      }}
    >
      <Conversation
        left={600}
        onTalk={() => {
          // They type.
        }}
      />
    </FrameContext>
  );
};

const joined = async (count: number): Promise<void> => {
  await vi.waitFor(async () => {
    await doing(() => {
      // The SDK's own code loads on its own time.
    });
    if (
      agents[count - 1]?.heard.some(
        ({ type }) => type === "contextual_update"
      ) !== true
    ) {
      throw new Error("Not joined yet");
    }
  });
};

const says = async (text: string): Promise<void> => {
  await doing(() => {
    agents.at(-1)?.says(text);
  });
};

const shown = (): string[] =>
  [...document.querySelectorAll("ol > li")].map(
    (card) => card.querySelector("span + span, textarea")?.textContent ?? ""
  );

const labelled = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent) === name
  );

const press = async (name: string, ms = 0): Promise<void> => {
  const button = labelled(name);
  if (button === undefined) {
    throw new Error(`Nothing to press says ${name}`);
  }
  await doing(() => {
    button.click();
  }, ms);
};

const field = (): HTMLTextAreaElement | null =>
  document.querySelector("ol textarea");
const answerBox = (): Element | null =>
  document.querySelector('[data-guide="answer"]');

const write = async (words: string, key?: string): Promise<void> => {
  const open = field();
  if (open === null) {
    throw new Error("No point is open");
  }
  await doing(() => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value"
    )?.set?.call(open, words);
    open.dispatchEvent(new Event("input", { bubbles: true }));
  });
  if (key !== undefined) {
    await doing(() => {
      open.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
  }
};

/** The facts still in, as kept here. */
const factsIn = (): string[] =>
  progressNow()
    .facts.filter(({ out }) => out !== true)
    .map(({ id, text, record }) => `${id} ${text} | ${record}`);

/** What the agent was told as context, beyond where the interview stands as it joins. */
const told = (): string[] =>
  (agents.at(-1)?.heard ?? [])
    .flatMap((sent) => {
      const update = z
        .object({ type: z.literal("contextual_update"), text: z.string() })
        .safeParse(sent);
      return update.success ? [update.data.text] : [];
    })
    .slice(1);

const untouched = [
  "f1 You check each invoice in Exact. | Checks each invoice in Exact.",
  "f2 You send it to Sam. | Sends it to Sam.",
  "f3 About 400 invoices a month. | 400 invoices a month.",
];

describe("the summary they put right", () => {
  beforeAll(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  beforeEach(async () => {
    vi.useFakeTimers();
    agents = agentSockets();
    saves = [];
    approved = [];
    reachFakeInterview({
      openVoice: async () => await Promise.resolve(join),
      closeVoice: async () => {
        await Promise.resolve();
      },
      save: async (save) => {
        saves.push(save);
        return await Promise.resolve({
          saved: true as const,
          version: saves.length + 1,
        });
      },
      approve: async (facts) => {
        approved = facts.map(({ id }) => id);
        return await Promise.resolve({
          approved: true as const,
          receipt: "receipt",
          at: "2026-12-18T10:00:00Z",
        });
      },
    });
    holdInterview({ kind: "own", version: 1, progress: reading });
    const [host, band, under] = ["div", "div", "div"].map((tag) => {
      const element = document.createElement(tag);
      document.body.append(element);
      return element;
    });
    if (!host || !band || !under) {
      throw new Error("No page");
    }
    root = createRoot(host);
    await doing(() => {
      root.render(
        <I18nProvider i18n={i18n}>
          <Page band={band} under={under} />
        </I18nProvider>
      );
    });
    await doing(startLoop);
    await joined(1);
    await says("Welcome back.");
    await doing(() => {
      sendTyped("That is all of it.");
    });
    await doing(() => {
      agents.at(-1)?.calls(partFunction, { part: "readback" });
    });
    await says(summary);
  });

  afterEach(async () => {
    await act(async () => {
      stopLoop({ keep: false });
      root.unmount();
      await Promise.resolve();
    });
    releaseInterview();
    leaveInterview();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("puts a card right in place with Enter, with the one fact it says and no other, and leaves both with Escape", async () => {
    expect(shown()).toStrictEqual(cards);
    await press("Edit point 2");
    expect(field()?.value).toBe(cards[1]);
    await write("You send it to Nobody.", "Escape");
    expect({ shown: shown(), facts: factsIn() }).toStrictEqual({
      shown: cards,
      facts: untouched,
    });

    await press("Edit point 2");
    await write("When it is right, you send it to Kim in finance.", "Enter");
    const right = "When it is right, you send it to Kim in finance.";
    expect({
      shown: shown(),
      facts: factsIn(),
      open: field(),
      // Kept at once, and he knows.
      saved: saves.at(-1)?.progress.facts[1]?.text,
      told: told(),
      yes: labelled("Yes, that's right") !== undefined,
      focus: document.activeElement?.getAttribute("aria-label"),
    }).toStrictEqual({
      shown: [cards[0], right, cards[2]],
      facts: [untouched[0], `f2 ${right} | ${right}`, untouched[2]],
      open: null,
      saved: right,
      told: [
        `They put your summary right on the page. Instead of "${cards[1]}" it now says "${right}". What you wrote down is changed with it: [f2].`,
      ],
      yes: true,
      focus: "Edit point 2",
    });
  });

  it("keeps what they were writing with Save, and leaves it with Cancel", async () => {
    await press("Edit point 3");
    await write("You handle about 900 invoices in a month.");
    await press("Cancel");
    expect(shown()).toStrictEqual(cards);
    await press("Edit point 3");
    await write("You handle about 900 invoices in a month.");
    await press("Save");
    expect(shown()[2]).toBe("You handle about 900 invoices in a month.");
    expect(progressNow().facts[2]?.text).toBe(
      "You handle about 900 invoices in a month."
    );
  });

  it("takes a card out with its fact, puts both back with Undo, and keeps the last one", async () => {
    await press("Remove point 2");
    expect({
      shown: shown(),
      out: progressNow().facts.map(({ out }) => out === true),
    }).toStrictEqual({
      shown: [cards[0], cards[2]],
      out: [false, true, false],
    });
    await press("Undo");
    expect({ shown: shown(), facts: factsIn() }).toStrictEqual({
      shown: cards,
      facts: untouched,
    });

    await press("Remove point 1");
    await press("Remove point 1");
    await press("Remove point 1");
    expect({ shown: shown(), facts: factsIn() }).toStrictEqual({
      shown: [cards[2]],
      facts: [untouched[2]],
    });
  });

  it("agrees to the facts as they put them right, what they were still writing included", async () => {
    await press("Remove point 1");
    await press("Edit point 1");
    await write("You send it to Kim.");
    await press("Yes, that's right", 5000);
    expect({
      person: progressNow().person,
      // What they took out is erased for good.
      facts: progressNow().facts.map(({ id, text }) => `${id} ${text}`),
      approved,
    }).toStrictEqual({
      person: "completed",
      facts: [
        "f1 ",
        "f2 You send it to Kim.",
        "f3 About 400 invoices a month.",
      ],
      approved: ["f2", "f3"],
    });
  });

  it("goes on listening when he asks what to change, with the cards and their yes still there", async () => {
    await press("Change something");
    await doing(() => {
      sendTyped("I want to change something.");
    });
    await says("Sure, what would you like to change?");
    expect({
      box: answerBox() !== null,
      yes: labelled("Yes, that's right") !== undefined,
      shown: shown(),
      answer: document.body.textContent.includes(
        "Sure, what would you like to change?"
      ),
    }).toStrictEqual({ box: true, yes: true, shown: cards, answer: true });

    // A card can be put right meanwhile, and the box put away again.
    await press("Edit point 2");
    await write("You send it to Kim.", "Enter");
    await press("Back");
    expect({
      box: answerBox(),
      shown: shown()[1],
      again: labelled("Change something") !== undefined,
    }).toStrictEqual({ box: null, shown: "You send it to Kim.", again: true });
  });

  it("keeps the summary theirs to change and agree to once the conversation is gone", async () => {
    await press("Edit point 2");
    await write("You send it to Kim.");
    await doing(() => {
      agents[0]?.drops();
    }, 60_000);
    await write("You send it to Kim in finance.", "Enter");
    expect({
      shown: shown()[1],
      fact: progressNow().facts[1]?.text,
      // Nothing is opened again for someone who only reads.
      opened: agents.length,
    }).toStrictEqual({
      shown: "You send it to Kim in finance.",
      fact: "You send it to Kim in finance.",
      opened: 1,
    });
    await press("Yes, that's right");
    expect(progressNow().person).toBe("completed");
  });

  it("opens the conversation again for a change when it is gone, the summary and their yes there all along", async () => {
    await doing(() => {
      agents[0]?.drops();
    });
    await press("Change something");
    const meanwhile = {
      box: answerBox() !== null,
      yes: labelled("Yes, that's right") !== undefined,
      shown: shown(),
    };
    await doing(() => {
      sendTyped("Not Sam: I send it to Kim.");
    });
    await joined(2);
    await says("Welcome back. Is that right?");
    await says("I changed it: you send it to Kim. Is it right now?");
    expect({
      meanwhile,
      opened: agents.length,
      heard: agents[1]?.heard.some(
        (sent) => sent.text === "Not Sam: I send it to Kim."
      ),
      answer: document.body.textContent.includes(
        "I changed it: you send it to Kim. Is it right now?"
      ),
      shown: shown(),
      yes: labelled("Yes, that's right") !== undefined,
    }).toStrictEqual({
      meanwhile: { box: true, yes: true, shown: cards },
      opened: 2,
      heard: true,
      answer: true,
      shown: cards,
      yes: true,
    });
  });
});
