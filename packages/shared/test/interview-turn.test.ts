import { describe, expect, it } from "vite-plus/test";

import { checkedTurn } from "../src/interview-turn.ts";

// What Stephen may write down of what someone said (src/interview-turn.ts):
// pure logic, so tested on its own.

const answer =
  "So it lands in Zendesk, I copy the client number and check it in our sheet.";
const context = {
  answers: [{ text: answer, typed: true }],
  known: ["f1", "f2"],
};

/** A step as the model writes one down, from `quote`. */
const stepFrom = (quote: string) => ({
  tag: "step",
  text: "You do it.",
  record: "Do it.",
  quote,
});

type Notes = Parameters<typeof checkedTurn>[0];

/** `noted`, checked: the turn alone, for the tests that are not about what was left out. */
const checked = (
  noted: Partial<Notes>,
  said: Parameters<typeof checkedTurn>[1] = context
) => checkedTurn({ facts: [], changes: [], ...noted }, said).turn;

describe("a turn from the model", () => {
  it("keeps a fact as it was noted when its words were said", () => {
    const fact = {
      tag: "system",
      text: "The ticket lands in Zendesk.",
      record: "Tickets arrive in Zendesk.",
      quote: "it lands in Zendesk",
    };
    expect(checked({ facts: [fact] })).toStrictEqual({
      facts: [fact],
      changes: [],
    });
  });

  it("writes down only what was really said: a fact whose words are not in the answer is left out", () => {
    const turn = checked(
      {
        facts: [
          {
            tag: "step",
            text: "You approve the ticket.",
            record: "Approve the ticket.",
            quote: "I approve it",
          },
        ],
      },
      context
    );
    expect(turn.facts).toStrictEqual([]);
    const made = checked(
      {
        facts: [
          {
            tag: "number",
            text: "You handle 100 tickets every day.",
            record: "Handles 100 tickets a day.",
            quote: "",
          },
        ],
      },
      {
        ...context,
        answers: [{ text: "No idea. It changes all the time.", typed: true }],
      }
    );
    expect(made.facts).toStrictEqual([]);
  });

  it("takes the words of a fact as said but for capitals, quote marks and spaces, and marks them only when they stand there letter for letter", () => {
    const turn = checked(
      {
        facts: [
          {
            tag: "system",
            text: "The ticket lands in Zendesk.",
            record: "Tickets arrive in Zendesk.",
            quote: "It lands  in zendesk,",
          },
        ],
      },
      context
    );
    expect(turn.facts).toHaveLength(1);
    expect(turn.facts[0]?.quote).toBe("");
  });

  it("takes the words of a fact from any of their last three answers, and from none before", () => {
    const answers = [
      "First I print the invoice.",
      "Then it goes to the manager.",
      "She signs it on paper.",
      "After that I scan it again.",
    ].map((text) => ({ text, typed: true }));
    const turn = checked(
      {
        facts: [
          stepFrom("I print the invoice"),
          stepFrom("it goes to the manager"),
          stepFrom("She signs it"),
          stepFrom("I scan it again"),
        ],
      },
      { ...context, answers }
    );
    expect(turn.facts.map(({ quote }) => quote)).toStrictEqual([
      // From an answer before the last: kept, and marked nowhere.
      "",
      "",
      "I scan it again",
    ]);
  });

  it("takes a spoken answer with the spaces, hyphens and punctuation it was heard with, and never a word that was not said", () => {
    const answers = [
      "I open the file, and then... I book about 14 a week in exact on line. One takes 2,5 minutes.",
      "Nobody checks it. I send an email to the supplier with the invoice",
    ];
    const keptOf = (quote: string, typed: boolean) =>
      checked(
        { facts: [stepFrom(quote)] },
        {
          ...context,
          answers: answers.map((text) => (typed ? { text, typed } : { text })),
        }
      ).facts.length === 1;
    const quotes = [
      // Heard as two words, with a comma or a hyphen more or less.
      "Exact Online",
      "an e-mail to the supplier",
      "I open the file and then I book",
      // A word that was not said, however close.
      "I delete the file",
      "about 40 a week",
      "takes 25 minutes",
      "Somebody checks it",
      "the supplier without the invoice",
      // The same words in another order.
      "book it and then open the file",
    ];
    expect({
      spoken: quotes.filter((quote) => keptOf(quote, false)),
      typed: quotes.filter((quote) => keptOf(quote, true)),
    }).toStrictEqual({
      spoken: [
        "Exact Online",
        "an e-mail to the supplier",
        "I open the file and then I book",
      ],
      typed: [],
    });
  });

  it("takes a spoken quote without the sounds of a pause, or past where they broke off and said the same words again, and never one that leaves out a word", () => {
    const answers = [
      "I open the, uh, supplier portal. Then I compare the amounts on the, how do you call it, the amounts on the order. We send it to the client, not to the bookkeeper, and then we always wait.",
    ];
    const keptOf = (quote: string, typed: boolean) =>
      checked(
        { facts: [stepFrom(quote)] },
        {
          ...context,
          answers: answers.map((text) => (typed ? { text, typed } : { text })),
        }
      ).facts.length === 1;
    const quotes = [
      // Without the sound of a pause in the middle.
      "I open the supplier portal",
      // Past where they broke off: they picked up again with the same three words.
      "I compare the amounts on the order",
      // A word left out that changes what was said, a word left out, a word put right.
      "We send it to the bookkeeper",
      "the client and then we always wait",
      "and then we wait",
      "I opens the supplier portal",
    ];
    expect({
      spoken: quotes.filter((quote) => keptOf(quote, false)),
      typed: quotes.filter((quote) => keptOf(quote, true)),
    }).toStrictEqual({
      spoken: [
        "I open the supplier portal",
        "I compare the amounts on the order",
      ],
      typed: [],
    });
  });

  it.each([
    [
      "I send the invoices, no, I do not send the invoices to finance.",
      "I send the invoices to finance",
    ],
    [
      "I send the invoices, actually, my colleagues send the invoices to finance.",
      "I send the invoices to finance",
    ],
    [
      "Ik mag de facturen versturen, ik mag niet de facturen versturen naar de klant.",
      "Ik mag de facturen versturen naar de klant",
    ],
    [
      "Ik zie facturen uit het, ik zie geen facturen uit het vorige jaar.",
      "Ik zie facturen uit het vorige jaar",
    ],
    [
      "Ich darf die Rechnungen schicken, ich darf nicht die Rechnungen schicken, die noch offen sind.",
      "Ich darf die Rechnungen schicken, die noch offen sind",
    ],
    [
      "Ich sehe Rechnungen aus dem, ich sehe keine Rechnungen aus dem Vorjahr.",
      "Ich sehe Rechnungen aus dem Vorjahr",
    ],
    [
      "Yo envío las facturas, no envío las facturas a contabilidad.",
      "Yo envío las facturas a contabilidad",
    ],
    [
      "Je dois envoyer les factures, je ne dois pas envoyer les factures au client.",
      "Je dois envoyer les factures au client",
    ],
  ])("keeps the correction in a spoken answer: %s", (text, quote) => {
    const { turn, left } = checkedTurn(
      { facts: [stepFrom(quote), stepFrom(text)], changes: [] },
      { ...context, answers: [{ text }] }
    );
    expect({
      kept: turn.facts.map((fact) => fact.quote),
      refused: left.map(({ why }) => why),
    }).toStrictEqual({ kept: [text], refused: ["notSaid"] });
  });

  it("says what it leaves out, and why, one reason each", () => {
    const { turn, left } = checkedTurn(
      {
        facts: [
          { tag: "mood", text: "You like it.", record: "", quote: "Zendesk" },
          { tag: "step", text: " ", record: "", quote: "it lands in Zendesk" },
          {
            tag: "step",
            text: "You approve it.",
            record: "",
            quote: "I approve",
          },
          { tag: "step", text: "You pay it.", record: "", quote: "I pay it" },
          { tag: "step", text: "You check it.", record: "", quote: " " },
          {
            tag: "system",
            text: "The ticket lands in Zendesk.",
            record: "",
            quote: "it lands in Zendesk",
          },
        ],
        changes: [],
      },
      context
    );
    expect({ kept: turn.facts.length, left }).toStrictEqual({
      kept: 1,
      left: [
        { why: "unknownTag", tag: "mood", text: "You like it." },
        { why: "noText", tag: "step", text: "" },
        { why: "notSaid", tag: "step", text: "You approve it." },
        { why: "notSaid", tag: "step", text: "You pay it." },
        { why: "noQuote", tag: "step", text: "You check it." },
      ],
    });
  });

  it("keeps the area of their work a fact belongs to, trimmed, and none when it names none", () => {
    const turn = checked({
      facts: [
        { ...stepFrom("I copy the client number"), area: "  invoices " },
        { ...stepFrom("check it in our sheet"), area: "" },
      ],
    });
    expect(turn.facts.map(({ area }) => area)).toStrictEqual([
      "invoices",
      undefined,
    ]);
  });

  it("changes only facts that exist, and takes one out with an empty text", () => {
    const turn = checked(
      {
        changes: [
          { id: "f2", text: "", record: "" },
          { id: "f9", text: "x", record: "x" },
          { id: "f1", text: "You open it in Zendesk.", record: "" },
        ],
      },
      context
    );
    expect(turn.changes).toStrictEqual([
      { id: "f2", text: null, record: null },
      {
        id: "f1",
        text: "You open it in Zendesk.",
        record: "You open it in Zendesk.",
      },
    ]);
  });
});
