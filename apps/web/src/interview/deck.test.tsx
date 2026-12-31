// @vitest-environment happy-dom
import type { InterviewCard } from "@grasp-os/shared/interview-cards";
import type {
  InterviewFact,
  InterviewProgress,
} from "@grasp-os/shared/interview-links";
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { leaveInterview } from "./api.ts";
import {
  keepCard,
  keepPick,
  leaveCardOut,
  makeDeck,
  pickCard,
  putRight,
  titleCard,
  useDeck,
} from "./deck.ts";
import type { Deck } from "./deck.ts";
import {
  holdInterview,
  progressNow,
  releaseInterview,
  update,
} from "./kept.ts";
import { reachFakeInterview } from "./test-interview.ts";

// The cards at the end of the talk (deck.ts), and what doing something with
// one does to what they agree to after it: what they leave out or put right
// must never be agreed to as Stephen first wrote it down.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;
let deck: Deck | null = null;

const fact = (
  id: string,
  text: string,
  more: Partial<InterviewFact> = {}
): InterviewFact => ({ id, tag: "wait", text, record: text, ...more });

const buyer = fact("f1", "The buyer answers late.", { share: "team" });
const mail = fact("f2", "You mail the buyer every Friday.", { share: "team" });
const list = fact("f3", "You keep a list in Excel.", { tag: "workaround" });

const talked = (facts: InterviewFact[], said: string): InterviewProgress => ({
  person: "progress",
  told: true,
  mode: "talk",
  lines: [{ from: "person", text: said }],
  facts,
  phase: "readback",
  wants: "end",
  startedAt: Date.now(),
  confirmed: 0,
  adding: false,
  addedAt: 0,
});

const waiting: InterviewCard = {
  title: "Waiting for the buyer",
  said: ["The buyer answers late."],
  facts: ["f1", "f2"],
};
const listing: InterviewCard = {
  title: "Your own list",
  said: ["I keep a list."],
  facts: ["f3"],
};

const Shown = ({ onDeck }: { onDeck: (now: Deck | null) => void }) => {
  const now = useDeck();
  useLayoutEffect(() => {
    onDeck(now);
  }, [now, onDeck]);
  return null;
};

const holds = (now: Deck | null): void => {
  deck = now;
};

/** The deck made of an interview with `facts`, while core answers its cards with `cards`. */
const dealt = async (
  cards: () => Promise<InterviewCard[]>,
  progress: InterviewProgress
): Promise<void> => {
  let version = 1;
  reachFakeInterview({
    cards,
    save: async () => {
      version += 1;
      return await Promise.resolve({ saved: true, version });
    },
  });
  holdInterview({ kind: "own", version, progress });
  await act(async () => {
    root = createRoot(document.createElement("div"));
    root.render(<Shown onDeck={holds} />);
    void makeDeck();
    await vi.advanceTimersByTimeAsync(20_000);
  });
};

const places = () => deck?.cards.map(({ title, place }) => [title, place]);
const outNow = () =>
  progressNow()
    .facts.filter(({ out }) => out === true)
    .map(({ id }) => id);
const wishes = () =>
  progressNow()
    .facts.filter(({ tag, out }) => tag === "wish" && out !== true)
    .map(({ text, record }) => ({ text, record }));
const annoys = (title: string) => `This annoys me most: ${title}`;

