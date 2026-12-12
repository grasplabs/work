import { describe, expect, it } from "vite-plus/test";

import { checkedNotes, toldBack } from "./notes.ts";

// What the agent writes down with its `note` tool, as the page checks it
// (notes.ts): what it sent is the browser's to change, so only facts whose
// words they said are kept, only changes to facts that are there, and
// whatever isn't a fact or a change at all is dropped.

/** Stephen's question, then one answer of theirs, heard in two parts with nothing of his between. */
const said = [
  { from: "stephen" as const, text: "What do you do here?" },
  {
    from: "person" as const,
    text: "I check the invoices in Exact every morning,",
  },
  { from: "person" as const, text: "then it waits two days." },
];

describe("the agent's notes, as the page keeps them", () => {
  it("keeps only facts whose words they said, also across a pause, and changes to facts that are there", () => {
    const { turn, left } = checkedNotes(
      {
        facts: [
          {
            tag: "step",
            text: "You check the invoices in Exact.",
            record: "Check the invoices in Exact.",
            quote: "check the invoices in Exact",
          },
          // Across the two parts of the answer, one answer as it is checked.
          {
            tag: "wait",
            text: "They wait two days.",
            record: "Invoices wait 2 days.",
            quote: "every morning, then it waits two days",
          },
          // Never said.
          {
            tag: "number",
            text: "You handle 200 a week.",
            record: "200 invoices a week.",
            quote: "two hundred a week",
          },
          // No kind of fact it knows.
          { tag: "secret", text: "Anything.", record: "x", quote: "I check" },
          // Not a fact at all.
          "write this down",
          { tag: "step", text: 3 },
        ],
        changes: [
          { id: "f1", text: "You check them in Exact.", record: "Check." },
          // A fact that isn't there, and no change at all.
          { id: "f9", text: "x", record: "x" },
          { id: 1 },
        ],
      },
      said,
      ["f1"],
      "week"
    );
    expect(
      checkedNotes(
        {
          facts: [{ tag: "case", text: "A file", record: "A file", quote: "" }],
          changes: [{ id: "f1", text: "Replace", record: "Replace" }],
          approved: true,
        },
        [],
        ["f1"],
        "week"
      ).turn
    ).toStrictEqual({ facts: [], changes: [], phase: "week" });
    expect({ turn, left }).toStrictEqual({
      turn: {
        facts: [
          {
            tag: "step",
            text: "You check the invoices in Exact.",
            record: "Check the invoices in Exact.",
            quote: "check the invoices in Exact",
          },
          {
            tag: "wait",
            text: "They wait two days.",
            record: "Invoices wait 2 days.",
            quote: "every morning, then it waits two days",
          },
        ],
        changes: [
          { id: "f1", text: "You check them in Exact.", record: "Check." },
        ],
        phase: "week",
      },
      left: [
        { why: "notSaid", tag: "number", text: "You handle 200 a week." },
        { why: "unknownTag", tag: "secret", text: "Anything." },
      ],
    });
  });

  it("keeps a fact whose area the agent sent as none, without an area", () => {
    const fact = {
      tag: "step",
      text: "You check the invoices in Exact.",
      record: "Check the invoices in Exact.",
      quote: "check the invoices in Exact",
    };
    expect(
      checkedNotes(
        { facts: [{ ...fact, area: null }], changes: [] },
        said,
        [],
        "week"
      ).turn.facts
    ).toStrictEqual([fact]);
  });

  it("keeps nothing of what isn't notes at all", () => {
    expect(
      ["nothing", null, [], { facts: "all of it", changes: 2 }].map(
        (noted) => checkedNotes(noted, said, [], "week").turn
      )
    ).toStrictEqual(
      Array.from({ length: 4 }, () => ({
        facts: [],
        changes: [],
        phase: "week",
      }))
    );
  });

  it("tells the agent what it kept, by ID, each fact it left out with the one reason why, and to go on talking", () => {
    expect([
      toldBack(
        [
          { id: "f2", tag: "step", text: "You check it." },
          { id: "f3", tag: "wait", text: "It waits." },
        ],
        1,
        [
          { why: "notSaid", tag: "number", text: "You handle 200 a week." },
          { why: "unknownTag", tag: "mood", text: "You like it." },
        ]
      ),
      toldBack([], 0, [{ why: "noQuote", tag: "step", text: "You scan it." }]),
      toldBack([], 0, []),
    ]).toStrictEqual([
      'Written down: [f2] step: You check it. [f3] wait: It waits. Changed: 1. Left out: number "You handle 200 a week.": its quote is not in their last answers as they said them; a quote copies a stretch of their words exactly, never in other words. Left out: mood "You like it.": "mood" is not one of the note tool\'s tags. Do not send them again. Carry on talking with them now.',
      'Nothing new written down. Left out: step "You scan it.": it has no quote of their own words. Do not send it again. Carry on talking with them now.',
      "Nothing new written down.",
    ]);
  });
});
