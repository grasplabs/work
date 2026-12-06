import type {
  MapAnalysis,
  MapDraft,
  MapSlide,
} from "@grasp-os/shared/opportunity-map";
import { eurosPerYear } from "@grasp-os/shared/opportunity-map";
import { describe, expect, it } from "vite-plus/test";

import {
  foldTeams,
  mapProblems,
  numbersIn,
  privateProblems,
  themeProblems,
} from "../src/onboarding/opportunity-map-checks.ts";
import type { MapInput } from "../src/onboarding/opportunity-map-checks.ts";
import { compilations } from "./regexp-compilations.ts";

// The opportunity map's checks in code (src/onboarding/opportunity-map-checks.ts),
// run on every draft before it is kept: pure logic, so tested on its own.
// The ways a draft can fail them, tried here:
//
// - Resting a line on something it wasn't given, or a theme on an
//   opportunity that isn't the company's.
// - A quote that isn't what the kickoff or an opinion said, word for word.
// - Naming someone on the staff list: whole, by a part of their name, any
//   way of case; while leadership may be quoted naming them.
// - Naming a team under five people.
// - A figure the model worked out itself, or made up; while rounding a
//   large figure, a few of something and a year stay allowed.
// - Teams under five shown on their own, or counted together while even
//   together they are fewer than five.

const input: MapInput = {
  locale: "en",
  kickoff: {
    transcript:
      "CEO: We want our finance team to stop retyping invoices. Ingrid Jansen in finance spends her mornings on it. We have about 120 invoices a week.",
    fields: [{ field: "goals", text: "Stop retyping invoices in finance." }],
  },
  teams: [{ id: "finance", name: "Finance", people: 8 }],
  opportunities: [
    {
      id: "opportunity:invoices",
      name: "Supplier invoices",
      team: "Finance",
      steps: ["Open the PDF", "Type it into Exact", "Approve"],
      casesPerWeek: 120,
      hoursPerWeek: 31,
      hoursRange: { low: 17, high: 58 },
      countFrom: 14,
      form: "workflow",
      setup: ["Exact"],
      personApproves: [3],
      covers: null,
    },
  ],
  claims: [
    {
      id: "claim:c1",
      team: "Finance",
      kind: "timeSink",
      text: "Invoices are typed in by hand.",
    },
  ],
  opinions: [
    {
      id: "opinion:o1",
      kind: "blocker",
      text: "Approvals wait days for one signature.",
    },
  ],
  coverage: { talked: 41, asked: 50, teamsHeard: 9, teams: 10 },
  names: ["Ingrid Jansen", "Bo Li"],
  smallTeams: ["Legal"],
};

const analysis: MapAnalysis = {
  themes: [
    {
      title: "Invoices without typing",
      claim: "Finance loses 31 hours a week to typing invoices.",
      opportunities: ["opportunity:invoices"],
    },
  ],
  efforts: [{ opportunity: "opportunity:invoices", effort: "medium" }],
};

const slide = (changes: Partial<MapSlide> = {}): MapSlide => ({
  kind: "summary",
  title: `Finance can win back 31 hours a week, €${eurosPerYear(31).toLocaleString("en")} a year`,
  points: [
    {
      text: "41 of 50 people took part, 82%.",
      sources: ["coverage"],
    },
  ],
  quotes: [],
  ...changes,
});

const draftOf = (...slides: MapSlide[]): MapDraft => ({
  headline: "Typing invoices costs Finance 31 hours a week",
  slides,
});

