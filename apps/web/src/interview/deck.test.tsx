// @vitest-environment happy-dom
import type { InterviewCard } from "@grasp-os/shared/interview-cards";
import type {
  InterviewFact,
  InterviewProgress,
} from "@grasp-os/shared/interview-links";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act, useLayoutEffect } from "react";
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

import { leaveInterview } from "./api.ts";
import { Cards } from "./cards.tsx";
import { Card } from "./deck-card.tsx";
import {
  cardsKept,
  keepCard,
  keepPick,
  leaveCardOut,
  makeDeck,
  notesBeside,
  pickCard,
  putRight,
  titleCard,
  useDeck,
} from "./deck.ts";
import type { Deck } from "./deck.ts";
import {
  holdInterview,
  keepNow,
  progressNow,
  releaseInterview,
  update,
} from "./kept.ts";
import { OurTalk } from "./our-talk.tsx";
import { reopened, withLineText, withoutLine } from "./progress.ts";
import { coreFailing, reachFakeInterview } from "./test-interview.ts";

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
  beforeAll(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    releaseInterview();
    leaveInterview();
    document.body.replaceChildren();
    vi.restoreAllMocks();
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

  it("clear kept cards when switching interviews and ignore late cards from the previous interview", async () => {
    await dealt(
      async () => await Promise.resolve([waiting, listing]),
      talked([buyer, mail, list], "The buyer answers late. I keep a list.")
    );
    act(keepCard);
    act(keepCard);
    act(() => {
      pickCard(0);
      releaseInterview();
      holdInterview({
        kind: "own",
        version: 1,
        progress: {
          ...talked([buyer], "The buyer answers late."),
          startedAt: 123,
        },
      });
    });
    const afterSwitch = cardsKept();

    // A slow card request from interview A resolves after switching to interview B.
    const slow = Promise.withResolvers<InterviewCard[]>();
    reachFakeInterview({ cards: async () => await slow.promise });
    await act(async () => {
      void makeDeck();
      await Promise.resolve();
    });
    act(() => {
      releaseInterview();
      holdInterview({
        kind: "own",
        version: 1,
        progress: { ...talked([list], "I keep a list."), startedAt: 456 },
      });
    });
    await act(async () => {
      slow.resolve([waiting]);
      await vi.advanceTimersByTimeAsync(20_000);
    });

    expect({
      afterSwitch,
      deckAfterLate: deck,
      keptAfterLate: cardsKept(),
    }).toStrictEqual({
      afterSwitch: [],
      deckAfterLate: null,
      keptAfterLate: [],
    });
  });

  it("keep cards across pause/resume and unrelated edits, but invalidate outdated cards on edits or removals", async () => {
    let asks = 0;
    const progress: InterviewProgress = {
      ...talked([buyer, mail, list], "The buyer answers late."),
      lines: [
        { from: "person", text: "The buyer answers late." },
        { from: "person", text: "I keep a list. I work on Mondays." },
      ],
    };
    await dealt(async () => {
      asks += 1;
      return await Promise.resolve([waiting, listing]);
    }, progress);
    act(keepCard);
    act(keepCard);
    act(() => {
      pickCard(0);
    });

    // Ordinary pause and resume without talk changes keeps the deck and choice.
    await act(async () => {
      update((now) => ({ ...now, person: "incomplete", seenAt: 100 }));
      update((now) => ({ ...now, person: "progress", seenAt: 200 }));
      void makeDeck();
      await vi.advanceTimersByTimeAsync(20_000);
    });
    const afterPauseResume = {
      asks,
      mine: deck?.mine,
      kept: cardsKept().length,
    };

    // An unrelated edit preserves both cards and the retained top choice.
    act(() => {
      update((now) =>
        withLineText(now, 1, "I keep a list. I work on Tuesdays.")
      );
    });
    const afterUnrelated = cardsKept().map(({ card, most }) => [
      card.title,
      most,
    ]);

    // Editing a quoted sentence (same line count) invalidates that card and its PDF title/choice.
    act(() => {
      update((now) => withLineText(now, 0, "The supplier answers on time."));
    });
    const afterRelatedEdit = cardsKept().map(({ card, most }) => [
      card.title,
      most,
    ]);

    // Downloading the PDF from OurTalk does not copy the outdated title or top choice.
    let downloaded: Blob | undefined;
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      if (blob instanceof Blob) {
        downloaded = blob;
      }
      return "blob:test";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const host = document.createElement("div");
    document.body.append(host);
    const pdfRoot = createRoot(host);
    await act(async () => {
      pdfRoot.render(
        <I18nProvider i18n={i18n}>
          <OurTalk name="Oli" takes="changes" />
        </I18nProvider>
      );
      await Promise.resolve();
    });
    await act(async () => {
      [...host.querySelectorAll("button")]
        .find((button) => button.textContent?.includes("Read or download"))
        ?.click();
      await Promise.resolve();
    });
    await act(async () => {
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === "Download")
        ?.click();
      await Promise.resolve();
    });
    act(() => {
      pdfRoot.unmount();
    });
    const pdfText = await downloaded?.text();

    // Asking for cards again rebuilds even though the person line count stayed 2.
    await act(async () => {
      void makeDeck();
      await vi.advanceTimersByTimeAsync(20_000);
    });
    const asksAfterEdit = asks;

    // Removing a line (same person line count) also triggers a rebuild.
    await act(async () => {
      update((now) => withoutLine(now, 1));
      void makeDeck();
      await vi.advanceTimersByTimeAsync(20_000);
    });

    expect({
      afterPauseResume,
      afterUnrelated,
      afterRelatedEdit,
      pdfHasOutdatedTitle: pdfText?.includes(waiting.title),
      pdfHasOutdatedMost: pdfText?.includes("This annoys you most."),
      pdfHasStillValid: pdfText?.includes(listing.title),
      asksAfterEdit,
      asksAfterRemoval: asks,
    }).toStrictEqual({
      afterPauseResume: { asks: 1, mine: 0, kept: 2 },
      afterUnrelated: [
        [waiting.title, true],
        [listing.title, false],
      ],
      afterRelatedEdit: [[listing.title, false]],
      pdfHasOutdatedTitle: false,
      pdfHasOutdatedMost: false,
      pdfHasStillValid: true,
      asksAfterEdit: 2,
      asksAfterRemoval: 3,
    });
  });

  it("ask again when a later summary attaches a new fact to an accepted card", async () => {
    const extra = fact("f4", "You check the list every morning.");
    let cards = [listing];
    await dealt(
      async () => await Promise.resolve(cards),
      talked([list], "I keep a list.")
    );
    act(keepCard);
    cards = [{ ...listing, facts: ["f3", "f4"] }];
    await act(async () => {
      update((now) => ({
        ...now,
        lines: [
          ...now.lines,
          { from: "person", text: "I check it every morning." },
        ],
        facts: [...now.facts, extra],
      }));
      void makeDeck();
      await vi.advanceTimersByTimeAsync(20_000);
    });

    expect({
      places: places(),
      beside: notesBeside(progressNow().facts, deck?.cards ?? []).map(
        ({ id }) => id
      ),
    }).toStrictEqual({
      places: [[listing.title, "now"]],
      beside: ["f3", "f4"],
    });
  });

  it("wait for a reopened interview's save before asking for cards, and fall back to local facts if saving fails", async () => {
    const completed: InterviewProgress = {
      ...talked([list], "I keep a list."),
      person: "completed",
    };
    const saveGate = Promise.withResolvers<{ saved: true; version: number }>();
    let askedCards = 0;
    reachFakeInterview({
      save: async () => await saveGate.promise,
      cards: async () => {
        askedCards += 1;
        return await Promise.resolve([waiting]);
      },
    });
    holdInterview({ kind: "own", version: 1, progress: completed });
    root = createRoot(document.createElement("div"));
    act(() => {
      root?.render(<Shown onDeck={holds} />);
      update(reopened);
      update((now) => ({
        ...now,
        lines: [
          ...now.lines,
          { from: "person", text: "The buyer answers late." },
        ],
        facts: [...now.facts, buyer],
      }));
      keepNow();
    });
    await act(async () => {
      void makeDeck();
      await Promise.resolve();
    });
    const askedBeforeSave = askedCards;
    await act(async () => {
      saveGate.resolve({ saved: true, version: 2 });
      await vi.advanceTimersByTimeAsync(20_000);
    });
    const askedAfterSave = askedCards;

    // When a save fails, cards() is not called on stale server state; local facts are used instead.
    let askedWhenFailing = 0;
    reachFakeInterview({
      save: async () => {
        await Promise.resolve();
        throw coreFailing();
      },
      cards: async () => {
        askedWhenFailing += 1;
        return await Promise.resolve([waiting]);
      },
    });
    const extra = fact("f4", "You check the export by hand.", {
      tag: "workaround",
    });
    await act(async () => {
      update((now) => ({
        ...now,
        lines: [...now.lines, { from: "person", text: "I check the export." }],
        facts: [...now.facts, extra],
      }));
      void makeDeck();
      await vi.advanceTimersByTimeAsync(20_000);
    });

    expect({
      askedBeforeSave,
      askedAfterSave,
      askedWhenFailing,
      fallbackTitles: deck?.cards.map(({ title }) => title),
    }).toStrictEqual({
      askedBeforeSave: 0,
      askedAfterSave: 1,
      askedWhenFailing: 0,
      fallbackTitles: [
        "The buyer answers late",
        "You keep a list in Excel",
        "You check the export by hand",
      ],
    });
  });

  it("discard a pending title edit and remove all original facts when Leave out is pressed", async () => {
    await dealt(
      async () => await Promise.resolve([waiting, listing]),
      talked([buyer, mail, list], "The buyer answers late. I keep a list.")
    );
    const current = deck?.cards[0];
    if (current === undefined) {
      throw new Error("no card");
    }
    const host = document.createElement("div");
    document.body.append(host);
    const cardRoot = createRoot(host);
    await act(async () => {
      cardRoot.render(
        <I18nProvider i18n={i18n}>
          <Card
            all={false}
            flat={false}
            setting={{ size: 24, lines: 2, named: 92, saidLines: 4 }}
            card={current}
            middle={200}
            mine={null}
            onLook={() => {}}
            onOpen={() => {}}
            onPick={() => {}}
            opened={false}
            spot={{
              x: 0,
              y: 200,
              width: 300,
              height: 400,
              scale: 1,
              turn: 0,
              front: 1,
            }}
          />
        </I18nProvider>
      );
      await Promise.resolve();
    });
    await act(async () => {
      host
        .querySelector<HTMLButtonElement>('[aria-label="Change the name"]')
        ?.click();
      await Promise.resolve();
    });
    const field = host.querySelector("textarea");
    const leaveOut = host.querySelector<HTMLButtonElement>(
      '[aria-label="Leave out"]'
    );
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value"
      )?.set?.call(field, "Waiting for the planner");
      field?.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    await act(async () => {
      leaveOut?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      field?.dispatchEvent(
        new FocusEvent("blur", { bubbles: true, relatedTarget: leaveOut })
      );
      leaveOut?.click();
      await Promise.resolve();
    });
    act(() => {
      cardRoot.unmount();
    });

    expect({
      f1Text: progressNow().facts.find(({ id }) => id === "f1")?.text,
      out: outNow(),
    }).toStrictEqual({
      f1Text: buyer.text,
      out: ["f1", "f2"],
    });
  });

  it("remove all original facts on Leave out even after a committed rename detached one", async () => {
    await dealt(
      async () => await Promise.resolve([waiting, listing]),
      talked([buyer, mail, list], "The buyer answers late. I keep a list.")
    );
    act(() => {
      titleCard("Waiting for the planner");
      leaveCardOut();
    });

    expect(outNow()).toStrictEqual(["f1", "f2"]);
  });

  it("leaves a detached note on its own card when the edited card comes back", async () => {
    let cards = [waiting];
    await dealt(
      async () => await Promise.resolve(cards),
      talked([buyer, mail], "The buyer answers late.")
    );
    act(() => {
      titleCard("Waiting for the planner");
      keepCard();
    });
    const extra = fact("f4", "You call the planner.");
    cards = [
      { ...waiting, title: "Waiting for the planner", facts: ["f1", "f4"] },
      { title: "Weekly mail", said: ["I mail on Fridays."], facts: ["f2"] },
    ];
    await act(async () => {
      update((now) => ({
        ...now,
        lines: [...now.lines, { from: "person", text: "I mail on Fridays." }],
        facts: [...now.facts, extra],
      }));
      void makeDeck();
      await vi.advanceTimersByTimeAsync(20_000);
    });
    act(leaveCardOut);

    expect(outNow()).toStrictEqual(["f1", "f4"]);
  });

  it("leaves a note reassigned to another card alone when the reissued card is left out", async () => {
    let cards = [waiting];
    await dealt(
      async () => await Promise.resolve(cards),
      talked([buyer, mail], "The buyer answers late.")
    );
    act(keepCard);
    const extra = fact("f4", "You call the buyer.");
    cards = [
      { ...waiting, facts: ["f1", "f4"] },
      { title: "Weekly mail", said: ["I mail on Fridays."], facts: ["f2"] },
    ];
    await act(async () => {
      update((now) => ({
        ...now,
        lines: [...now.lines, { from: "person", text: "I mail on Fridays." }],
        facts: [...now.facts, extra],
      }));
      void makeDeck();
      await vi.advanceTimersByTimeAsync(20_000);
    });
    act(leaveCardOut);

    expect(outNow()).toStrictEqual(["f1", "f4"]);
  });

  it("keep Something's missing available after picking a card or choosing None until Finish", async () => {
    await dealt(
      async () => await Promise.resolve([waiting, listing]),
      talked([buyer, mail, list], "The buyer answers late. I keep a list.")
    );
    act(keepCard);
    act(keepCard);
    const host = document.createElement("div");
    document.body.append(host);
    const cardsRoot = createRoot(host);
    await act(async () => {
      cardsRoot.render(
        <I18nProvider i18n={i18n}>
          <Cards onChange={() => {}} />
        </I18nProvider>
      );
      await Promise.resolve();
    });
    const hasButton = (label: string) =>
      [...host.querySelectorAll("button")].some(
        (button) => button.textContent === label
      );
    act(() => {
      pickCard(0);
    });
    const afterPick = {
      finish: hasButton("Finish"),
      missing: hasButton("Something’s missing"),
    };
    act(() => {
      pickCard("none");
    });
    const afterNone = {
      finish: hasButton("Finish"),
      missing: hasButton("Something’s missing"),
    };
    act(() => {
      cardsRoot.unmount();
    });

    expect({ afterPick, afterNone }).toStrictEqual({
      afterPick: { finish: true, missing: true },
      afterNone: { finish: true, missing: true },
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
