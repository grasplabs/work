import { describe, expect, it } from "vite-plus/test";

import { items } from "./fixtures.ts";
import type { Bundle, Teammate } from "./fixtures.ts";
import {
  actionOf,
  draftsOf,
  fresh,
  linesOf,
  progressWords,
  reduce,
  wholeText,
  workWords,
  writingOf,
} from "./look-state.ts";
import type { LookChange, LookState, Outcome } from "./look-state.ts";

const bundle = items.find((each): each is Bundle => each.kind === "bundle");
const nova = items.find((each): each is Teammate => each.kind === "teammate");
if (bundle === undefined || nova === undefined) {
  throw new Error("The page shows a bundle of drafts and a teammate's work.");
}
const among = bundle.drafts.map(({ id }) => id);
const [sophie] = bundle.drafts;
const [reply, stage] = nova.actions;
if (sophie === undefined || reply === undefined || stage === undefined) {
  throw new Error("The bundle has drafts and the teammate has actions.");
}

const after = (...changes: readonly LookChange[]): LookState => {
  let state = fresh;
  for (const change of changes) {
    state = reduce(state, change);
  }
  return state;
};

const leaves = (
  id: string,
  kind: "sent" | "done" | "dismissed"
): LookChange => ({
  do: "leave",
  id,
  outcome: { kind },
  among,
});

const openIn = (state: LookState): string[] =>
  draftsOf({ state }, bundle).open.map(({ id }) => id);

/** What Copy takes of a reply that says Hi. */
const copied = (...changes: readonly LookChange[]) =>
  wholeText({ state: after(...changes) }, "sophie", sophie.envelope, "Hi");

/** Why the teammate's mail can't go to these. */
const blocked = (to: readonly string[]) =>
  actionOf(
    { state: after({ do: "address", id: "reply", changed: { to } }) },
    nova,
    reply
  ).blocked;

describe("a bundle's drafts", () => {
  it("opens the next one that waits, and Undo puts both back", () => {
    const sent = after(leaves("sophie", "sent"));
    expect(openIn(sent)).toStrictEqual(["daan"]);
    expect(openIn(reduce(sent, { do: "back", id: "sophie" }))).toStrictEqual([
      "sophie",
    ]);
  });

  it.each<LookChange>([
    { do: "choose", id: "daan", choice: 1 },
    { do: "write", key: "daan:0", from: "Hi", text: "Hi," },
    { do: "sign", id: "daan", signed: false },
    { do: "unfold", ids: ["daan"], open: true },
  ])("keeps the one that opened once it was worked on: $do", (work) => {
    const state = after(leaves("sophie", "sent"), work, {
      do: "back",
      id: "sophie",
    });
    expect(openIn(state)).toStrictEqual(["sophie", "daan"]);
  });

  it("goes round to the first that waits, past those that left", () => {
    const state = after(
      { do: "unfold", ids: ["sophie"], open: false },
      leaves("daan", "done"),
      leaves("clara", "sent")
    );
    expect(openIn(state)).toStrictEqual(["sophie", "willem"]);
  });
});

const until = new Date("2026-12-18T08:00:00Z");
const progress: [string, readonly Outcome[]][] = [
  ["4 drafts ready", []],
  ["1 of 4 sent", [{ kind: "sent" }]],
  ["1 dismissed · 3 remaining", [{ kind: "dismissed" }]],
  [
    "1 sent · 1 snoozed · 2 remaining",
    [{ kind: "snoozed", until }, { kind: "sent" }],
  ],
  ["All 4 drafts sent", Array.from({ length: 4 }, () => ({ kind: "sent" }))],
  [
    "4 drafts dismissed",
    Array.from({ length: 4 }, () => ({ kind: "dismissed" })),
  ],
  [
    "1 sent · 1 marked done · 1 snoozed · 1 dismissed",
    [
      { kind: "sent" },
      { kind: "done" },
      { kind: "snoozed", until },
      { kind: "dismissed" },
    ],
  ],
];

describe("a bundle's progress", () => {
  it.each(progress)("says %s", (words, outcomes) => {
    const state = after(
      ...outcomes.map((outcome, at): LookChange => ({
        do: "leave",
        id: among[at] ?? "",
        outcome,
      }))
    );
    expect(progressWords({ state }, bundle)).toBe(words);
  });
});