describe("the opportunity map's checks", () => {
  it("keeps a draft whose every line rests on what it was given", () => {
    expect(mapProblems(input, analysis, draftOf(slide()))).toStrictEqual([]);
  });

  it("refuses a line resting on an id it wasn't given, and a theme of an opportunity that isn't the company's", () => {
    const problems = mapProblems(
      input,
      {
        ...analysis,
        themes: [
          {
            title: "Payroll",
            claim: "Payroll.",
            opportunities: ["opportunity:payroll"],
          },
        ],
      },
      draftOf(
        slide({ points: [{ text: "Typing hurts.", sources: ["claim:c9"] }] })
      )
    );
    expect(problems.map(({ staff }) => staff)).toStrictEqual([
      "theme 1 names an opportunity it wasn't given.",
      '"opportunity:invoices" has hours and is in no theme.',
      "slide 1 (summary), point 1, rests on a source it wasn't given.",
    ]);
  });

  it("refuses a quote that isn't word for word, and keeps one that is, whatever its case and quotation marks", () => {
    const kept = slide({
      kind: "asked",
      quotes: [
        {
          text: "we want our finance team to stop retyping invoices",
          from: "kickoff",
        },
        { text: "Approvals wait days", from: "opinion:o1" },
      ],
    });
    expect(mapProblems(input, analysis, draftOf(kept))).toStrictEqual([]);
    const made = slide({
      kind: "asked",
      quotes: [
        { text: "We want to automate all of finance", from: "kickoff" },
        { text: "Approvals wait weeks", from: "opinion:o1" },
        { text: "Invoices are typed in by hand.", from: "opinion:o9" },
      ],
    });
    expect(mapProblems(input, analysis, draftOf(made))).toHaveLength(3);
  });

  it("refuses anyone on the staff list by their whole name or a long part of it, but not in the kickoff's own words", () => {
    for (const text of [
      "ingrid jansen spends her mornings on it.",
      "Jansen spends her mornings on it.",
    ]) {
      expect(
        mapProblems(
          input,
          analysis,
          draftOf(slide({ points: [{ text, sources: ["kickoff:goals"] }] }))
        )
      ).toHaveLength(1);
    }
    const quoted = slide({
      quotes: [
        {
          text: "Ingrid Jansen in finance spends her mornings on it",
          from: "kickoff",
        },
      ],
    });
    expect(mapProblems(input, analysis, draftOf(quoted))).toStrictEqual([]);
  });

  it("refuses a short part of a name as written, and leaves ordinary words alone", () => {
    const named = "Every morning Bo spends hers on it.";
    expect(
      mapProblems(
        input,
        analysis,
        draftOf(slide({ points: [{ text: named, sources: ["coverage"] }] }))
      )
    ).toHaveLength(1);
    const plain = "A bonus for the team, and bo in lower case.";
    expect(
      mapProblems(
        input,
        analysis,
        draftOf(slide({ points: [{ text: plain, sources: ["coverage"] }] }))
      )
    ).toStrictEqual([]);
  });

  it("refuses a point resting on nothing, and an opportunity in two themes or in none, without repeating the draft's words", () => {
    const twice: MapAnalysis = {
      ...analysis,
      themes: [
        ...analysis.themes,
        {
          title: "Again",
          claim: "Again.",
          opportunities: ["opportunity:invoices"],
        },
      ],
    };
    const bare = slide({
      points: [{ text: "Ingrid Jansen types all day.", sources: [] }],
    });
    const problems = mapProblems(input, twice, draftOf(bare))
      .map(({ staff }) => staff)
      .join(" ");
    expect(problems).toContain("in 2 themes");
    expect(problems).toContain("rests on nothing");
    expect(problems).not.toContain("Jansen");
    const none = mapProblems(
      input,
      {
        themes: [{ title: "Other", claim: "Other.", opportunities: [] }],
        efforts: [],
      },
      draftOf(slide())
    );
    expect(none.map(({ staff }) => staff).join(" ")).toContain("in no theme");
  });

  it("refuses an id written into the words once, without reading its digits as figures", () => {
    const withId = slide({
      points: [
        {
          text: "Typing invoices (claim:c1, team:3f1d-4cb9-85b5) is slow.",
          sources: ["claim:c1"],
        },
      ],
    });
    const problems = mapProblems(input, analysis, draftOf(withId));
    expect(problems).toHaveLength(1);
    expect(problems[0]?.staff).toContain("writes an id");
    const themed: MapAnalysis = {
      ...analysis,
      themes: [
        {
          title: "Invoices without typing",
          opportunities: ["opportunity:invoices"],
          claim:
            "Finance loses 31 hours a week [opportunity:invoices-9de59002].",
        },
      ],
    };
    expect(themeProblems(input, themed)).toHaveLength(1);
    expect(themeProblems(input, analysis)).toStrictEqual([]);
  });

  it("refuses a team under five by name", () => {
    const problems = mapProblems(
      input,
      analysis,
      draftOf(
        slide({
          points: [
            { text: "Legal waits on approvals.", sources: ["opinion:o1"] },
          ],
        })
      )
    );
    expect(problems).toStrictEqual([
      {
        staff: "slide 1 (summary) names a team with fewer than 5 people.",
        writer:
          'slide 1 (summary) names a team with fewer than 5 people: "Legal".',
      },
    ]);
  });

  it("refuses a figure no input holds, and keeps rounded large figures, the range, how many people it rests on, small counts and years", () => {
    const made = slide({
      points: [
        {
          text: "That is 52 hours a week across teams.",
          sources: ["coverage"],
        },
        { text: "Worth €5 million a year.", sources: ["coverage"] },
        { text: "Some 2,030 hours.", sources: ["coverage"] },
      ],
    });
    expect(mapProblems(input, analysis, draftOf(made))).toHaveLength(3);
    const rounded = slide({
      title: `Finance can win back 31 hours a week, about €${Math.round(eurosPerYear(31) / 1000)}k a year`,
      points: [
        {
          text: "Three themes, ready to start in 2027.",
          sources: ["coverage"],
        },
        {
          text: "Start in the first 30 days with 3 steps.",
          sources: ["coverage"],
        },
        { text: "About 120 invoices a week.", sources: ["kickoff:goals"] },
        {
          text: "People's own counts put it at 17 to 58 hours a week.",
          sources: ["opportunity:invoices"],
        },
        {
          text: "That rests on the counts of 14 people.",
          sources: ["opportunity:invoices"],
        },
      ],
    });
    expect(mapProblems(input, analysis, draftOf(rounded))).toStrictEqual([]);
  });

  it("reads thousands as each of the map's languages writes them, a space among them, without joining two numbers", () => {
    expect({
      en: numbersIn("€57,000 a year"),
      nl: numbersIn("€ 57.000 per jaar"),
      de: numbersIn("57.000 € im Jahr"),
      es: numbersIn("57.000 € al año, o 57 000 €"),
      fr: numbersIn(
        "57\u202F000 € par an, 1\u00A0250\u00A0000 € ou 3 000,5 heures"
      ),
      apart: numbersIn("in 2024 300 people, 12 1234 and 1 23"),
    }).toStrictEqual({
      en: [57_000],
      nl: [57_000],
      de: [57_000],
      es: [57_000, 57_000],
      fr: [57_000, 1_250_000, 3000.5],
      apart: [2024, 300, 12, 1234, 1, 23],
    });
  });

  it("reads a decimal with thousands set apart, as each of the map's languages writes it", () => {
    expect({
      nl: numbersIn("1.234,5 uur"),
      en: numbersIn("1,234.5 hours"),
      de: numbersIn("1.234,56 €"),
      es: numbersIn("1.234.567,8 h"),
      fr: numbersIn("1\u202F234,5 h"),
    }).toStrictEqual({
      nl: [1234.5],
      en: [1234.5],
      de: [1234.56],
      es: [1_234_567.8],
      fr: [1234.5],
    });
  });

  it("reads figures as they are written, with separators, decimals and thousands", () => {
    expect(
      numbersIn(
        "€57,000 and 57.000 and 4,5 and 4.5 and €57k and €1.2 million and 3 Mio, in 5 minutes"
      )
    ).toStrictEqual([
      57_000, 57_000, 4.5, 4.5, 57_000, 1_200_000, 3_000_000, 5,
    ]);
  });
});

