import { describe, expect, it } from "vite-plus/test";

import {
  answerOf,
  asStephenSays,
  checkedTurn,
  fileCalled,
  leftOut,
  markedPieces,
  turnAnswerMax,
} from "../src/interview-turn.ts";

// Stephen's own rules, applied to what the models write (src/interview-turn.ts):
// pure logic, so tested on its own. Ported with the rules from the
// prototype (grasplabs/prototype, packages/grasp: src/lib/interview-turn.test.ts).

const answer =
  "So it lands in Zendesk, I copy the client number and check it in our sheet.";
const context = {
  answers: [{ text: answer, typed: true }],
  known: ["f1", "f2"],
  phase: "story" as const,
};

/** A step as the model writes one down, from `quote`. */
const stepFrom = (quote: string) => ({
  tag: "step",
  text: "You do it.",
  record: "Do it.",
  quote,
});

/** The turn alone, for the tests that are not about what was left out. */
const checked = (
  value: unknown,
  said: Parameters<typeof checkedTurn>[1] = context
) => checkedTurn(value, said).turn;

describe("what Stephen may say", () => {
  it("keeps one question: what comes after it is not said", () => {
    expect(
      asStephenSays(
        "That sounds like a lot of chasing. Who gets it next? And how long does it wait?"
      )
    ).toBe("That sounds like a lot of chasing. Who gets it next?");
  });

  it.each([
    [
      "Got it. Who uses the plan after you, and how does it reach them?",
      "Got it. Who uses the plan after you?",
    ],
    [
      "What does WBS stand for here, and what do you check in the slots?",
      "What does WBS stand for here?",
    ],
    ["Wie stuurt hem dan terug, en waarom?", "Wie stuurt hem dan terug?"],
    ["Wer schickt es zurück, und warum?", "Wer schickt es zurück?"],
    ["Qui le renvoie, et pourquoi ?", "Qui le renvoie ?"],
    ["¿Quién lo devuelve, y por qué?", "¿Quién lo devuelve?"],
    [
      "When the receipt is missing, who do you ask, and how?",
      "When the receipt is missing, who do you ask?",
    ],
    ["Where do you keep it, and what's in it?", "Where do you keep it?"],
    [
      "After you send it on, who gets it, and how does it reach them?",
      "After you send it on, who gets it?",
    ],
    [
      "Nu je verhaal: wat deed je als eerste, en wat zag je daar?",
      "Nu je verhaal: wat deed je als eerste?",
    ],
  ])(
    "keeps the first of two questions that were joined into one sentence: %j",
    (line, kept) => {
      expect(asStephenSays(line)).toBe(kept);
    }
  );

  it('leaves one question whole, also when it has "and" or a choice in it', () => {
    expect(asStephenSays("Is that per day or per week?")).toBe(
      "Is that per day or per week?"
    );
    expect(
      asStephenSays(
        "I wrote down 40 a week, and now you say 15. Which one is right?"
      )
    ).toBe("I wrote down 40 a week, and now you say 15. Which one is right?");
    expect(
      asStephenSays(
        "What is the difference between how you do it and how Lisa does it?"
      )
    ).toBe(
      "What is the difference between how you do it and how Lisa does it?"
    );
    expect(asStephenSays("Who checks the hours and the rate?")).toBe(
      "Who checks the hours and the rate?"
    );
    expect(
      asStephenSays("Wat doe je met de aanvraag, en met de offerte?")
    ).toBe("Wat doe je met de aanvraag, en met de offerte?");
  });

  it("leaves out praise and filler, in the languages he speaks", () => {
    expect(asStephenSays("Great answer! Who approves it?")).toBe(
      "Who approves it?"
    );
    expect(asStephenSays("I completely understand. What happens then?")).toBe(
      "What happens then?"
    );
    expect(asStephenSays("Goede vraag. Wie keurt het goed?")).toBe(
      "Wie keurt het goed?"
    );
  });

  it("leaves a line that is fine as it is", () => {
    expect(asStephenSays("Mm-hm. Then?")).toBe("Mm-hm. Then?");
    expect(
      asStephenSays(
        "Walk me through it, from the moment it came in. Every step, even the small ones. I'll just listen."
      )
    ).toBe(
      "Walk me through it, from the moment it came in. Every step, even the small ones. I'll just listen."
    );
  });
});

