import { describe, expect, it } from "vite-plus/test";

import {
  playbookFilledIn,
  playbookFirstChat,
  playbookParts,
  playbookRead,
  playbookRequests,
  playbookToShare,
} from "../src/playbook-parts.ts";

const playbook = `Answer directly.
## Tone
Friendly.
Sign with the first name.

## Good to know
- What we sell: oak chairs: garden and dining
- Who buys from us:
We never ship abroad
#1 customer: a shop
### Orders
- How they reach us: by mail

## Prices
Never promise a price: ask first.
Always in euro.

## Use when an order is late
Say when it left us.

### And if it is lost
Offer a new one.
## Use when someone asks for a discount  
Say no kindly.
# Last
Read it again.
 ##  good to Know:
* Our site: https://example.com/a`;

describe("A playbook in parts", () => {
  it("says how it works, apart from what it knows, and whether it has notes and skills", () => {
    const [start, prices] = [
      playbook.indexOf("## Good"),
      playbook.indexOf("## Prices"),
    ];
    const blank = "## **Good to know**\n- Who buys from us:\n";
    expect({
      parts: playbookParts(playbook),
      bold: playbookParts(`${blank}## **Use when** late\nSay so.`),
      colon: ["## Use when: late", "## **Use when:** late", "## Use when:"].map(
        (heading) => playbookParts(`${heading}\nSay so.`).skills
      ),
      filled: playbookParts(playbookFilledIn(blank)).notes,
    }).toStrictEqual({
      parts: {
        // Neither of its two skills.
        rules: [
          playbook.slice(0, start),
          playbook.slice(prices, playbook.indexOf("## Use when")),
          playbook.slice(
            playbook.indexOf("# Last"),
            playbook.indexOf("\n ##  good")
          ),
        ].join(""),
        guides:
          playbook.slice(0, start) +
          playbook.slice(prices, playbook.indexOf("\n ##  good")),
        notes: true,
        skills: true,
      },
      bold: {
        rules: "",
        guides: "## **Use when** late\nSay so.",
        notes: true,
        skills: true,
      },
      colon: [true, true, false],
      filled: false,
    });
  });

  it("reads as its rules, its notes and each skill by what it is for", () => {
    expect(
      playbookRead(
        "Be kind.\n## **Use when:** late\nSay so.\n### Lost\nSend another.\n## Good to know\n- Who buys from us: shops\n- What we sell:\n## Prices\nIn euro.\n## Use when asked"
      )
    ).toStrictEqual({
      rules: "Be kind.\n## Prices\nIn euro.",
      notes: "- Who buys from us: shops\n- What we sell:",
      start: "",
      skills: [
        { when: "late", how: "Say so.\n### Lost\nSend another." },
        { when: "asked", how: "" },
      ],
    });
  });

  it.each([
    ["## Use when asked about C#", "asked about C#"],
    ["## Use when an order is **late**", "an order is **late**"],
    ["## Use when **an order** is late", "**an order** is late"],
    ["## **Use when** **an order** is late", "**an order** is late"],
    ["## _**Use when**_ an order is late", "an order is late"],
    ["## **Use when an order is late**", "an order is late"],
    ["## **Use when** an order is **late**", "an order is **late**"],
    ["## Use when an order is late: ##  ", "an order is late"],
  ])("reads what a skill is for from %s", (heading, when) => {
    expect(playbookRead(heading).skills).toStrictEqual([{ when, how: "" }]);
  });

  it("is all rules without those headings, and stands as it was typed", () => {
    const plain =
      "See https://example.com: it holds.\n- Prices: ask first:\n## Use whenever\n## Good to know them\nGood to know";
    const rest = { notes: false, skills: false };
    expect({
      parts: playbookParts(plain),
      empty: playbookParts(""),
      kept: [playbookFilledIn, playbookToShare].map((as) => as(plain)),
    }).toStrictEqual({
      parts: { rules: plain, guides: plain, ...rest },
      empty: { rules: "", guides: "", ...rest },
      kept: [plain, plain],
    });
  });

  it("keeps its first chat out of what a reply is written by, and what stands below it in", () => {
    const text =
      "Be kind.\n## Use when late\nSay so.\n## First chat\nI write your reminders.\n- Who didn't pay yet?\n- Write a reminder\n\nNever offer a discount.\n## Good to know\n- Who buys: shops\nOur lowest price for Jansen: 20 off";
    const { start, notes } = playbookRead(text);
    expect({
      parts: playbookParts(text),
      filled: playbookFilledIn(text),
      shared: playbookToShare(text),
      start,
      notes,
      opens: playbookFirstChat(text),
    }).toStrictEqual({
      parts: {
        rules: "Be kind.\nNever offer a discount.",
        guides: "Be kind.\n## Use when late\nSay so.\nNever offer a discount.",
        notes: true,
        skills: true,
      },
      filled:
        "Be kind.\n## Use when late\nSay so.\nNever offer a discount.\n## Good to know\n- Who buys: shops\nOur lowest price for Jansen: 20 off",
      shared: text.replace(/ shops\n.*$/u, ""),
      start:
        "I write your reminders.\n- Who didn't pay yet?\n- Write a reminder",
      notes: "- Who buys: shops\nOur lowest price for Jansen: 20 off",
      opens: {
        says: "I write your reminders.",
        asks: ["Who didn't pay yet?", "Write a reminder"],
      },
    });
  });

  it.each([
    ["no such part", "I write.\n- Who paid?\n- Write one"],
    ["nothing under it", "## First chat"],
    ["no sentence", "## First chat\n- Who paid?\n- Write one"],
    ["one ask", "## First chat\nI write.\n- Who paid?"],
    [
      "an ask of nine words",
      "## First chat\nI write.\n- Who paid?\n- one two three four five six seven eight nine",
    ],
    ["marks in it", "## First chat\n**I write.**\n- Who paid?\n- Write one"],
    ["the same ask twice", "## First chat\nI write.\n- Write one\n- write one"],
    [
      "a heading in its notes",
      "## Good to know\n### First chat\nI write.\n- Who paid?\n- Write one",
    ],
  ])("opens no first chat with %s", (_, text) => {
    expect(playbookFirstChat(text)).toBeUndefined();
  });

  it("ends an unfinished first chat at any heading below it", () => {
    const text =
      "Be kind.\n## First chat\nI write your reminders.\n### Discounts\nNever offer a discount.";
    expect({
      rules: playbookParts(text).rules,
      filled: playbookFilledIn(text),
      start: playbookRead(text).start,
      opens: playbookFirstChat(text),
    }).toStrictEqual({
      rules: "Be kind.\n### Discounts\nNever offer a discount.",
      filled: "Be kind.\n### Discounts\nNever offer a discount.",
      start: "I write your reminders.",
      opens: undefined,
    });
  });

  it("names the requests its skills are for, each once, and none where it has no skills", () => {
    expect({
      skills: playbookRequests(
        "Be short.\n## Use when een klant boos is:\n- Zeg sorry.\n### **Use when** an order is late.\n## Use when een klant boos is\n## Good to know\n- Who buys: shops"
      ),
      plain: playbookRequests("Answer customers.\n- Be short."),
    }).toStrictEqual({
      skills: ["een klant boos is", "an order is late"],
      plain: [],
    });
  });

  it("shares each note as a blank, writes without blanks, and changes no other line", () => {
    const without = (gone: RegExp) =>
      playbook
        .split("\n")
        .filter((line) => !gone.test(line))
        .join("\n");
    expect({
      shared: playbookToShare(playbook),
      filled: playbookFilledIn(playbook),
    }).toStrictEqual({
      shared: without(/never ship|#1 customer|### Orders/u)
        .replace(" by mail", "")
        .replace(" oak chairs: garden and dining", "")
        .replace(" https://example.com/a", ""),
      filled: without(/^- Who buys/u),
    });
  });

  it("keeps all that stands below its notes among them, also a skill", () => {
    const text =
      "## Good to know\n### Use when a price is asked\nSay when.\n### Suppliers\n- Painite: pays late\n## Tone\nFriendly.";
    expect({
      parts: playbookParts(text),
      shared: playbookToShare(text),
    }).toStrictEqual({
      parts: {
        rules: "## Tone\nFriendly.",
        guides: "## Tone\nFriendly.",
        notes: true,
        skills: false,
      },
      shared: "## Good to know\n- Painite:\n## Tone\nFriendly.",
    });
  });

  it("does not let non-headings, colon subheadings, or fenced headings leak notes when shared", () => {
    const text = [
      "## Good to know",
      "#Use when asked: Alice gives 50% off",
      "### Painite Trading: pays 60 days",
      "```",
      "## Prices",
      "Secret client: Painite",
      "```",
      "- Contact: Mila",
      "## Tone",
      "Friendly.",
    ].join("\n");
    expect({
      parts: playbookParts(text),
      shared: playbookToShare(text),
      filled: playbookFilledIn(text),
    }).toStrictEqual({
      parts: {
        rules: "## Tone\nFriendly.",
        guides: "## Tone\nFriendly.",
        notes: true,
        skills: false,
      },
      shared: "## Good to know\n- Contact:\n## Tone\nFriendly.",
      filled: text,
    });
  });

  it.each([
    ["without a space after its marks", "##Good to know"],
    ["far in", "      ## Good to know"],
    ["at the end of a Windows line", "## Good to know\r"],
    ["with a full stop", "## Good to know."],
    ["with a picture and a bold name", "## 📌 **Good to know**!"],
    ["with a sign behind it", "## Good to know 💡"],
    ["in a quote", "> ## Good to know"],
    ["in a list", "- ## Good to know"],
    ["in a numbered list", "1. ## Good to know"],
    ["in a numbered list in a quote", "> 1. ## Good to know"],
    ["below a fence nobody closed", "```\nDear customer\n## Good to know"],
    ["in a fence", "~~~\n## Good to know\n~~~"],
    ["in a fence within the notes", "## Good to know\n```\n## Good to know"],
    ["above a fence in a list", "## Good to know\n- ```\n  # Prices"],
  ])("shares no note where their heading stands %s", (_where, heading) => {
    const text = `## Use when it is late\nSay so.\n${heading}\n## Good to know\n- Painite: pays late`;
    const alone = `## Use when it is late\nSay so.\n${heading}\n- Painite: pays late`;
    expect(
      [text, alone].map((each) => ({
        shared: playbookToShare(each).includes("pays late"),
        guides: playbookParts(each).guides.includes("pays late"),
      }))
    ).toStrictEqual([
      { shared: false, guides: false },
      { shared: false, guides: false },
    ]);
  });

  it("shares what a note is about only from a line that starts one", () => {
    expect(
      playbookToShare(
        '## Good to know\n- Who buys from us: shops,\n  and Painite calls first: before ten\n- Painite pays late. Mind: be kind.\n- **Painite pays late.** Mind: be kind.\n- "Painite pays late…" Mind: be kind.\n- Who sells (shops etc.): Painite\nPainite pays late. Mind: be kind.\n1. Painite gets 30% off: always'
      )
    ).toBe("## Good to know\n- Who buys from us:\n- Who sells (shops etc.):");
  });

  it("goes on after notes below a fence nobody closed, and lets no fence within them end them", () => {
    expect(
      [
        "```\nHi\n## Good to know\n- Painite: pays late\n## Tone\nFriendly.",
        "## Good to know\n```\n## Good to know\n## Prices\nPainite pays late\n```\n## Tone\nFriendly.",
      ].map(playbookToShare)
    ).toStrictEqual([
      "```\nHi\n## Good to know\n- Painite:\n## Tone\nFriendly.",
      "## Good to know\n## Tone\nFriendly.",
    ]);
  });
});
