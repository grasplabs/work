import type { InterviewFact } from "@grasp-os/shared/interview-links";
import { CLOSING_LINES } from "@grasp-os/shared/interviewers/stephen";
import { describe, expect, it } from "vite-plus/test";

import { freshProgress, withPointChange } from "./progress.ts";
import { summaryArt } from "./summary-art.ts";
import { nextChoice } from "./summary-picks.ts";
import {
  isSensiblePoint,
  pointsAfterNote,
  pointsOf,
  pointChange,
  summaryIn,
  summaryPoints,
} from "./summary-points.ts";

describe(summaryIn, () => {
  it("leaves out the short lead-in and the question he ends on", () => {
    const line =
      "Okay, let me gather my notes. So in your week you mostly plan the routes for the drivers, check the orders that come in overnight, and call customers when a delivery slips. Does that sound like a good summary, or do you have anything to add?";
    const { from, to } = summaryIn(line);
    expect(line.slice(from, to).trim()).toBe(
      "So in your week you mostly plan the routes for the drivers, check the orders that come in overnight, and call customers when a delivery slips."
    );
  });

  it("keeps a line that is the summary alone whole", () => {
    const line =
      "You plan the routes for the drivers and check the orders that come in overnight.";
    expect(summaryIn(line)).toStrictEqual({ from: 0, to: line.length });
  });
});

describe(summaryPoints, () => {
  const text =
    "Op basis van ons gesprek heb ik een samenvatting voor je gemaakt. Je doet de crediteurenadministratie. Ze komen als pdf binnen. Eén op de tien klopt niet.";
  const shown = (from: { start: number; end: number }) =>
    text.slice(from.start, from.end).trim();

  it("stands a lead-in apart, and makes a point of each sentence after it", () => {
    const { lead, points } = summaryPoints(text);
    expect(lead === null ? null : shown(lead)).toBe(
      "Op basis van ons gesprek heb ik een samenvatting voor je gemaakt."
    );
    expect(points.map(shown)).toStrictEqual([
      "Je doet de crediteurenadministratie.",
      "Ze komen als pdf binnen.",
      "Eén op de tien klopt niet.",
    ]);
  });

  it("keeps a thanks before the lead-in out of the points", () => {
    const thanked =
      "Thanks Sam, that was a really clear picture of your week. Here's your summary. You plan the routes. You check the orders.";
    const { lead, points } = summaryPoints(thanked);
    const said = (from: { start: number; end: number }) =>
      thanked.slice(from.start, from.end).trim();
    expect(lead === null ? null : said(lead)).toBe(
      "Thanks Sam, that was a really clear picture of your week. Here's your summary."
    );
    expect(points.map(said)).toStrictEqual([
      "You plan the routes.",
      "You check the orders.",
    ]);
  });

  it("takes a point that says what someone does together with someone for no lead-in", () => {
    const { lead, points } = summaryPoints(
      "Du planst die Touren zusammen mit Sam. Du prüfst die Aufträge."
    );
    expect(lead).toBeNull();
    expect(points).toHaveLength(2);
  });

  it("makes every sentence a point when none only leads in", () => {
    const work = [
      "You check customer orders and send them to the warehouse every morning.",
      "You prepare a weekly summary for the team.",
      "You answer supplier questions.",
    ];
    const line = work.join(" ");
    const { lead, points } = summaryPoints(line);
    expect(lead).toBeNull();
    expect(
      points.map(({ start, end }) => line.slice(start, end).trim())
    ).toStrictEqual(work);
    expect(summaryPoints(work.slice(1).join(" ")).lead).toBeNull();
    expect(
      summaryPoints(
        "You plan the routes. Here's your summary. You check the orders."
      ).lead
    ).toBeNull();
  });

  it("stands the opening sentence core gives him apart in every language, and leaves out his question", () => {
    const read = Object.entries(CLOSING_LINES).map(
      ([locale, { opens, asks }]) => {
        const line = `${opens} Sam plans the routes for the drivers every day. ${asks}`;
        const { from, to } = summaryIn(line);
        const { lead, points } = summaryPoints(line.slice(0, to));
        return {
          locale,
          lead: lead === null ? null : line.slice(lead.start, lead.end).trim(),
          points: points.map(({ start, end }) => line.slice(start, end).trim()),
          summary: line.slice(from, to).trim(),
        };
      }
    );
    expect(read).toStrictEqual(
      Object.entries(CLOSING_LINES).map(([locale, { opens }]) => ({
        locale,
        lead: opens,
        points: ["Sam plans the routes for the drivers every day."],
        summary: "Sam plans the routes for the drivers every day.",
      }))
    );
  });
});

