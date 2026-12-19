// @vitest-environment happy-dom
import {
  interviewLimits,
  interviewProgressSchema,
} from "@grasp-os/shared/interview-links";
import type {
  InterviewProgress,
  InterviewSave,
} from "@grasp-os/shared/interview-links";
import { partFunction } from "@grasp-os/shared/interview-voice";
import type { VoiceSessionJoin } from "@grasp-os/shared/interview-voice";
import { nothing } from "@grasp-os/ui/lib/utils";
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
import { splitCardText } from "./card-text.ts";
import { Conversation } from "./conversation.tsx";
import {
  holdInterview,
  progressNow,
  releaseInterview,
  update as updateProgress,
} from "./kept.ts";
import { noteFunction } from "./live.ts";
import {
  doneNow,
  sendTyped,
  setLoopWords,
  startLoop,
  stopLoop,
  switchToTalk,
  useStoppedForNow,
} from "./loop.ts";
import { ResearchContext } from "./research.tsx";
import { Paused } from "./start.tsx";
import { agentSdkLoaded } from "./test-agent-sdk.ts";
import { coreFailing, reachFakeInterview } from "./test-interview.ts";
import { useLoopWords } from "./words.ts";

// His summary once he has said it, on the page they answer it on: core's
// interview and ElevenLabs's side of the conversation faked, all between
// them the page's own. The ways it can fail, tried here:
//
// - A card changed on screen only, and the fact under it agreed to as it
//   was; or another fact than the one it says changed with it.
// - He writes down what they typed, and the card goes on saying what it
//   said: they agree to other words than they read.
// - What they were writing lost as they press yes, or kept as they cancel.
// - Nonsense ("." or keys hit at random) kept on a card and in its fact: by
//   Enter, by clicking away, by their yes, or by the conversation ending.
// - Their yes taken before they checked the cards, or kept from them while he
//   asks for picks they don't want to make.
// - His "What would you like to change?" taken for the change itself: the
//   box gone before they said anything.
// - Something he says unasked, or his note of it, taken for the summary
//   anew: what they put right on the cards gone, or a point put back with
//   facts as they were before he changed them.
// - Their yes pressed while his snap still shows the old words: they agree
//   to a change they have not seen.
// - The focus lost as the card or the button they pressed goes, or taken
//   back once they have moved on.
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
const cards: [string, string, string] = [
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
let showPage: (research: boolean) => void;
let agents: ReturnType<typeof agentSockets>;
let saves: InterviewSave[];
let approved: string[];
/** Settled once core is told what they agreed to: each fact is hashed first, in the browser's own time. */
let approval: PromiseWithResolvers<null>;
/** Each conversation asked of core: whether it was without sound. */
let textOnly: boolean[];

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
      {useStoppedForNow() ? (
        <Paused
          closes="Friday"
          minutesLeft={10}
          onCarryOn={startLoop}
          onDone={() => {
            void doneNow();
          }}
        />
      ) : (
        <Conversation
          left={600}
          onTalk={() => {
            void switchToTalk();
          }}
        />
      )}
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

/** A card's words as it shows them: its title, and under it what more there is to say. */
const onCard = (text: string): string => {
  const { title, detail } = splitCardText(text);
  return detail === null ? title : `${title} ${detail}`;
};

const shown = (): string[] =>
  [...document.querySelectorAll("ol > li")].map(
    (card) =>
      card.querySelector("[data-statement], textarea")?.textContent ?? ""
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

/** What has the keyboard, by its name. */
const focused = () =>
  document.activeElement?.getAttribute("aria-label") ??
  document.activeElement?.textContent;

const field = (): HTMLTextAreaElement | null =>
  document.querySelector("ol textarea");
const answerBox = (): HTMLTextAreaElement | null =>
  document.querySelector('section textarea[aria-label="Your answer"]');

const writeIn = async (
  open: HTMLTextAreaElement | null,
  words: string
): Promise<void> => {
  if (open === null) {
    throw new Error("Nothing is open to write in");
  }
  await doing(() => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value"
    )?.set?.call(open, words);
    open.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const write = async (words: string, key?: string): Promise<void> => {
  const open = field();
  await writeIn(open, words);
  if (key !== undefined) {
    await doing(() => {
      open?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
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

/** He has glided to his corner, and the title has come in: the cards are dealt. */
const dealt = async () => {
  await doing(() => {
    // Nothing to press: it comes by itself.
  }, 2700);
};

/** The last card he introduced is gone, and all of them are dealt. */
const cleared = async () => {
  await doing(() => {
    vi.advanceTimersByTime(220);
  });
};

/** Through the cards he introduces one by one, to all of them side by side. */
const throughCards = async () => {
  await dealt();
  while (labelled("See overview") === undefined) {
    // oxlint-disable-next-line no-await-in-loop -- Each card comes once the one before it has gone.
    await press("Next");
  }
  await press("See overview", 220);
};

const overview = async () => {
  await says(summary);
  await throughCards();
};

/** They have checked the cards, and he asks for their picks. */
const ranking = async () => {
  await overview();
  await press("Looks good");
};

/** They agree without a pick, or without the second. */
const skip = async () => {
  await press("Looks good");
  await press("Skip", 5000);
};

const returnWith = async (...records: string[]) => {
  await doing(() => {
    updateProgress((progress) => ({
      ...progress,
      adding: true,
      facts: [
        ...progress.facts,
        ...records.map((record, index) => ({
          id: `f${index + 4}`,
          tag: "wish" as const,
          text: record,
          record,
          agreed: true as const,
        })),
      ],
    }));
  });
};

/** Long enough to have read the card he shows. */
const beat = async () => {
  await doing(() => {
    vi.advanceTimersByTime(4000);
  });
};
const spotlight = () =>
  document.querySelector("section [aria-live=polite] [data-statement]")
    ?.textContent;

const toggle = async (at: number, label: string) => {
  const card = document.querySelectorAll("ol > li").item(at);
  const button = [...card.querySelectorAll("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === label
  );
  if (!button) {
    throw new Error(label);
  }
  await doing(() => {
    button.click();
  });
};
const selected = () =>
  [...document.querySelectorAll("ol > li")].map(
    (item) => item.querySelector("[aria-pressed=true]")?.textContent ?? null
  );
const cloud = () => document.querySelector("section output")?.textContent;

/** Every button on the page, by its words. */
const buttons = () =>
  [...document.querySelectorAll("section button")].map(
    ({ textContent }) => textContent
  );

/** The first card's title, and what stands under it. */
const parts = () => {
  const card = document.querySelector("ol > li [data-statement]");
  return [
    card?.querySelector("h2")?.textContent,
    card?.querySelector("p")?.textContent,
  ];
};

/** What they can answer him in his cloud. */
const replies = () =>
  [
    ...(document
      .querySelector("section output")
      ?.parentElement?.querySelectorAll("button") ?? []),
  ].map((button) => button.getAttribute("aria-label") ?? button.textContent);

/** He has said that it is removed, and goes on to what he asks. */
const heard = async () => {
  await doing(() => {
    vi.advanceTimersByTime(5000);
  });
};

/** They type that it goes to Kim, and what they do on Fridays; he writes both down. */
const sayItIsKim = async () => {
  await press("Change something");
  const box = answerBox();
  await writeIn(
    box,
    "Not Sam, I send it to Kim. And on Fridays I call the bank."
  );
  await press("Send");
  await doing(() => {
    agents.at(-1)?.calls(noteFunction, {
      facts: [
        {
          tag: "step",
          text: "On Fridays you call the bank.",
          record: "Calls the bank on Fridays.",
          quote: "on Fridays I call the bank",
        },
      ],
      changes: [
        { id: "f2", text: "You send it to Kim.", record: "Sends it to Kim." },
      ],
    });
  });
  return box;
};
const kim = [
  cards[0],
  "When it is right, you send it to Kim for approval.",
  cards[2],
  "On Fridays you call the bank.",
].map(onCard);

/** They ask him to forget all of it, and his note takes every fact out. */
const takeAllOut = async () => {
  await press("Change something");
  await doing(() => {
    sendTyped("Forget all of that. On Fridays I call the bank.");
  });
  await doing(() => {
    agents.at(-1)?.calls(noteFunction, {
      facts: [],
      changes: ["f1", "f2", "f3"].map((id) => ({ id, text: "", record: "" })),
    });
  }, 2800);
};

/** His next note has what they do on Fridays. */
const noteBank = async () => {
  await doing(() => {
    agents.at(-1)?.calls(noteFunction, {
      facts: [
        {
          tag: "step",
          text: "On Fridays you call the bank.",
          record: "Calls the bank on Fridays.",
          quote: "On Fridays I call the bank",
        },
      ],
      changes: [],
    });
  }, 2800);
};

/** What of his snap is on the page. */
const playing = () => ({
  turning: document.querySelectorAll("[data-turning]").length,
  sky: document.querySelectorAll("[data-stephen-room] > canvas").length,
  hand: document.querySelectorAll("[data-hand]").length,
});

const savedDrop = "Most frustrating — You send it to Sam.";

const returnWithDrop = async () => {
  await returnWith(savedDrop);
  await says(
    summary.replace(
      "When it is right, you send it to Sam for approval.",
      "You send it to Sam."
    )
  );
  await throughCards();
  expect(selected()).toStrictEqual([null, "Most frustrating", null]);
};

describe("the summary they put right", () => {
  beforeAll(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  beforeEach(async () => {
    vi.useFakeTimers();
    agents = agentSockets();
    saves = [];
    approved = [];
    approval = Promise.withResolvers();
    textOnly = [];
    reachFakeInterview({
      openVoice: async (asked) => {
        textOnly.push(asked.textOnly === true);
        if (asked.textOnly !== true) {
          // Out loud none is joined here: whether the page asked for one is what counts.
          throw coreFailing();
        }
        return await Promise.resolve(join);
      },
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
        approval.resolve(null);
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
    showPage = (research) => {
      root.render(
        <I18nProvider i18n={i18n}>
          <ResearchContext
            value={research ? { locale: "en", expiresAt: 1 } : null}
          >
            <Page band={band} under={under} />
          </ResearchContext>
        </I18nProvider>
      );
    };
    await doing(() => {
      showPage(false);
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
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it("introduces each card in turn once he stands in his corner, then leaves every point open for editing", async () => {
    await says(summary);
    // The room is his as he glides over: no card yet, and nothing to press.
    expect({ first: spotlight(), words: cloud() }).toStrictEqual({
      first: undefined,
      words:
        "Here’s what I wrote down. Nothing is shared until you approve it.",
    });

    await dealt();
    expect(spotlight()).toBe(onCard(cards[0]));
    await beat();
    expect(spotlight()).toBe(onCard(cards[1]));
    await beat();
    expect(spotlight()).toBe(onCard(cards[2]));
    await beat();
    await cleared();
    expect({
      shown: shown(),
      change: labelled("Change something") !== undefined,
    }).toStrictEqual({ shown: cards.map(onCard), change: true });
  });

  it("goes on sooner with Next, the one thing to press, and by itself after that", async () => {
    await says(summary);
    await dealt();
    expect(buttons()).toStrictEqual(["Next"]);
    await press("Next");
    expect(spotlight()).toBe(onCard(cards[1]));
    await beat();
    expect({ card: spotlight(), buttons: buttons() }).toStrictEqual({
      card: onCard(cards[2]),
      buttons: ["See overview"],
    });
    await press("See overview", 220);
    expect(shown()).toStrictEqual(cards.map(onCard));
  });

  it("goes straight to all cards when motion is reduced", async () => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    Object.defineProperty(reduce, "matches", { value: true });
    vi.spyOn(window, "matchMedia").mockReturnValue(reduce);
    await says(summary);
    expect(shown()).toStrictEqual(cards.map(onCard));
  });

  it("keeps picks across pages and restores the last page with Undo", async () => {
    const long = Array.from(
      { length: 17 },
      (_, index) =>
        `Every morning you review the outstanding invoices for supplier ${index + 1}.`
    );
    await says(`${long.join(" ")} Is that right?`);
    await dealt();
    const first = spotlight();
    // So many are not all introduced: a taste, then all of them.
    await beat();
    await cleared();
    await press("Looks good");
    const pageOne = shown();
    await toggle(0, "Most frustrating");
    await press("Next");
    const pageTwo = shown();
    await press("Next");
    expect([first, pageOne, pageTwo, shown()]).toStrictEqual([
      onCard(long[0] ?? ""),
      long.slice(0, 8).map(onCard),
      long.slice(8, 16).map(onCard),
      long.slice(16).map(onCard),
    ]);
    await toggle(0, "Least relevant");
    await press("Remove point 17");
    expect(shown()).toStrictEqual(long.slice(8, 16).map(onCard));
    await press("Undo");
    expect(selected()).toStrictEqual(["Least relevant"]);
    await press("Previous");
    await press("Previous");
    expect(selected()[0]).toBe("Most frustrating");
    await press("Yes, that's right", 5000);
    await approval.promise;
    expect(progressNow().facts.slice(3)).toMatchObject([
      { record: `Most frustrating — ${long[0]}`, agreed: true },
      { record: `Least relevant — ${long[16]}`, agreed: true },
    ]);
  });

  it("returns to the first prompt when they click their first pick again", async () => {
    await ranking();
    const initial = cloud();
    await toggle(0, "Most frustrating");
    expect(cloud()).toContain("least relevant");
    await toggle(0, "Most frustrating");
    expect(cloud()).toBe(initial);
  });

  it("returns keyboard focus to the same card when its badge is unpicked", async () => {
    await ranking();
    await toggle(1, "Most frustrating");
    const card = document.querySelectorAll("ol > li").item(1);
    const badge = card.querySelector<HTMLButtonElement>("[aria-pressed=true]");
    if (!badge) {
      throw new Error("Missing preference badge");
    }
    await doing(() => {
      badge.focus();
      badge.click();
    });
    expect(selected()).toStrictEqual([null, null, null]);
    expect(document.activeElement).toBe(
      card.querySelector('button[aria-label="Most frustrating"]')
    );
  });

  it("edits a card during ranking and revises a completed pick", async () => {
    await ranking();
    await toggle(2, "Most frustrating");
    await press("Edit point 1");
    await write("Changed.", "Enter");
    expect(selected()).toStrictEqual([null, null, "Most frustrating"]);
    await toggle(0, "Least relevant");
    expect(cloud()).toContain("All set");
    await toggle(0, "Edit");
    expect(field()?.value).toBe("Changed.");
    await write("Edited again.", "Enter");
    await toggle(2, "Most frustrating");
    expect(cloud()).toContain("frustrates you most");
    await toggle(1, "Most frustrating");
    expect(selected()).toStrictEqual([
      "Least relevant",
      "Most frustrating",
      null,
    ]);
  });

  it("has them check the cards first, then asks for the picks, and takes their yes once both are in", async () => {
    const asked: unknown[] = [];
    const answers = [
      "Looks good",
      "Yes, that's right",
      "Change something",
      "Back",
    ];
    const note = () => {
      asked.push([
        cloud(),
        ...replies(),
        ...answers.filter((name) => labelled(name) !== undefined),
      ]);
    };
    await overview();
    note();
    // Any press on a card opens it to write in.
    await toggle(0, "Edit");
    await write("You check each invoice.", "Enter");
    await press("Looks good");
    note();
    await toggle(1, "Most frustrating");
    note();
    await press("Back");
    note();
    await toggle(2, "Edit");
    await write("Never mind.", "Escape");
    await press("Looks good");
    await toggle(2, "Least relevant");
    note();
    const checks =
      "Check if this looks right — click any card to fix it, or tell me what to change.";
    expect(asked).toStrictEqual([
      [checks, "Looks good", "Change something"],
      [
        "Great. Before we wrap up, click the card that frustrates you most.",
        "Skip",
        "Back",
      ],
      [
        "Got it. Now click the card that’s least relevant — or skip to finish.",
        "Skip",
        "Back",
      ],
      [checks, "Looks good", "Change something"],
      ["All set — ready to save?", "Yes, that's right", "Back"],
    ]);

    await press("Yes, that's right", 5000);
    await approval.promise;
    expect(progressNow().facts.map(({ record }) => record)).toStrictEqual([
      "You check each invoice.",
      "Sends it to Sam.",
      "400 invoices a month.",
      `Most frustrating — ${cards[1]}`,
      `Least relevant — ${cards[2]}`,
    ]);
  });

  it.each([
    { picks: 0, kept: [] },
    { picks: 1, kept: [`Most frustrating — ${cards[0]}`] },
  ])("agrees at once with Skip after $picks picks", async ({ picks, kept }) => {
    await ranking();
    if (picks === 1) {
      await toggle(0, "Most frustrating");
    }
    await press("Skip", 5000);
    await approval.promise;
    expect(
      progressNow()
        .facts.slice(3)
        .map(({ record }) => record)
    ).toStrictEqual(kept);
  });

  it("asks for no pick with one card left", async () => {
    await overview();
    await press("Remove point 3");
    await press("Remove point 2");
    await press("Yes, that's right", 5000);
    await approval.promise;
    expect(approved).toStrictEqual(["f1"]);
  });

  it("hands the focus to the first card as Looks good goes, and keeps it on Back", async () => {
    await overview();
    await press("Looks good");
    expect(focused()).toBe("Most frustrating");
    labelled("Back")?.focus();
    await press("Back");
    expect(focused()).toBe("Change something");
  });

  it("keeps no nonsense with Enter or Save: the card stays open for better words, or to be removed", async () => {
    await overview();
    await press("Edit point 2");
    await write(".", "Enter");
    const open = {
      says: cloud(),
      words: field()?.value,
      invalid: field()?.getAttribute("aria-invalid"),
      focus: document.activeElement === field(),
      facts: factsIn(),
      told: told(),
    };
    expect(open).toStrictEqual({
      says: "That doesn’t really make sense — write what you meant, or remove this card instead.",
      words: ".",
      invalid: "true",
      focus: true,
      facts: untouched,
      told: [],
    });
    await write("dfgerfgaesfasedfes");
    await press("Save");
    expect({ open: field() !== null, facts: factsIn() }).toStrictEqual({
      open: true,
      facts: untouched,
    });
    // Going on is no way round it.
    await press("Looks good");
    expect({ open: field() !== null, says: cloud() }).toStrictEqual({
      open: true,
      says: open.says,
    });

    await write("You send it to Kim.", "Enter");
    expect({ says: cloud(), card: shown()[1] }).toStrictEqual({
      says: "Check if this looks right — click any card to fix it, or tell me what to change.",
      card: onCard("You send it to Kim."),
    });
    await press("Edit point 1");
    await write("???", "Enter");
    await press("Remove point 1");
    expect({ says: cloud(), shown: shown().length }).toStrictEqual({
      says: "Removed.",
      shown: 2,
    });
  });

  it("puts a card back as it was when they leave nonsense on it, and says so", async () => {
    await overview();
    await press("Edit point 2");
    await write("...");
    await doing(() => {
      field()?.blur();
    });
    expect({
      says: cloud(),
      shown: shown(),
      facts: factsIn(),
      told: told(),
    }).toStrictEqual({
      says: "That didn’t make much sense, so I kept the previous wording — click the card to rewrite it or hit the bin to remove it.",
      shown: cards.map(onCard),
      facts: untouched,
      told: [],
    });
    await toggle(1, "Edit");
    expect(cloud()).toContain("Check if this looks right");
  });

  it("takes no yes over nonsense on an open card", async () => {
    await ranking();
    await toggle(0, "Most frustrating");
    await toggle(1, "Least relevant");
    await press("Edit point 3");
    await write("123");
    await press("Yes, that's right");
    expect({
      says: cloud(),
      person: progressNow().person,
      open: field() !== null,
    }).toStrictEqual({
      says: "That doesn’t really make sense — write what you meant, or remove this card instead.",
      person: "progress",
      open: true,
    });
  });

  it("takes no Skip over nonsense on an open card", async () => {
    await ranking();
    await press("Edit point 3");
    await write("...");
    await press("Skip", 5000);
    expect({
      says: cloud(),
      person: progressNow().person,
      approved,
    }).toStrictEqual({
      says: "That doesn’t really make sense — write what you meant, or remove this card instead.",
      person: "progress",
      approved: [],
    });
  });

  it("leaves nonsense on an open card out of what they approve from Paused", async () => {
    await overview();
    await press("Change something");
    await press("Edit point 3");
    await write("123");
    await doing(() => {
      agents.at(-1)?.finishes();
    }, 1000);
    await press("I’m done");
    await approval.promise;
    expect(factsIn()).toStrictEqual(untouched);
  });

  it("approves their picks when they finish from Paused after asking for a change", async () => {
    await ranking();
    await toggle(1, "Most frustrating");
    await toggle(0, "Least relevant");
    await press("Back");
    await press("Change something");
    await doing(() => {
      agents.at(-1)?.finishes();
    }, 1000);
    expect(progressNow().person).toBe("progress");
    await press("I’m done");
    await approval.promise;
    expect(approved).toStrictEqual(["f1", "f2", "f3", "f4", "f5"]);
    expect(progressNow().facts.slice(3)).toMatchObject([
      { record: `Most frustrating — ${cards[1]}`, agreed: true },
      { record: `Least relevant — ${cards[0]}`, agreed: true },
    ]);
  });

  it("approves only the remaining work after removing a previously picked card", async () => {
    await returnWithDrop();
    await press("Remove point 2");
    await skip();
    await approval.promise;
    expect(approved).toStrictEqual(["f1", "f3"]);
  });

  it("approves a reworded card without the saved choice they cleared", async () => {
    await returnWithDrop();
    await press("Edit point 2");
    await write("You send it to Kim.", "Enter");
    await toggle(1, "Most frustrating");
    await skip();
    await approval.promise;
    expect(approved).toStrictEqual(["f1", "f2", "f3"]);
    expect(progressNow().facts[1]?.record).toBe("You send it to Kim.");
  });

  it("approves only the new choice when they reword a card and switch preferences", async () => {
    await returnWithDrop();
    await press("Edit point 2");
    await write("You send it to Kim.", "Enter");
    await press("Looks good");
    await toggle(1, "Most frustrating");
    await toggle(0, "Most frustrating");
    await toggle(1, "Least relevant");
    await toggle(0, "Most frustrating");
    await press("Back");
    await press("Looks good");
    await press("Skip", 5000);
    await approval.promise;
    expect(approved).toStrictEqual(["f1", "f2", "f3", "f4"]);
    expect(progressNow().facts.slice(3)).toMatchObject([
      { record: "Least relevant — You send it to Kim.", agreed: true },
    ]);
  });

  it("restores and approves the saved choice once when they undo a removal", async () => {
    await returnWithDrop();
    await press("Remove point 2");
    expect(saves.at(-1)?.progress.facts.map(({ id }) => id)).toStrictEqual([
      "f1",
      "f2",
      "f3",
    ]);
    await press("Undo");
    expect(selected()).toStrictEqual([null, "Most frustrating", null]);
    await skip();
    await approval.promise;
    expect(approved).toStrictEqual(["f1", "f2", "f3", "f4"]);
    expect(progressNow().facts.slice(3)).toMatchObject([
      { record: savedDrop, agreed: true },
    ]);
  });

  it("keeps an earlier drop when they choose to keep a new task on a return visit", async () => {
    const drop = "Most frustrating — You chase overdue payments.";
    await returnWith(drop);
    await ranking();
    await toggle(0, "Most frustrating");
    await toggle(2, "Least relevant");
    await toggle(0, "Most frustrating");
    await press("Skip", 5000);
    await approval.promise;
    expect(progressNow().facts.slice(3)).toMatchObject([
      { id: "f4", record: drop, agreed: true },
      { record: `Least relevant — ${cards[2]}`, agreed: true },
    ]);
  });

  it("keeps an earlier choice when only the other card still matches the read-back", async () => {
    const keep = `Least relevant — ${cards[0]}`;
    const drop = `Most frustrating — ${cards[1]}`;
    await returnWith(keep, drop);
    await says(summary.replace("Every morning", "Every afternoon"));
    await throughCards();
    expect(selected()).toStrictEqual([null, "Most frustrating", null]);
    await skip();
    await approval.promise;
    expect(progressNow().facts.slice(3)).toMatchObject([
      { id: "f4", record: keep, agreed: true },
      { record: drop, agreed: true },
    ]);
  });

  it("approves picks when their typed yes is followed by the agent hanging up", async () => {
    await ranking();
    await toggle(0, "Most frustrating");
    await toggle(1, "Least relevant");
    await toggle(0, "Most frustrating");
    await press("Back");
    await press("Change something");
    await doing(() => {
      sendTyped("Yes, that’s right.");
    });
    await says("Thanks for your time. Goodbye.");
    await doing(() => {
      agents.at(-1)?.finishes();
    }, 1000);
    expect(progressNow().person).toBe("completed");
    await approval.promise;
    expect(approved).toContain("f4");
    expect(progressNow().facts.at(-1)).toMatchObject({
      tag: "wish",
      record: `Least relevant — ${cards[1]}`,
      agreed: true,
    });
  });

  it("carries a choice to the matching wording in a longer read-back", async () => {
    await ranking();
    await toggle(1, "Most frustrating");
    await press("Back");
    await press("Change something");
    await doing(() => {
      sendTyped("I check the numbers too.");
    });
    await says(
      summary.replace(
        "Every morning",
        "You check the numbers in the ledger before sending any invoices. Every morning"
      )
    );
    expect(selected()).toStrictEqual([null, null, "Most frustrating", null]);
    await skip();
    await approval.promise;
    expect(progressNow().facts.at(-1)?.record).toBe(
      `Most frustrating — ${cards[1]}`
    );
  });

  it("replaces a previously approved preference and leaves ordinary wishes alone", async () => {
    await returnWith(
      "A new laptop",
      `Least relevant — ${cards[1]}`,
      `Most frustrating — ${cards[1]}`
    );
    await overview();
    expect(selected()[1]).toBe("Most frustrating");
    await toggle(1, "Most frustrating");
    await press("Looks good");
    await toggle(0, "Most frustrating");
    await toggle(1, "Least relevant");
    await toggle(0, "Most frustrating");
    await press("Skip", 5000);
    await approval.promise;
    expect(
      progressNow()
        .facts.filter((fact) => fact.tag === "wish")
        .map((fact) => fact.record)
    ).toStrictEqual(["A new laptop", `Least relevant — ${cards[1]}`]);
    expect(approved).toStrictEqual(["f1", "f2", "f3", "f4", "f5"]);
  });

  it("lets a research participant edit and approve without offering work preferences", async () => {
    await doing(() => {
      showPage(true);
    });
    await overview();
    expect(cloud()).toContain("Does this look right");
    await toggle(0, "Edit");
    await write("Discard", "Escape");
    expect(document.querySelectorAll("ol button[aria-pressed]")).toHaveLength(
      0
    );
    await press("Edit point 2");
    await write("You send it to Kim.", "Enter");
    await press("Yes, that's right", 5000);
    await approval.promise;
    expect(approved).toStrictEqual(["f1", "f2", "f3"]);
  });

  it("restores a removed preference unless someone moved it to another card", async () => {
    await ranking();
    await toggle(1, "Most frustrating");
    await press("Remove point 2");
    await press("Undo");
    expect(selected()).toStrictEqual([null, "Most frustrating", null]);
    await press("Remove point 2");
    await toggle(0, "Most frustrating");
    await press("Undo");
    expect(selected()).toStrictEqual(["Most frustrating", null, null]);
  });

  it("only lets them replace the off-screen preference when the interview is full", async () => {
    await returnWith("Most frustrating — You chase overdue payments.");
    await doing(() => {
      updateProgress((progress) => ({
        ...progress,
        facts: [
          ...progress.facts,
          ...Array.from(
            { length: interviewLimits.facts - progress.facts.length },
            (_, at) => ({
              id: `f${at + 5}`,
              tag: "step" as const,
              text: "A step",
              record: "A step",
            })
          ),
        ],
      }));
    });
    await ranking();
    await toggle(0, "Most frustrating");
    expect(cloud()).toContain("All set");
    await press("Yes, that's right", 5000);
    await approval.promise;
    expect(
      progressNow().facts.filter(({ tag }) => tag === "wish")
    ).toMatchObject([
      { record: `Most frustrating — ${cards[0]}`, agreed: true },
    ]);
  });

  it("asks for no pick when the interview is full, and takes their yes at once", async () => {
    await doing(() => {
      updateProgress((progress) => ({
        ...progress,
        facts: Array.from({ length: interviewLimits.facts }, (_, at) => ({
          id: `f${at + 1}`,
          tag: "step",
          text: "A step",
          record: "A step",
        })),
      }));
    });
    await overview();
    expect(cloud()).toContain("Check if this looks right");
    await toggle(0, "Edit");
    expect(field()?.value).toBe(cards[0]);
    await write("You check each invoice.", "Enter");
    await press("Yes, that's right");
    expect(cloud()).toBe("Got it.");
  });

  it("approves only the final choices as private wishes, including a pending edit", async () => {
    await ranking();
    await toggle(1, "Most frustrating");
    await toggle(0, "Least relevant");
    await press("Edit point 2");
    expect(cloud()).toContain("All set");
    await write("You send it to Kim.");
    await press("Yes, that's right");
    expect(cloud()).toBe("Got it.");
    await doing(() => {
      vi.advanceTimersByTime(5000);
    });
    await approval.promise;
    expect(approved).toStrictEqual(["f1", "f2", "f3", "f4", "f5"]);
    expect(
      interviewProgressSchema.parse(progressNow()).facts.slice(3)
    ).toStrictEqual([
      {
        id: "f4",
        tag: "wish",
        text: "Most frustrating — You send it to Kim.",
        record: "Most frustrating — You send it to Kim.",
        agreed: true,
      },
      {
        id: "f5",
        tag: "wish",
        text: `Least relevant — ${cards[0]}`,
        record: `Least relevant — ${cards[0]}`,
        agreed: true,
      },
    ]);
  });

  it("puts a card right in place with Enter, with the one fact it says and no other, and leaves both with Escape", async () => {
    await overview();
    expect(shown()).toStrictEqual(cards.map(onCard));
    await press("Edit point 2");
    expect(field()?.value).toBe(cards[1]);
    await write("You send it to Nobody.", "Escape");
    expect({ shown: shown(), facts: factsIn() }).toStrictEqual({
      shown: cards.map(onCard),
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
      yes: labelled("Looks good") !== undefined,
      focus: document.activeElement?.getAttribute("aria-label"),
    }).toStrictEqual({
      shown: [cards[0], right, cards[2]].map(onCard),
      facts: [untouched[0], `f2 ${right} | ${right}`, untouched[2]],
      open: null,
      saved: right,
      told: [
        `They edited a summary card on the page from "${cards[1]}" to "${right}". If the new wording is unclear or contradicts what they told you earlier, briefly ask them to clarify; otherwise, or once they agree to the summary, accept it. What you wrote down is changed with it: [f2].`,
      ],
      yes: true,
      focus: "Edit point 2",
    });
  });

  it("keeps what they were writing with Save, and leaves it with Cancel", async () => {
    await overview();
    await press("Edit point 3");
    await write("You handle about 900 invoices in a month.");
    await press("Cancel");
    expect(shown()).toStrictEqual(cards.map(onCard));
    await press("Edit point 3");
    await write("You handle about 900 invoices in a month.");
    await press("Save");
    expect(shown()[2]).toBe(
      onCard("You handle about 900 invoices in a month.")
    );
    expect(progressNow().facts[2]?.text).toBe(
      "You handle about 900 invoices in a month."
    );
  });

  it("takes a card out with its fact, puts both back with Undo, and keeps the last one", async () => {
    await overview();
    await press("Remove point 2");
    expect({
      shown: shown(),
      out: progressNow().facts.map(({ out }) => out === true),
    }).toStrictEqual({
      shown: [cards[0], cards[2]].map(onCard),
      out: [false, true, false],
    });
    await press("Undo");
    expect({ shown: shown(), facts: factsIn() }).toStrictEqual({
      shown: cards.map(onCard),
      facts: untouched,
    });

    await press("Remove point 1");
    await press("Remove point 1");
    await press("Remove point 1");
    expect({ shown: shown(), facts: factsIn() }).toStrictEqual({
      shown: [onCard(cards[2])],
      facts: [untouched[2]],
    });
  });

  it("splits a card in its title and the rest, edits the whole sentence, and splits it anew", async () => {
    await overview();
    await press("Edit point 1");
    const right =
      "Chasing missing supplier invoices takes about two hours every week, most of it around month-end close.";
    await write(right, "Enter");
    expect(parts()).toStrictEqual([
      "Chasing missing supplier invoices",
      "Takes about two hours every week, most of it around month-end close.",
    ]);
    await press("Edit point 1");
    expect(field()?.value).toBe(right);
    await write("You chase missing invoices.", "Enter");
    expect(parts()).toStrictEqual(["You chase missing invoices", undefined]);
  });

  it("says in his cloud what is removed, with Undo beside it, and goes on with Undo still there", async () => {
    await ranking();
    const asks = cloud();
    await press("Remove point 2");
    expect({ says: cloud(), replies: replies() }).toStrictEqual({
      says: "Removed.",
      replies: ["Undo"],
    });
    await heard();
    expect({ says: cloud(), replies: replies() }).toStrictEqual({
      says: asks,
      replies: ["Skip", "Undo"],
    });

    // A pick is answered at once, however fresh the removal.
    await press("Undo");
    await press("Remove point 2");
    await toggle(0, "Most frustrating");
    expect({ says: cloud(), replies: replies() }).toStrictEqual({
      says: "Got it. Now click the card that’s least relevant — or skip to finish.",
      replies: ["Skip", "Undo"],
    });
    await press("Undo");
    expect(shown()).toStrictEqual(cards.map(onCard));
  });

  it("agrees to the facts as they put them right, what they were still writing included", async () => {
    await overview();
    await press("Remove point 1");
    await press("Edit point 1");
    await write("You send it to Kim.");
    await skip();
    await approval.promise;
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

  it("shows a reply after Back until they go on, and asks for no pick until they have seen it", async () => {
    await overview();
    await press("Change something");
    expect(cloud()).toBe("What would you like to change?");
    await doing(() => {
      sendTyped("I send it to Kim.");
    });
    // His answer comes as they are past the cards: they check them again first.
    await press("Looks good");
    expect(cloud()).toContain("frustrates you most");
    const reply = "I changed it to Kim. Is that right?";
    await says(reply);
    expect({ says: cloud(), replies: replies() }).toStrictEqual({
      says: reply,
      replies: [],
    });
    await press("Looks good");
    expect(cloud()).toContain("frustrates you most");
    await press("Back");
    expect(cloud()).toContain("Check if this looks right");
  });

  it("goes on listening when he asks what to change, with the cards and their yes still there", async () => {
    await overview();
    await press("Change something");
    await doing(() => {
      sendTyped("I want to change something.");
    });
    await says("Sure, what would you like to change?");
    expect({
      box: answerBox() !== null,
      yes: labelled("Looks good") !== undefined,
      shown: shown(),
      answer: document.body.textContent.includes(
        "Sure, what would you like to change?"
      ),
    }).toStrictEqual({
      box: true,
      yes: true,
      shown: cards.map(onCard),
      answer: true,
    });

    // A card can be put right meanwhile, and the box put away again.
    await press("Edit point 2");
    await write("You send it to Kim.", "Enter");
    await press("Back");
    expect(cloud()).toContain("Check if this looks right");
    expect({
      box: answerBox(),
      shown: shown()[1],
      again: labelled("Change something") !== undefined,
    }).toStrictEqual({
      box: null,
      shown: onCard("You send it to Kim."),
      again: true,
    });
  });

  it("leaves what they put right when he sums up again unasked, and takes it anew once he goes to", async () => {
    await overview();
    await press("Edit point 2");
    await write("You send it to Kim.", "Enter");
    const right = [cards[0], "You send it to Kim.", cards[2]].map(onCard);
    // Long, a summary by its own words, and asking: but they asked for none.
    await says(`Just to be sure. ${summary}`);
    expect(shown()).toStrictEqual(right);
    await says(
      `${"Take all the time you need to read it through, nothing is in a hurry here. ".repeat(4)}Is it right?`
    );
    expect({
      shown: shown(),
      yes: labelled("Looks good") !== undefined,
    }).toStrictEqual({ shown: right, yes: true });

    await doing(() => {
      agents.at(-1)?.calls(partFunction, { part: "readback" });
    });
    await says(summary.replace("Sam", "Kim"));
    expect(shown()).toStrictEqual(
      [
        cards[0],
        "When it is right, you send it to Kim for approval.",
        cards[2],
      ].map(onCard)
    );
  });

  it("stays where they scrolled to as he answers a change, and opens at its top for the summary anew", async () => {
    await overview();
    await press("Change something");
    const list = document.querySelector<HTMLElement>(
      "section[aria-labelledby=interview-summary] > [tabindex]"
    );
    if (!list) {
      throw new Error("No summary");
    }
    list.scrollTop = 120;
    await doing(() => {
      sendTyped("It is Kim, not Sam.");
    });
    await says("I changed it: you send it to Kim. Is it right now?");
    const answered = list.scrollTop;
    await doing(() => {
      sendTyped("Say it all once more.");
    });
    await says(summary.replace("Sam", "Kim"));
    expect({ answered, anew: list.scrollTop }).toStrictEqual({
      answered: 120,
      anew: 0,
    });
  });

  it("takes a change typed in his cloud, sent once, with nothing there to talk with", async () => {
    await overview();
    await press("Change something");
    const box = answerBox();
    const inCloud = () =>
      [...(box?.closest("form")?.querySelectorAll("button") ?? [])].map(
        ({ textContent }) => textContent
      );
    expect({ focus: document.activeElement, buttons: inCloud() }).toStrictEqual(
      { focus: box, buttons: [] }
    );
    await writeIn(box, "Not Sam: I send it to Kim.");
    expect(inCloud()).toStrictEqual(["Send"]);
    await doing(() => {
      labelled("Send")?.click();
      labelled("Send")?.click();
    });
    expect({
      heard: agents
        .at(-1)
        ?.heard.filter(({ text }) => text === "Not Sam: I send it to Kim.")
        .length,
      left: box?.value,
      focus: document.activeElement,
    }).toStrictEqual({ heard: 1, left: "", focus: box });
  });

  it("changes the cards to what they typed with a snap of his fingers, and they agree to just that", async () => {
    await ranking();
    await toggle(1, "Most frustrating");
    await press("Back");
    const box = await sayItIsKim();
    await says("Done, it says Kim now. Is it right like this?");
    const line = { cards: shown().slice(0, 3), says: cloud() };
    // His fingers have gone, and the spark is on its way.
    await doing(nothing, 1800);
    const sparks = shown().slice(0, 3);
    await doing(nothing, 100);
    const turned = { cards: shown(), says: cloud() };
    expect([line, sparks, turned]).toStrictEqual([
      { cards: cards.map(onCard), says: "Right, I’ll change the card." },
      cards.map(onCard),
      { cards: kim, says: "Right, I’ll change the card." },
    ]);
    await doing(nothing, 900);
    expect({
      cards: shown(),
      picked: selected(),
      says: cloud(),
      // They can go on typing.
      focus: document.activeElement,
    }).toStrictEqual({
      cards: kim,
      picked: [null, "Most frustrating", null, null],
      says: "Done, it says Kim now. Is it right like this?",
      focus: box,
    });

    await skip();
    await approval.promise;
    expect(progressNow().facts.map(({ text }) => text)).toStrictEqual([
      "You check each invoice in Exact.",
      "You send it to Kim.",
      "About 400 invoices a month.",
      "On Fridays you call the bank.",
      "Most frustrating — When it is right, you send it to Kim for approval.",
    ]);
  });

  it("takes no yes while the cards are on their way to other words, and takes it once they are there", async () => {
    await overview();
    await sayItIsKim();
    const yes = labelled("Looks good");
    yes?.focus();
    await press("Looks good", 1800);
    expect({
      cards: shown().slice(0, 3),
      held: yes?.getAttribute("aria-disabled"),
      person: progressNow().person,
      heard: agents
        .at(-1)
        ?.heard.some(({ text }) => String(text).startsWith("Yes")),
    }).toStrictEqual({
      cards: cards.map(onCard),
      held: "true",
      person: "progress",
      heard: false,
    });
    // It has the new words by now, but is still coming round.
    await press("Looks good", 1000);
    expect({
      cards: shown(),
      person: progressNow().person,
      approved,
      focus: document.activeElement === yes,
    }).toStrictEqual({
      cards: kim,
      person: "progress",
      approved: [],
      focus: true,
    });

    await skip();
    await approval.promise;
    expect({ person: progressNow().person, approved }).toStrictEqual({
      person: "completed",
      approved: ["f1", "f2", "f3", "f4"],
    });
  });

  it("leaves no card and no pick of before when they replace all of it", async () => {
    await ranking();
    await toggle(0, "Most frustrating");
    await toggle(1, "Least relevant");
    await press("Back");
    await press("Change something");
    await doing(() => {
      sendTyped("Forget all of that. On Fridays I call the bank.");
    });
    await doing(() => {
      agents.at(-1)?.calls(noteFunction, {
        facts: [
          {
            tag: "step",
            text: "On Fridays you call the bank.",
            record: "Calls the bank on Fridays.",
            quote: "On Fridays I call the bank",
          },
        ],
        changes: ["f1", "f2", "f3"].map((id) => ({
          id,
          text: "",
          record: "",
        })),
      });
    }, 2800);
    expect({ cards: shown(), picked: selected() }).toStrictEqual({
      cards: [onCard("On Fridays you call the bank.")],
      picked: [null],
    });
    await press("Yes, that's right", 5000);
    await approval.promise;
    expect(approved).toStrictEqual(["f4"]);
  });

  it("leaves no card and no pick of before when he takes all of it out first, and writes down what replaces it next", async () => {
    await ranking();
    await toggle(0, "Most frustrating");
    await press("Back");
    await takeAllOut();
    expect({ cards: shown(), picked: selected() }).toStrictEqual({
      cards: [onCard(cards[0])],
      picked: [null],
    });
    await noteBank();
    expect({ cards: shown(), picked: selected() }).toStrictEqual({
      cards: [onCard("On Fridays you call the bank.")],
      picked: [null],
    });
    await press("Yes, that's right", 5000);
    await approval.promise;
    expect(approved).toStrictEqual(["f4"]);
  });

  it("keeps the card left when all of it is out once they write on it themselves", async () => {
    await overview();
    await takeAllOut();
    await press("Edit point 1");
    await write("You plan the week on Mondays.", "Enter");
    await noteBank();
    expect(shown()).toStrictEqual(
      ["You plan the week on Mondays.", "On Fridays you call the bank."].map(
        onCard
      )
    );
  });

  it.each([
    { when: "he says so", ms: 300 },
    { when: "the spark flies", ms: 1500 },
    { when: "the card comes round", ms: 2000 },
  ])(
    "ends the snap at once when motion is reduced as $when",
    async ({ ms }) => {
      const query = "(prefers-reduced-motion: reduce)";
      const reduce = window.matchMedia(query);
      let reduced = false;
      Object.defineProperty(reduce, "matches", { get: () => reduced });
      const matchMedia = window.matchMedia.bind(window);
      vi.spyOn(window, "matchMedia").mockImplementation((asked) =>
        asked === query ? reduce : matchMedia(asked)
      );
      await overview();
      await sayItIsKim();
      await doing(nothing, ms);
      expect(playing()).toStrictEqual({
        turning: 2,
        sky: ms < 750 ? 0 : 1,
        hand: 1,
      });
      await doing(() => {
        reduced = true;
        reduce.dispatchEvent(new Event("change"));
      });
      const still = { turning: 0, sky: 0, hand: 0 };
      expect({ cards: shown(), ...playing() }).toStrictEqual({
        cards: kim,
        ...still,
      });
      // Nothing of it was left to come.
      await doing(nothing, 3000);
      expect({ cards: shown(), ...playing() }).toStrictEqual({
        cards: kim,
        ...still,
      });
      expect(
        labelled("Yes, that's right")?.getAttribute("aria-disabled")
      ).not.toBe("true");
    }
  );

  it("changes the cards at once when motion is reduced", async () => {
    await overview();
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    Object.defineProperty(reduce, "matches", { value: true });
    vi.spyOn(window, "matchMedia").mockReturnValue(reduce);
    await sayItIsKim();
    await says("Done, it says Kim now. Is it right like this?");
    expect({ cards: shown(), says: cloud() }).toStrictEqual({
      cards: kim,
      says: "Done, it says Kim now. Is it right like this?",
    });
  });

  it("hands the focus on as the bin and Undo go: to Undo from the keyboard alone, then to the card put back", async () => {
    await overview();
    // With the pointer: a click that counts as one.
    await doing(() => {
      labelled("Remove point 2")?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, detail: 1 })
      );
    });
    expect({
      undo: labelled("Undo") !== undefined,
      taken: document.activeElement === labelled("Undo"),
    }).toStrictEqual({ undo: true, taken: false });
    await press("Undo");
    expect(focused()).toBe("Edit point 2");

    await press("Remove point 3");
    expect(focused()).toBe("Undo");
    await press("Undo");
    expect(focused()).toBe("Edit point 3");
  });

  it("keeps the focus on Undo as it draws in, and never takes it back once they have moved on", async () => {
    await overview();
    await press("Remove point 3");
    const undo = labelled("Undo");
    await heard();
    expect({
      same: labelled("Undo") === undo,
      focus: document.activeElement === undo,
    }).toStrictEqual({ same: true, focus: true });

    await press("Undo");
    await press("Remove point 2");
    expect(focused()).toBe("Undo");
    await doing(() => {
      labelled("Change something")?.focus();
    });
    await heard();
    expect({
      undo: labelled("Undo") !== undefined,
      focus: focused(),
    }).toStrictEqual({ undo: true, focus: "Change something" });
  });

  it("offers no Undo once the facts moved on: as they tell him what to change, or as he writes something down", async () => {
    await overview();
    await press("Remove point 2");
    await press("Change something");
    expect(labelled("Undo")).toBeUndefined();
    await doing(() => {
      sendTyped("The invoices are about 900 a month.");
    });
    await press("Remove point 1");
    expect(labelled("Undo")).toBeDefined();
    await doing(() => {
      agents.at(-1)?.calls(noteFunction, {
        facts: [],
        changes: [
          {
            id: "f3",
            text: "The invoices are about 900 a month.",
            record: "About 900 invoices a month.",
          },
        ],
      });
    });
    expect({
      undo: labelled("Undo"),
      fact: progressNow().facts[2]?.text,
    }).toStrictEqual({
      undo: undefined,
      fact: "The invoices are about 900 a month.",
    });
  });

  it("keeps the summary theirs to change and agree to once the conversation is gone", async () => {
    await overview();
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
      shown: onCard("You send it to Kim in finance."),
      fact: "You send it to Kim in finance.",
      opened: 1,
    });
    await press("Looks good");
    await press("Skip");
    expect(progressNow().person).toBe("completed");
  });

  it("opens the conversation again for a change when it is gone, the summary and their yes there all along", async () => {
    await overview();
    await doing(() => {
      agents[0]?.drops();
    });
    await press("Change something");
    const meanwhile = {
      box: answerBox() !== null,
      yes: labelled("Looks good") !== undefined,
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
      yes: labelled("Looks good") !== undefined,
    }).toStrictEqual({
      meanwhile: { box: true, yes: true, shown: cards.map(onCard) },
      opened: 2,
      heard: true,
      answer: true,
      shown: cards.map(onCard),
      yes: true,
    });
  });
});