describe("an envelope's Cc and Bcc", () => {
  const ready = { ...sophie.envelope, cc: [], bcc: [] };
  const line = (which: "bcc" | "cc", open: boolean): LookChange => ({
    do: "line",
    id: "sophie",
    ready,
    line: which,
    open,
  });
  const shown = (state: LookState) => linesOf({ state }, "sophie", ready);

  it("are open together, whichever came first, and close each on its own", () => {
    const both = after(line("bcc", true), line("cc", true));
    expect(shown(both)).toStrictEqual(["cc", "bcc"]);
    expect(shown(reduce(both, line("cc", false)))).toStrictEqual(["bcc"]);
  });

  it("lose only the empty one when the envelope is left", () => {
    const state = after(
      line("cc", true),
      line("bcc", true),
      { do: "address", id: "sophie", changed: { cc: ["ann@acme.example"] } },
      { do: "tidy", id: "sophie", ready }
    );
    expect(shown(state)).toStrictEqual(["cc"]);
  });

  it("let go of their people when closed", () => {
    const state = after(
      line("cc", true),
      { do: "address", id: "sophie", changed: { cc: ["ann@acme.example"] } },
      line("cc", false),
      line("cc", true)
    );
    expect(state.envelopes.sophie?.cc).toStrictEqual([]);
  });
});

describe("a reply's words", () => {
  it("takes typing and rewrites back in the order they came, and puts them again", () => {
    const key = "sophie:0";
    const text = (state: LookState) => writingOf({ state }, key, "One.").text;
    const span = { start: 0, end: 4 };
    let state = after(
      { do: "write", key, from: "One.", text: "One. a" },
      {
        do: "rewrite",
        key,
        from: "One. a",
        text: "Two. a",
        picked: span,
        placed: span,
      },
      { do: "write", key, from: "Two. a", text: "Two. ab" }
    );
    const seen: string[] = [];
    for (const step of [
      "undo",
      "undo",
      "undo",
      "undo",
      "redo",
      "redo",
    ] as const) {
      state = reduce(state, { do: step, key });
      seen.push(text(state));
    }
    expect(seen).toStrictEqual([
      "Two. a",
      "One. a",
      "One.",
      "One.",
      "One. a",
      "Two. a",
    ]);
  });

  it("copies a mail with the signature of the mailbox it goes out from, or with none", () => {
    expect(copied()).toBe("Hi\n\nRuben Altena\nFounder, Acme");
    expect(
      copied({
        do: "address",
        id: "sophie",
        changed: { from: "sales@acme.nl" },
      })
    ).toBe("Hi\n\nAcme Sales Team\nacme.nl");
    expect(copied({ do: "sign", id: "sophie", signed: false })).toBe("Hi");
  });
});

describe("a teammate's action", () => {
  it("says who gets it and where it goes as the person made it", () => {
    const state = after(
      { do: "stage", id: "stage", stage: "Negotiation" },
      {
        do: "address",
        id: "reply",
        changed: { to: ["ann@acme.example"], cc: ["ben@acme.example"] },
      }
    );
    expect(actionOf({ state }, nova, stage)).toMatchObject({
      title: "Move Hofstra to Negotiation",
      done: "Moved Hofstra to Negotiation",
    });
    expect(actionOf({ state }, nova, reply).title).toBe(
      "Reply to ann@acme.example and 1 more"
    );
  });

  it("waits while the person handles it, whatever else is wrong", () => {
    const state = after(
      { do: "address", id: "reply", changed: { to: [] } },
      { do: "seat", seat: "you" }
    );
    expect(workWords({ state }, nova)).toBe("You're handling Hofstra");
    for (const action of nova.actions) {
      expect(actionOf({ state }, nova, action).blocked).toBe(
        "You're handling Hofstra. Hand back to let Nova go on."
      );
    }
  });

  it("can't be approved without someone to get it, or with half an address", () => {
    expect(blocked([])).toBe("Add someone to send it to first.");
    expect(blocked(["ann@"])).toBe("“ann@” isn't a full address yet.");
    expect(blocked(["ann@acme.example"])).toBeUndefined();
  });
});
