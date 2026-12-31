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
  it("takes the name out of a sentence, keeps a job said beside it, and takes other first words as they are", () => {
    const none = told({ answers: [] });

    const refused = understood(
      none,
      "call her Kut, she answers quotes",
      heard({
        changes: { name: "Kut" },
        answer: "she answers quotes",
        question: "What does Kut always say?",
      })
    );

    expect([
      understood(
        none,
        "noem haar maar Lily",
        heard({ changes: { name: "Lily" } })
      ),
      understood(
        none,
        "call her Lily, she answers quotes",
        heard({
          changes: { name: "Lily" },
          answer: "she answers quotes",
          question: "What does a good quote always say?",
        })
      ),
      refused,
      understood(
        none,
        "Maria del Carmen",
        heard({ answer: "Maria del Carmen" })
      ),
    ]).toMatchObject([
      { answers: ["Lily"], heard: undefined },
      {
        answers: ["Lily", "she answers quotes"],
        fitting: { 2: { question: "What does a good quote always say?" } },
        heard: undefined,
      },
      { answers: [], heard: "rude" },
      { answers: ["Maria del Carmen"], heard: undefined },
    ]);
    expect(refused.fitting).toBeUndefined();
  });

  it("drops stale fitted questions when their underlying answer changes, and keeps unaffected context", () => {
    const quoteAsk = { 2: { question: "What does a good quote always say?" } };
    const atWay = understood(
      told({ answers: ["Bodien", "Quotes"], fitting: quoteAsk }),
      "no, invoices",
      heard({ changes: { what: "Invoices" } })
    );
    const atWhen = understood(
      told({
        answers: ["Bodien", "Quotes", "Both"],
        fitting: {
          2: { question: "Customers or your own inbox?" },
          3: { question: "May Bodien give a discount on a quote?" },
        },
      }),
      "no, invoices",
      heard({ changes: { what: "Invoices" } })
    );
    const reWay = understood(
      told({
        answers: ["Bodien", "Quotes", "Both", "I do"],
        fitting: {
          2: { question: "Customers or your own inbox?" },
          3: { question: "May Bodien give a discount on a quote?" },
        },
      }),
      "actually formal and brief",
      heard({ changes: { way: "Formal and brief" } })
    );

    expect(atWay.fitting).toBeUndefined();
    expect(atWhen.fitting).toStrictEqual({
      2: { question: "Customers or your own inbox?" },
    });
    expect(reWay.fitting).toStrictEqual({
      3: { question: "May Bodien give a discount on a quote?" },
    });
  });

  it("asks the open question again after a correction alone, and keeps no remark for it", () => {
    const before = told({
      answers: ["Bodien", "Orders"],
      fitting: { 2: { question: "What does Bodien always say?" } },
    });
    const remark = "Nora it is, that suits her well.";

    expect(
      understood(
        before,
        "call her Nora",
        heard({ changes: { name: "Nora" }, question: remark })
      )
    ).toMatchObject({
      answers: ["Nora", "Orders"],
      fitting: { 2: { question: "What does Nora always say?" } },
      heard: "renamed",
    });
    expect(
      understood(
        before,
        "no, invoices",
        heard({ changes: { what: "Invoices" }, question: remark })
      ).fitting
    ).toBeUndefined();
  });

  it("keeps the step open where they only have again what it knows, and takes an answer beside that", () => {
    const before = told({ answers: ["Bodien", "Quotes", "Short"] });
    const echo = { name: "Bodien", way: " short" };

    expect([
      understood(before, "asdf", heard({ changes: { way: "short" } })),
      understood(
        before,
        "haha",
        heard({ changes: { way: "Short" }, question: "😄" })
      ),
      understood(before, "above 10%", {
        ...heard({ changes: echo }),
        answer: "above 10%",
      }),
      understood(before, "just Bodien", heard({ changes: echo })),
    ]).toStrictEqual([
      { ...before, heard: { missed: "asdf" } },
      { ...before, heard: { reply: "😄" } },
      {
        ...before,
        answers: [...before.answers, "above 10%"],
        heard: undefined,
      },
      { ...before, fitting: undefined, heard: "renamed" },
    ]);
  });

  it("keeps the step and question intact on a refused rename, even with a remainder or question", () => {
    const before = told({
      answers: ["Noor", "Quotes"],
      fitting: { 2: { question: "What does a good quote always say?" } },
    });
    const refused = understood(
      before,
      "noem haar maar Kut, altijd kort",
      heard({
        changes: { name: "Kut", what: "Invoices" },
        answer: "altijd kort",
        question: "When should Kut ask you first?",
      })
    );

    expect(refused).toStrictEqual({
      ...before,
      heard: "rude",
    });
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
  it("is asked for once more at any step, as it may take something back, and the same words again are written down", () => {
    const words = "call her Lily";
    const asked = told({ answers: ["Bodien"] });
    const once = unheard(asked, words);

    expect(once).toStrictEqual({ ...asked, heard: { missed: words } });
    expect(unheard(once, "Quotes")).toStrictEqual({
      ...once,
      heard: { missed: "Quotes" },
    });
    expect(unheard(once, words)).toMatchObject({
      answers: ["Bodien", words],
      heard: undefined,
    });
    // Nothing usable came back: the same, and a remark in between starts anew.
    const twice = understood(once, words, heard());
    const between = understood(once, "haha", heard({ question: "😄" }));
    expect([
      understood(asked, words, heard()),
      twice,
      between,
      understood(between, words, heard()),
    ]).toMatchObject([
      { answers: ["Bodien"], heard: { missed: words } },
      { answers: ["Bodien", words], heard: undefined },
      { answers: ["Bodien"], heard: { reply: "😄" } },
      { answers: ["Bodien"], heard: { missed: words } },
    ]);
    expect(unheard(unheard(told(), words), words)).toMatchObject({
      heard: "noted",
      wishes: [words],
    });
  });
});
