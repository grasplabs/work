import type { Suggested } from "@grasp-os/shared/teammates";
import { describe, expect, it } from "vite-plus/test";

import { answeredBy, understood, unheard } from "./hear.ts";
import type { Told } from "./told.ts";

const told = (more: Partial<Told> = {}): Told => ({
  key: "key",
  talk: [],
  answers: ["Bodien", "Quotes", "Short", "Above 10%"],
  ...more,
});
const heard = (more: Partial<Suggested> = {}): Suggested => ({
  question: null,
  changes: {},
  answer: null,
  ...more,
});

describe(understood, () => {
  it("takes the name out of a sentence, and any other first words as they are", () => {
    const none = told({ answers: [] });

    expect([
      understood(
        none,
        "noem haar maar Lily",
        heard({ changes: { name: "Lily" } })
      ),
      understood(none, "Maria del Carmen", heard()),
    ]).toMatchObject([
      { answers: ["Lily"], heard: undefined },
      { answers: ["Maria del Carmen"], heard: undefined },
    ]);
  });

  it("changes what they told before, and takes the rest for their answer", () => {
    const next = understood(
      told({ answers: ["Bodien", "Quotes"] }),
      "no, invoices, short ones, and call her Lily",
      heard({
        changes: { name: "Lily", what: "Invoices", when: "Never" },
        answer: "short ones",
        question: "When?",
      })
    );

    expect(next).toMatchObject({
      answers: ["Lily", "Invoices", "short ones"],
      fitting: { 3: { question: "When?" } },
      heard: "renamed",
    });
    expect(
      understood(told(), "no, invoices", heard({ changes: { what: "Bills" } }))
    ).toMatchObject({
      answers: ["Bodien", "Bills", "Short", "Above 10%"],
      heard: "changed",
    });
  });

  it("changes of a ready-made one only its name: the rest is a wish", () => {
    const ready = {
      role: "Quotes",
      starter: "quotes",
      about: "I quote.",
      first: "I ask.",
    } as const;

    expect(
      understood(
        told({ ready }),
        "no invoices",
        heard({ changes: { what: "No invoices" }, answer: "no invoices" })
      )
    ).toMatchObject({
      answers: told().answers,
      wishes: ["no invoices"],
      heard: "wished",
    });
    expect(
      understood(
        told({ ready }),
        "call him Sam, and write short",
        heard({ changes: { name: "Sam" }, answer: "write short" })
      )
    ).toMatchObject({
      answers: ["Sam", "Quotes", "Short", "Above 10%"],
      wishes: ["write short"],
      heard: "renamed",
    });
  });

  it("has the new name in what was asked, and no other word", () => {
    const { fitting } = understood(
      told({
        answers: ["Sam", "Mail"],
        fitting: {
          2: { question: "Do you and Sam's team answer samen, Sam?" },
        },
      }),
      "Lily",
      heard({ changes: { name: "Lily" } })
    );

    expect(fitting).toStrictEqual({
      2: { question: "Do you and Lily's team answer samen, Lily?" },
    });
  });
});

describe(answeredBy, () => {
  it("keeps the name it had where another can't be one, and says so once more differently", () => {
    const rude = heard({ changes: { name: "Kut" } });
    const once = understood(told(), "noem haar Kut", rude);

    expect([once, understood(once, "toch Kut", rude)]).toMatchObject([
      { answers: told().answers, heard: "rude" },
      { answers: told().answers, heard: "rude again" },
    ]);
    expect(answeredBy(told({ answers: [] }), "asdf")).toMatchObject({
      answers: [],
      heard: "nonsense",
    });
  });
});

describe(unheard, () => {
  it("is an answer to what was asked, and is asked for once more where it may take something back", () => {
    const words = "call her Lily";
    const once = unheard(told(), words);

    expect(unheard(told({ answers: ["Bodien"] }), words)).toMatchObject({
      answers: ["Bodien", words],
      heard: undefined,
    });
    expect(once).toStrictEqual(told({ heard: "missed" }));
    expect(unheard(once, words)).toMatchObject({
      heard: "noted",
      wishes: [words],
    });
  });
});