const fact = (id: string, text: string): InterviewFact => ({
  id,
  tag: "step",
  text,
  record: text,
  share: "team",
});
const point = (text: string, at: number) => ({ id: `1-${at}`, text });

/** The facts still in once the point `at` says `text`, or is out. */
const after = (
  points: string[],
  facts: InterviewFact[],
  at: number,
  text: string | null
): string[] =>
  withPointChange(
    { ...freshProgress, facts },
    pointChange(points.map(point), at, text, facts),
    "own"
  )
    .facts.filter(({ out }) => out !== true)
    .map(({ id, text: now, share }) => `${id} ${now} ${share ?? "counted"}`);

describe(pointChange, () => {
  const exact = fact("f1", "You check the invoice in Exact.");
  const sam = fact("f2", "You send it to Sam.");
  const month = fact("f3", "About 400 a month.");

  it("changes only the fact that no longer holds when one sentence says several", () => {
    const points = [
      "You check the invoice in Exact, then you send it to Sam.",
      "There are about 400 in a month.",
    ];
    const kim = "You check the invoice in Exact, then you send it to Kim.";
    expect(after(points, [exact, sam, month], 0, kim)).toStrictEqual([
      "f1 You check the invoice in Exact. team",
      `f2 ${kim} team`,
      "f3 About 400 a month. team",
    ]);
    expect(
      after(points, [exact, sam, month], 0, "You do neither.")
    ).toStrictEqual(["f1 You do neither. team", "f3 About 400 a month. team"]);
    expect(after(points, [exact, sam, month], 0, null)).toStrictEqual([
      "f3 About 400 a month. team",
    ]);
  });

  it("writes their words down as a fact of their own, shared with nobody, when it stood for none, and touches no other", () => {
    const points = ["Your mornings are the busiest.", "You send it to Sam."];
    const facts = [exact, sam, month];
    expect(after(points, facts, 0, "Your evenings are.")).toStrictEqual([
      "f1 You check the invoice in Exact. team",
      "f2 You send it to Sam. team",
      "f3 About 400 a month. team",
      "f4 Your evenings are. counted",
    ]);
    expect(after(points, facts, 0, null)).toHaveLength(3);
  });

  it("takes what no words tell apart in order when there are as many points as facts", () => {
    const points = ["Invoices pass your desk first.", "You send it to Sam."];
    expect(after(points, [exact, sam], 0, "None do.")).toStrictEqual([
      "f1 None do. team",
      "f2 You send it to Sam. team",
    ]);
  });
});

describe(isSensiblePoint, () => {
  it.each([
    "",
    "   ",
    ".",
    "...",
    "???",
    "— !",
    "123",
    "12.500",
    "a",
    "ok",
    "xx",
    "aaaaa",
    "aaaa bbbb",
    "a b c d e",
    "asdf",
    "asdfghjkl",
    "qwerty",
    "dfgerfgaesfasedfes",
    "sdfsdf sdfsdf",
    "aslkdjfalskdjf",
    "kjhgkjhg",
    "ok dfgerfgaesfasedfes",
  ])("turns away %j", (text) => {
    expect(isSensiblePoint(text)).toBeFalsy();
  });

  it.each([
    "No CRM",
    "No crm",
    "We use SAP.",
    "Chasing PO approvals",
    "HR, CRM, BTW",
    "3 uur",
    "5 min",
    "€400 per month",
    "Property expertise",
    "Strengths",
    "Elke vrijdag doe ik de btw-aangifte.",
    "Geen zzp'ers",
    "Hoofdstuk schrijven",
    "Angstschreeuw",
    "Bedrijfsdoelen",
    "Je belt de klant.",
    "Geschichtsschreibung",
    "Geschäftspflichten",
    "Durchschnittspreis prüfen",
    "Wertvolle Konzerttickets",
    "Du prüfst die Rechnungen.",
    "Uso SAP",
    "Envías la nómina a RR. HH.",
    "Añadir años",
    "Vous relancez les fournisseurs.",
    "Où ça ?",
    "Œuvres à vérifier",
    "Проверка счетов",
  ])("takes %j", (text) => {
    expect(isSensiblePoint(text)).toBeTruthy();
  });
});

