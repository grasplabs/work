import { CLOSING_LINES } from "@grasp-os/shared/interviewers/stephen";
import { describe, expect, it } from "vite-plus/test";

import { summaryIn, summaryPoints } from "./summary.tsx";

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
