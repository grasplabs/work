import { describe, expect, it } from "vite-plus/test";

import { splitCardText } from "./card-text.ts";

describe(splitCardText, () => {
  it.each([
    [
      "en",
      "Chasing missing supplier invoices takes about two hours every week, most of it around month-end close.",
      "Chasing missing supplier invoices",
      "Takes about two hours every week, most of it around month-end close.",
    ],
    [
      "en",
      "Late invoices wait in a shared mailbox until someone works out who should approve them.",
      "Late invoices wait in a shared mailbox",
      "Until someone works out who should approve them.",
    ],
    [
      "en",
      "You check the amounts line by line against the purchase order, because the two systems don’t talk to each other.",
      "You check the amounts line by line",
      "Against the purchase order, because the two systems don’t talk to each other.",
    ],
    [
      "en",
      "The one thing you would hand over tomorrow is following up on approvals.",
      "The one thing you would hand over tomorrow",
      "Following up on approvals.",
    ],
    [
      "nl",
      "Late facturen blijven in een gedeelde mailbox staan totdat iemand uitzoekt wie ze moet goedkeuren.",
      "Late facturen blijven in een gedeelde mailbox staan",
      "Totdat iemand uitzoekt wie ze moet goedkeuren.",
    ],
    [
      "nl",
      "Je controleert de bedragen regel voor regel tegen de inkooporder, omdat de twee systemen niet met elkaar praten.",
      "Je controleert de bedragen regel voor regel",
      "Tegen de inkooporder, omdat de twee systemen niet met elkaar praten.",
    ],
    [
      "de",
      "Das Nachfassen fehlender Lieferantenrechnungen dauert etwa zwei Stunden pro Woche.",
      "Das Nachfassen fehlender Lieferantenrechnungen",
      "Dauert etwa zwei Stunden pro Woche.",
    ],
    [
      "de",
      "Das Erste, was du morgen abgeben würdest, ist das Nachfassen bei Freigaben.",
      "Das Erste, was du morgen abgeben würdest",
      "Das Nachfassen bei Freigaben.",
    ],
    [
      "fr",
      "Tu vérifies les montants ligne par ligne avec le bon de commande, parce que les systèmes ne communiquent pas.",
      "Tu vérifies les montants ligne par ligne",
      "Avec le bon de commande, parce que les systèmes ne communiquent pas.",
    ],
    [
      "es",
      "Las facturas atrasadas esperan en un buzón compartido hasta que alguien averigua quién debe aprobarlas.",
      "Las facturas atrasadas esperan en un buzón compartido",
      "Hasta que alguien averigua quién debe aprobarlas.",
    ],
  ])("heads a sentence with its first part (%s: %s)", (_, said, ...parts) => {
    const { title, detail } = splitCardText(said);
    expect([title, detail]).toStrictEqual(parts);
  });

  it("cuts at a colon or a dash, also in a short sentence, and never inside a word, a time or a range", () => {
    expect(splitCardText("Approvals: two days, every time.")).toStrictEqual({
      title: "Approvals",
      detail: "Two days, every time.",
    });
    expect(
      splitCardText("You chase approvals — iDEAL refunds above all.")
    ).toStrictEqual({
      title: "You chase approvals",
      detail: "iDEAL refunds above all.",
    });
    expect(splitCardText("Month-end runs 9:30–18:00 for you.")).toStrictEqual({
      title: "Month-end runs 9:30–18:00 for you",
      detail: null,
    });
  });

  it("keeps a sentence whole when it is short, leaves a word or two over, or has no place to cut", () => {
    for (const said of [
      "You send it to Sam for approval",
      "Once a week the team reviews disputes with suppliers",
      "Before lunch you review the list of outstanding expenses",
      "You spend most Mondays, Tuesdays and Wednesdays on reconciling accounts",
      "approvals.dfgerfgaesfasedfeswfawefawefwefawefawdwaeawefawewefwfaewrfawfawef",
    ]) {
      expect(splitCardText(`${said}.`)).toStrictEqual({
        title: said,
        detail: null,
      });
    }
  });

  it("keeps every word, with its accents and the rest of its signs", () => {
    const said =
      "You check each invoice in Exact first, and when it is checked you send it to Sam, who takes it from there.";
    const { title, detail } = splitCardText(said);
    expect(title).toBe("You check each invoice in Exact first");
    expect(`${title}, ${detail}`.toLowerCase()).toBe(said.toLowerCase());
  });
});
