import { describe, expect, it } from "vite-plus/test";

import {
  playbookFilledIn,
  playbookParts,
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
      shared: without(/never ship|### Orders/u)
        .replace(" a shop", "")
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
      shared:
        "## Good to know\n#Use when asked:\n- Contact:\n## Tone\nFriendly.",
      filled: text,
    });
  });

  it.each([
    ["without a space after its marks", "##Good to know"],
    ["far in", "      ## Good to know"],
    ["at the end of a Windows line", "## Good to know\r"],
    ["below a fence nobody closed", "```\nDear customer\n## Good to know"],
    ["in a fence", "~~~\n## Good to know\n~~~"],
    ["in a fence within the notes", "## Good to know\n```\n## Good to know"],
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