describe("a turn from the model", () => {
  it("is taken as it is when it is whole", () => {
    const turn = checked(
      {
        say: "Mm-hm. Then?",
        tone: "softly",
        phase: "story",
        facts: [
          {
            tag: "system",
            text: "The ticket lands in Zendesk.",
            record: "Tickets arrive in Zendesk.",
            quote: "it lands in Zendesk",
          },
        ],
        changes: [],
        wants: "answer",
        more: false,
        approved: false,
      },
      context
    );
    expect(turn.say).toBe("Mm-hm. Then?");
    expect(turn.tone).toBe("softly");
    expect(turn.facts).toStrictEqual([
      {
        tag: "system",
        text: "The ticket lands in Zendesk.",
        record: "Tickets arrive in Zendesk.",
        quote: "it lands in Zendesk",
      },
    ]);
  });

  it("has no tone he does not have, and stays in the part it was in when none is named", () => {
    const turn = checked(
      {
        say: "Go on.",
        tone: "excited",
        phase: "party",
        facts: [],
        changes: [],
        wants: "nonsense",
      },
      context
    );
    expect(turn.tone).toBeNull();
    expect(turn.phase).toBe("story");
    expect(turn.wants).toBe("answer");
  });

  it("writes down only what was really said: a fact whose words are not in the answer is left out", () => {
    const turn = checked(
      {
        say: "Then?",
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
        say: "Okay.",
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
        say: "Then?",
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
        say: "Then?",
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
        { say: "Then?", facts: [stepFrom(quote)] },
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
        { say: "Then?", facts: [stepFrom(quote)] },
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
      { say: "Then?", facts: [stepFrom(quote), stepFrom(text)] },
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
        say: "Then?",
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

  it("keeps the example someone shared without a word", () => {
    const turn = checked(
      {
        say: "Thanks.",
        facts: [
          {
            tag: "case",
            text: "You shared the workflow file.",
            record: "Shared a file.",
            quote: "",
          },
          { tag: "step", text: "You open it.", record: "Open it.", quote: "" },
        ],
      },
      { ...context, answers: [{ text: "", typed: true }] }
    );
    expect(turn.facts.map((each) => each.tag)).toStrictEqual(["case"]);
  });

  it("keeps the start and the end of an answer that is too long, with a mark where the middle went", () => {
    const long = `First I open the ticket. ${"and then the same again ".repeat(190)}Correction: it is Outlook, not Gmail.`;
    const kept = answerOf(long);
    expect({
      tooLong: long.length > turnAnswerMax,
      fits: kept.length <= turnAnswerMax,
      start: kept.startsWith("First I open the ticket."),
      end: kept.endsWith("Correction: it is Outlook, not Gmail."),
      marked: kept.includes(leftOut.trim()),
      short: answerOf("  short  "),
    }).toStrictEqual({
      tooLong: true,
      fits: true,
      start: true,
      end: true,
      marked: true,
      short: "short",
    });
  });

  it("changes only facts that exist, and takes one out with an empty text", () => {
    const turn = checked(
      {
        say: "Got it.",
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

  it("says nothing and writes nothing while they are mid-sentence", () => {
    const turn = checked(
      {
        say: "What then?",
        more: true,
        facts: [{ tag: "step", text: "x", record: "x", quote: "" }],
      },
      context
    );
    expect(turn).toMatchObject({ say: "", more: true, facts: [] });
  });

  it("survives anything that is not a turn", () => {
    expect(checked(null, context)).toMatchObject({
      say: "",
      facts: [],
      changes: [],
      wants: "answer",
      more: false,
      approved: false,
    });
  });
});

describe("a shared file, as it is spoken of", () => {
  it("is its name without the ending that says what kind of file it is", () => {
    expect(fileCalled("workflow.pdf")).toBe("workflow");
    expect(fileCalled("Order_flow-2026.xml")).toBe("Order flow 2026");
    expect(fileCalled(".pdf")).toBe(".pdf");
    expect(fileCalled("notes")).toBe("notes");
  });
});

describe("what Stephen marked in a line, as staff read it", () => {
  it("marks each quote where it stands, whatever its capitals, and one mark per word", () => {
    expect(
      markedPieces("I open Exact, then I check the number.", [
        { quote: "check the number", tag: "step" },
        { quote: "i open exact", tag: "system" },
        { quote: "the number", tag: "number" },
        { quote: "never said", tag: "wish" },
      ])
    ).toStrictEqual([
      { text: "I open Exact", tag: "system" },
      { text: ", then I ", tag: null },
      { text: "check the number", tag: "step" },
      { text: ".", tag: null },
    ]);
  });
});
