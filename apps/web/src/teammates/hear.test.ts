import type { Suggested } from "@grasp-os/shared/teammates";
import { describe, expect, it } from "vite-plus/test";

import { answeredBy, understood, unheard } from "./hear.ts";
import type { Told } from "./told.ts";

const told = (more: Partial<Told> = {}): Told => ({
  key: "key",
  talk: [],
  answers: ["Bodien", "Quotes"],
  ...more,
});
const heard = (more: Partial<Suggested> = {}): Suggested => ({
  reply: null,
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
        reply: "What does Kut always say?",
      })
    );

    expect([
      understood(
        none,
        "noem haar maar Lily",
        heard({ changes: { name: "Lily" }, reply: "Lily it is!" })
      ),
      understood(
        none,
        "call her Lily, she answers quotes",
        heard({
          changes: { name: "Lily" },
          answer: "she answers quotes",
          reply: "What does a good quote always say?",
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
        heard: undefined,
      },
      { answers: [], heard: "rude" },
      { answers: ["Maria del Carmen"], heard: undefined },
    ]);
  });

  it("acknowledges the job when a correction also gives the first task", () => {
    const before = told({ answers: ["Sam"] });
    const answer = "handle invoices";
    const words = "call her Ida and handle invoices";
    const changes = { name: "Ida" };
    const reply = "Ida will draft replies for you to review.";
    expect(
      understood(before, words, heard({ changes, answer, reply }))
    ).toMatchObject({
      answers: ["Ida", answer],
      heard: { reply },
    });
    expect(
      understood(before, words, heard({ changes, answer, reply: "How?" }))
    ).toMatchObject({
      answers: ["Ida", answer],
      heard: undefined,
    });
  });

  it("keeps a job and wishes through a rename, including a wish beside a correction", () => {
    const before = told({ wishes: ["No discounts"] });
    const after = understood(
      before,
      "Call her Nora, keep it short",
      heard({ changes: { name: "Nora" }, answer: "keep it short" })
    );
    expect(after).toMatchObject({
      answers: ["Nora", "Quotes"],
      wishes: ["No discounts", "keep it short"],
      heard: "renamed",
    });
    const rejected = understood(
      after,
      "Call her Kut, change to invoices",
      heard({
        changes: { name: "Kut", what: "invoices" },
        answer: "change to invoices",
      })
    );
    expect(rejected).toStrictEqual({ ...after, heard: "rude" });
    expect(
      understood(
        after,
        "no, invoices",
        heard({ changes: { what: "invoices" } })
      )
    ).toMatchObject({
      answers: ["Nora", "invoices"],
      wishes: after.wishes,
      heard: "changed",
    });
  });

  it("keeps a playful reply apart from the job and a request to finish apart from a wish", () => {
    const named = told({ answers: ["Bo"] });
    const task = understood(
      named,
      "check mail for unicorns lol",
      heard({
        answer: "check mail",
        reply: "I'll leave the unicorns to you 😄",
      })
    );
    expect(task).toStrictEqual({
      ...named,
      answers: ["Bo", "check mail"],
      heard: { reply: "I'll leave the unicorns to you 😄" },
    });
    expect(understood(task, "go ahead", heard())).toStrictEqual({
      ...task,
      heard: "ready",
    });
    expect(
      understood(task, "go ahead, use Dutch", heard({ answer: "use Dutch" }))
    ).toStrictEqual({ ...task, wishes: ["use Dutch"], heard: "wished" });
  });

  it("changes of a ready-made one only its name: the rest is a wish", () => {
    const ready = {
      role: "Quotes",
      starter: "quotes",
      about: "I quote.",
      first: "I ask.",
      way: "Short",
      asks: "Above 10%",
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
      answers: ["Sam", "Quotes"],
      wishes: ["write short"],
      heard: "renamed",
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
  it("keeps retries out of both the job and the instructions until they can be read", () => {
    const before = told({ answers: ["Bodien"] });
    const request = "call her Lily";
    const missed = unheard(before, request);
    expect(unheard(missed, request)).toStrictEqual({
      ...before,
      heard: { missed: request, unavailable: true },
    });
    expect(
      understood(missed, request, heard({ changes: { name: "Lily" } }))
    ).toMatchObject({ answers: ["Lily"], heard: "renamed" });
    const done = told();
    expect(unheard(unheard(done, "make it"), "make it")).toStrictEqual({
      ...done,
      heard: { missed: "make it", unavailable: true },
    });
  });
});