describe("the cards at the end of the talk", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    releaseInterview();
    leaveInterview();
    vi.useRealTimers();
  });

  it("come one after the other, and one left out takes what it stands for out of the interview", async () => {
    await dealt(
      async () => await Promise.resolve([waiting, listing]),
      talked([buyer, mail, list], "The buyer answers late. I keep a list.")
    );
    const first = places();
    act(leaveCardOut);
    const second = places();
    act(keepCard);

    expect({ first, second, last: places(), out: outNow() }).toStrictEqual({
      first: [
        [waiting.title, "now"],
        [listing.title, "waits"],
      ],
      second: [
        [waiting.title, "out"],
        [listing.title, "now"],
      ],
      last: [
        [waiting.title, "out"],
        [listing.title, "kept"],
      ],
      out: ["f1", "f2"],
    });
  });

  it("keep what they did with them when they tell him more: one left out stays out, one that is right isn't asked again", async () => {
    const said = "The buyer answers late. I keep a list.";
    const typing: InterviewCard = {
      title: "Typing it over",
      said: ["I type it all over."],
      facts: [],
    };
    const planner: InterviewCard = {
      title: "Chasing the planner",
      said: ["I chase the planner."],
      facts: [],
    };
    let cards = [waiting, listing, planner];
    await dealt(
      async () => await Promise.resolve(cards),
      talked([buyer, mail, list], `${said} I chase the planner.`)
    );
    act(leaveCardOut);
    act(() => {
      titleCard("My own spreadsheet");
      keepCard();
    });
    act(keepCard);
    // More comes on one that was right, and one is new.
    cards = [
      waiting,
      listing,
      { ...planner, said: [...planner.said, "Every single day."] },
      typing,
    ];
    await act(async () => {
      update((now) => ({
        ...now,
        lines: [
          ...now.lines,
          {
            from: "person",
            text: "Every single day. I type it all over.",
          },
        ],
      }));
      void makeDeck();
      await vi.advanceTimersByTimeAsync(20_000);
    });

    expect(places()).toStrictEqual([
      ["My own spreadsheet", "kept"],
      [planner.title, "now"],
      [typing.title, "waits"],
    ]);
  });

  it("ask again about one that was right once Stephen wrote it down otherwise", async () => {
    let cards = [listing];
    await dealt(
      async () => await Promise.resolve(cards),
      talked([list], "I keep a list.")
    );
    act(keepCard);
    cards = [{ ...listing, title: "The list in Access" }];
    await act(async () => {
      update((now) => ({
        ...now,
        lines: [...now.lines, { from: "person", text: "It is in Access." }],
        facts: [{ ...list, text: "You keep a list in Access." }],
      }));
      void makeDeck();
      await vi.advanceTimersByTimeAsync(20_000);
    });

    expect(places()).toStrictEqual([["The list in Access", "now"]]);
  });

  it("are made from what he wrote down when core has none in time", async () => {
    await dealt(
      async () => await Promise.withResolvers<InterviewCard[]>().promise,
      talked([buyer, list], "It is slow. The buyer never answers.")
    );

    expect(
      deck?.cards.map(({ title, said }) => ({ title, said }))
    ).toStrictEqual([
      {
        title: "The buyer answers late",
        said: ["The buyer never answers."],
      },
      { title: "You keep a list in Excel", said: [] },
    ]);
  });

  it("keep the one that annoys them most as a wish, one alone however often they choose", async () => {
    await dealt(
      async () => await Promise.resolve([waiting, listing]),
      talked([buyer, mail, list], "I wait for the buyer, all day.")
    );
    act(keepCard);
    act(keepCard);
    act(() => {
      pickCard(0);
      keepPick(annoys);
    });
    const first = wishes();
    act(() => {
      pickCard(1);
      keepPick(annoys);
    });
    const other = wishes();
    act(() => {
      pickCard("none");
      keepPick(annoys);
    });

    expect({ first, other, none: wishes() }).toStrictEqual({
      first: [
        {
          text: annoys(waiting.title),
          record: `Most annoying — ${waiting.title}`,
        },
      ],
      other: [
        {
          text: annoys(listing.title),
          record: `Most annoying — ${listing.title}`,
        },
      ],
      none: [],
    });
  });
});

describe(putRight, () => {
  const agreed = { ...buyer, agreed: true as const };

  it("puts what he wrote down with a word they took away in their words, to agree to anew", () => {
    const { progress, facts } = putRight(
      talked([agreed, mail, list], "x"),
      waiting,
      "Waiting for the planner"
    );

    expect({ facts, now: progress.facts }).toStrictEqual({
      facts: ["f1"],
      now: [
        {
          ...buyer,
          text: "Waiting for the planner",
          record: "Waiting for the planner",
        },
        mail,
        list,
      ],
    });
  });

  it("leaves what he wrote down alone when only the small words change", () => {
    const { progress, facts } = putRight(
      talked([mail], "x"),
      { title: "Waiting for the buyer to answer", facts: ["f2"] },
      "Waiting on the buyer to answer"
    );

    expect({ facts, first: progress.facts[0] }).toStrictEqual({
      facts: ["f2", "f3"],
      first: mail,
    });
  });

  it("writes their words down beside his where nothing of his is wrong", () => {
    const { progress, facts } = putRight(
      talked([buyer, mail, list], "x"),
      { title: "Slow", facts: ["f1"] },
      "Slow every month"
    );

    expect({ facts, added: progress.facts.at(-1) }).toStrictEqual({
      facts: ["f1", "f4"],
      added: fact("f4", "Slow every month", { share: "team" }),
    });
  });
});