describe(pointsAfterNote, () => {
  const exact = fact("f1", "You check the invoice in Exact.");
  const sam = fact("f2", "You send it to Sam.");
  const month = fact("f3", "About 400 a month.");
  const facts = [exact, sam, month];
  const points = summaryArt([
    {
      id: "1-0",
      text: "You check the invoice in Exact first, then you send it to Sam, who approves it.",
    },
    { id: "1-80", text: "You handle about 400 in a month." },
  ]);
  const texts = (now: InterviewFact[], adding = true) =>
    pointsAfterNote(points, facts, now, adding).map(({ text }) => text);

  it("changes in his sentence what changed, and leaves the rest of it and every other point", () => {
    expect(
      texts([exact, fact("f2", "You send it to Kim in finance."), month])
    ).toStrictEqual([
      "You check the invoice in Exact first, then you send it to Kim in finance, who approves it.",
      points[1]?.text,
    ]);
    expect(texts([exact, sam, fact("f3", "About 900 a month.")])).toStrictEqual(
      [points[0]?.text, "You handle about 900 in a month."]
    );
  });

  it("says what he wrote down instead where his sentence hasn't the words that changed", () => {
    expect(
      texts([exact, fact("f2", "Kim approves everything."), month])
    ).toStrictEqual([
      "You check the invoice in Exact. Kim approves everything.",
      points[1]?.text,
    ]);
  });

  it("never takes part of a word for what changed", () => {
    const all = fact("f9", "You call all suppliers.");
    const said = summaryArt([{ id: "1-0", text: "You call the suppliers." }]);
    expect(
      pointsAfterNote(
        said,
        [all],
        [fact("f9", "You call big suppliers.")],
        true
      ).map(({ text }) => text)
    ).toStrictEqual(["You call big suppliers."]);
  });

  it("takes a point out with the last fact under it, never the last point, and adds one for what is new when asked", () => {
    expect(texts([exact, sam])).toStrictEqual([points[0]?.text]);
    expect(texts([])).toStrictEqual([points[0]?.text]);
    const more = [...facts, fact("f4", "You call the bank on Fridays.")];
    expect(texts(more)).toStrictEqual([
      ...points.map(({ text }) => text),
      "You call the bank on Fridays.",
    ]);
    expect(texts(more, false)).toHaveLength(2);
  });

  it.each([true, false])(
    "keeps no point of before once others take the place of them all (adding: %s)",
    (adding) => {
      expect(
        pointsAfterNote(
          points,
          facts,
          [
            fact("f4", "You call the bank on Fridays."),
            fact("f5", "You plan the week on Mondays."),
          ],
          adding
        ).map(({ id, text }) => `${id} ${text}`)
      ).toStrictEqual([
        "f4 You call the bank on Fridays.",
        "f5 You plan the week on Mondays.",
      ]);
    }
  );

  it.each([true, false])(
    "keeps the first point only until the next note when all of it is out (adding: %s)",
    (adding) => {
      const left = pointsAfterNote(points, facts, [], adding);
      expect(left.map(({ id }) => id)).toStrictEqual(["1-0"]);
      const bank = fact("f4", "You call the bank on Fridays.");
      expect(
        pointsAfterNote(left, [], [bank], adding).map(({ id }) => id)
      ).toStrictEqual(["f4"]);
    }
  );

  it("puts a fact no point stood for in the place of points whose facts are all out", () => {
    const bank = fact("f4", "You call the bank on Fridays.");
    expect(
      pointsAfterNote(points, [...facts, bank], [bank], false).map(
        ({ id }) => id
      )
    ).toStrictEqual(["f4"]);
  });
});

describe(summaryArt, () => {
  it("gives each topic its emblem, varying the art for consecutive unknown tasks", () => {
    const icons = summaryArt(
      [
        "Postvak in",
        "Two hours",
        "Purchase order",
        "Freitag",
        "Teams",
        "Automatisation",
        "Call a client",
        "Un lien",
        "Unclear",
        "Other",
      ].map(point)
    );
    expect(icons.slice(0, 8).map(({ art }) => art.icon)).toStrictEqual([
      "envelope",
      "clock",
      "receipt",
      "calendar",
      "badge",
      "workflow",
      "phone",
      "link",
    ]);
    expect(icons[8]?.art.icon).not.toBe(icons[9]?.art.icon);
  });
});

describe(nextChoice, () => {
  it("checks capacity for the other card and asks again for a cleared first choice", () => {
    const points = pointsOf(
      "Every morning you review every new invoice against its order in Exact. You send it to Sam for approval. Is that correct?",
      1
    );
    const [first, second] = points;
    if (!first || !second) {
      throw new Error("Missing points");
    }
    expect(
      nextChoice(
        points,
        [{ id: first.id, choice: "drop" }],
        (id) => id === first.id
      )
    ).toBeNull();
    expect(
      nextChoice(
        points,
        [{ id: second.id, choice: "keep" }],
        (id, choice) => id === first.id && choice === "drop"
      )
    ).toBe("drop");
  });
});