describe("whose names the checks catch", () => {
  /** The problems a point saying `text` gives, with `names` on the staff list and `smallTeams` under five. */
  const said = (
    text: string,
    names: readonly string[] = [
      "Jan van Dijk",
      "Peter de Vries",
      "Anne ter Horst",
      "Mark Smit",
    ],
    smallTeams: readonly string[] = ["IT"]
  ) =>
    mapProblems(
      { ...input, names: [...names], smallTeams: [...smallTeams] },
      analysis,
      draftOf(slide({ points: [{ text, sources: ["coverage"] }] }))
    );

  it("leaves Dutch running text, a drawn step's verb at a sentence's start and a word a small team's short name spells alone", () => {
    expect({
      dutch: said(
        "Controleer de factuur van de klant en zet hem ter goedkeuring klaar."
      ),
      verb: privateProblems({ names: ["Mark Smit"], smallTeams: [] }, [
        {
          where: "step 1",
          text: "Mark the invoice as paid. Mark it sent.",
          step: true,
        },
      ]),
      it: said("Send it to the client once it is checked."),
    }).toStrictEqual({ dutch: [], verb: [], it: [] });
  });

  it("catches a first or last name that is also one of the small words names are made with", () => {
    const lines = [
      ["Linh Le", "Ask Le about the file."],
      ["Wei Du", "Du checks the invoices."],
      ["Della Hart", "Della books the trucks."],
      ["Di Rossi", "Di approves the quote."],
      ["Van Nguyen", "Van sends the file."],
      ["Tom Ten", "Ask Ten for the report."],
      ["Ana Da", "Da plans the routes."],
    ] as const;
    expect(
      lines.map(
        ([name, text]) =>
          privateProblems({ names: [name], smallTeams: [] }, [
            { where: "a point", text },
          ]).length
      )
    ).toStrictEqual([1, 1, 1, 1, 1, 1, 1]);
  });

  it("catches a surname with its small words only with the surname's capital", () => {
    expect(
      [
        "La señal de la cruz es antigua.",
        "Het huis van den berg staat leeg.",
        "Vraag het de boer.",
        "Pregunta a De La Cruz.",
        "Bel Van den Berg.",
        "Vraag het de Boer.",
      ].map(
        (text) =>
          privateProblems(
            {
              names: ["María de la Cruz", "Lotte van den Berg", "Piet de Boer"],
              smallTeams: [],
            },
            [{ where: "a point", text }]
          ).length
      )
    ).toStrictEqual([0, 0, 0, 1, 1, 1]);
  });

  it("catches a name whatever its spacing, as the list writes a part and with its capital, an apostrophe either way", () => {
    expect(
      [
        ["jan van dijk", "Ask jan  van dijk."],
        ["jan van dijk", "Ask jan\u00A0van\ndijk."],
        [" Jan  van   Dijk ", "Ask Jan van Dijk."],
        ["jan de vries", "Vries asked."],
        ["KEES VAN DAMME", "Ask Damme."],
        ["Liam O'Brien", "Ask O’Brien."],
        ["Liam O’Brien", "Ask O'Brien."],
      ].map(
        ([name = "", text = ""]) =>
          privateProblems({ names: [name], smallTeams: [] }, [
            { where: "a point", text },
          ]).length
      )
    ).toStrictEqual([1, 1, 1, 1, 1, 1, 1]);
  });

  it("catches a part in capitals as written and with a capital after a hyphen or apostrophe, a short one only as written", () => {
    expect(
      [
        ["MARIE-CLAIRE DUBOIS", "Ask Marie-Claire."],
        ["anne-marie smit", "Ask Anne-Marie."],
        ["SEAN O'BRIEN", "Ask O'Brien."],
        ["PIET DE BOER", "Ask Boer."],
        ["PIET DE BOER", "A boer asked."],
        ["IT Smith", "Ask it."],
        ["IT Smith", "Ask It."],
      ].map(
        ([name = "", text = ""]) =>
          privateProblems({ names: [name], smallTeams: [] }, [
            { where: "a point", text },
          ]).length
      )
    ).toStrictEqual([1, 1, 1, 1, 0, 0, 0]);
  });

  it("reads an unseen character between words as a space and inside a word as nothing, and never misses a name it found", () => {
    expect(
      [
        ["Jan van Dijk", "Ask Jan\u200Bvan\u200BDijk."],
        ["Jan van Dijk", "Ask Jan\u2060van Dijk."],
        ["Jan van Dijk", "Ask Jan\uFEFFvan Dijk."],
        ["Jan van Dijk", "Ask Di\u00ADjk."],
        ["Jan van Dijk", "Ask Dij\u200Ck."],
        ["Sofie van den Broeck", "Ask \u017Fofie van den broeck."],
      ].map(
        ([name = "", text = ""]) =>
          privateProblems({ names: [name], smallTeams: [] }, [
            { where: "a point", text },
          ]).length
      )
    ).toStrictEqual([1, 1, 1, 1, 1, 1]);
  });

  it("tells whose name a word is by the case each name's mark asks for: a step's verb stays a verb", () => {
    const roster = { names: ["Don Smith", "Alice DON"], smallTeams: [] };
    expect(
      [
        { where: "step 1", text: "Don the protective gloves.", step: true },
        { where: "a point", text: "Alice DON checks it." },
        { where: "a point", text: "DON checks it." },
      ].map((line) => privateProblems(roster, [line]).length)
    ).toStrictEqual([0, 1, 1]);
  });

  it("makes its patterns once for a check, however many lines it reads", () => {
    const lines = Array.from({ length: 60 }, (_, line) => ({
      where: `line ${line}`,
      text: `Line ${line}: the team checks the invoices.`,
    }));
    const roster = {
      names: ["Jan van Dijk", "Anne ter Horst", "Bo Li"],
      smallTeams: ["IT", "Legal"],
    };
    expect({
      one: compilations(() => privateProblems(roster, lines.slice(0, 1))),
      many: compilations(() => privateProblems(roster, lines)),
    }).toStrictEqual({ one: 3, many: 3 });
  });

  it("catches a one-word name only as the list writes it", () => {
    expect(
      ["We will ask bo later.", "Will asks Bo later."].map(
        (text) =>
          privateProblems({ names: ["Bo", "Will"], smallTeams: [] }, [
            { where: "a point", text },
          ]).length
      )
    ).toStrictEqual([0, 2]);
  });

  it("leaves a sentence opening with a word a name writes with a capital, and still catches the rest of that name", () => {
    const names = [
      "Sofie Van den Broeck",
      "Pieter De Smet",
      "Klaus Von der Heide",
    ];
    expect({
      van: said("Van maandag tot vrijdag komt de post binnen.", names),
      de: said("De planner kijkt elke ochtend.", names),
      von: said("Von Montag bis Freitag kommt die Post.", names),
      surname: said("Every morning Smet checks the invoices.", names).length,
      whole: said("sofie van den broeck checks every invoice.", names).length,
    }).toStrictEqual({ van: [], de: [], von: [], surname: 1, whole: 1 });
  });

  it("still catches a whole name any way of case, a surname alone, a first name mid-sentence and a small team by name", () => {
    expect({
      whole: said("jan van dijk checks every invoice.").length,
      surname: said("Smit checks every invoice.").length,
      firstName: said("Every morning Jan checks the invoices.").length,
      // Outside a drawn step, a first name opening a sentence is a name.
      leads: said("Mark leads the review.").length,
      stepLater: privateProblems({ names: ["Mark Smit"], smallTeams: [] }, [
        { where: "step 1", text: "Send it to Mark for review.", step: true },
      ]).length,
      team: said("The IT team checks every invoice.").length,
    }).toStrictEqual({
      whole: 1,
      surname: 1,
      firstName: 1,
      leads: 1,
      stepLater: 1,
      team: 1,
    });
  });
});

describe("what the checks say of a draft held back", () => {
  it("says where and what kind of problem, never the words it holds back: no small team's name, no id or source the model made up", () => {
    const problems = mapProblems(
      input,
      {
        ...analysis,
        themes: [
          ...analysis.themes,
          {
            title: "Payroll",
            claim: "Payroll.",
            opportunities: ["opportunity:made-up-payroll"],
          },
        ],
      },
      draftOf(
        slide({
          points: [
            { text: "Legal waits on approvals.", sources: ["opinion:o1"] },
            { text: "Typing hurts.", sources: ["claim:made-up-c9"] },
          ],
          quotes: [{ text: "Approvals wait days", from: "opinion:made-up-o9" }],
        })
      )
    );
    const forStaff = problems.map(({ staff }) => staff).join(" ");
    const forWriter = problems.map(({ writer }) => writer).join(" ");
    expect({
      found: problems.length,
      withheld: ["Legal", "made-up"].filter((words) =>
        forStaff.includes(words)
      ),
      // The model that wrote them is told what it wrote, to put it right.
      told: ["Legal", "made-up-payroll", "made-up-c9", "made-up-o9"].filter(
        (words) => forWriter.includes(words)
      ),
    }).toStrictEqual({
      found: 4,
      withheld: [],
      told: ["Legal", "made-up-payroll", "made-up-c9", "made-up-o9"],
    });
  });
});

describe("which teams the map may name", () => {
  it("names a team of five or more, counts smaller ones together from five, and in the totals alone below", () => {
    const together = foldTeams(
      [
        { id: "a", name: "Finance", people: 8 },
        { id: "b", name: "Legal", people: 3 },
        { id: "c", name: "Tax", people: 2 },
      ],
      "nl"
    );
    expect([...together]).toStrictEqual([
      ["a", "Finance"],
      ["b", "Overige teams"],
      ["c", "Overige teams"],
    ]);
    const alone = foldTeams(
      [
        { id: "a", name: "Finance", people: 8 },
        { id: "b", name: "Legal", people: 3 },
      ],
      "en"
    );
    expect(alone.get("b")).toBeNull();
  });
});
