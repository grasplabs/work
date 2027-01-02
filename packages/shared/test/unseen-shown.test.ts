import { describe, expect, it } from "vite-plus/test";

import { hasUnseen, unseenShown, unseenShownIn } from "../src/unseen-shown.ts";
import { tagged } from "./tagged-text.ts";

// Text a run hands the model, as the model reads it and its person is
// shown it (unseen-shown.ts). The ways it can fail: a character nobody
// sees reaches the model as itself, so text from outside carries what the
// person can't review (an instruction in tag characters, bytes in a run
// of variation selectors, a bidi override drawing an address backwards);
// a written escape looks like a hidden character; or text people read,
// in any language or an emoji, comes out changed.

/** The flag of Scotland: a standard emoji of a flag and its tags. */
const scotland = `🏴${tagged("gbsct")}\u{E007F}`;

describe("text a run hands the model", () => {
  it("keeps what text people read needs, in any language, and every standard emoji whole", () => {
    const read = {
      persian: "می\u200Cخواهم",
      hindi: "क्\u200Dष",
      hebrew: "שלום\u200F!",
      arabic: "\u061C١٢٣",
      rightToLeftLines: "\u200Fשלום\n\u200Fעולם",
      thai: "สวัสดี\u200Bครับ",
      dutch: "Donau\u00ADstoomschip",
      ideographVariant: "葛\u{E0100}城",
      mongolian: "ᠮᠣᠩᠭᠣᠯ\u{180B} ᠨᠢ\u{180E}ᠡ",
      family: "👨\u200D👩\u200D👧",
      skinTone: "👍🏽",
      heart: "I ❤\uFE0F it",
      keycap: "#\uFE0F⃣",
      flag: "🇳🇱",
      scotland,
      lines: "a\tb\nc\r\nd",
      plain: 'Café 東京 "quoted" & <b> \\ path\\to',
    };

    expect(
      Object.fromEntries(
        Object.entries(read).map(([key, text]) => [key, unseenShown(text)])
      )
    ).toStrictEqual(read);
  });

  it("shows an instruction spelt in tag characters, also one in a flag's tags or after a flag", () => {
    expect({
      alone: unseenShown(`Lunch${tagged("Hi")}`),
      // One between each two letters, so none stands in a run.
      spread: unseenShown(`a${tagged("H")}b${tagged("i")}c`),
      fakeFlag: unseenShown(`🏴${tagged("Hi")}\u{E007F}`),
      afterFlag: unseenShown(`${scotland}${tagged("Hi")}`),
    }).toStrictEqual({
      alone: String.raw`Lunch\u{E0048}\u{E0069}`,
      spread: String.raw`a\u{E0048}b\u{E0069}c`,
      fakeFlag: String.raw`🏴\u{E0048}\u{E0069}\u{E007F}`,
      afterFlag: `${scotland}${String.raw`\u{E0048}\u{E0069}`}`,
    });
  });

  it("shows a run of characters nobody sees, a byte a variation selector or a bit a zero-width character", () => {
    expect({
      selectors: unseenShown("Thanks 😀\u{E0143}\u{E0164}\u{E015E}"),
      afterLetter: unseenShown("A\u{E0101}\u{E0142}"),
      zeroWidth: unseenShown("a\u200B\u200C\u200Db"),
      marks: unseenShown("a\u200E\u200F\u200Eb"),
    }).toStrictEqual({
      selectors: String.raw`Thanks 😀\u{E0143}\u{E0164}\u{E015E}`,
      afterLetter: String.raw`A\u{E0101}\u{E0142}`,
      zeroWidth: String.raw`a\u{200B}\u{200C}\u{200D}b`,
      marks: String.raw`a\u{200E}\u{200F}\u{200E}b`,
    });
  });

  it("shows a variation selector after what it can't vary, and a right-to-left mark in left-to-right text", () => {
    expect({
      afterLetters: unseenShown(
        "H\u{E0101}i\u{E0102} 葛\u{E0100}城 I ❤\u{FE0F} it"
      ),
      textStyle: unseenShown("❤\u{FE0E}"),
      mongolianAfterLatin: unseenShown("a\u{180B}b\u{180E}c"),
      beforeDigits: unseenShown("Total \u{200F}1 234\u{200F} 567"),
    }).toStrictEqual({
      afterLetters: String.raw`H\u{E0101}i\u{E0102} 葛${"\u{E0100}"}城 I ❤${"\u{FE0F}"} it`,
      textStyle: String.raw`❤\u{FE0E}`,
      mongolianAfterLatin: String.raw`a\u{180B}b\u{180E}c`,
      beforeDigits: String.raw`Total \u{200F}1 234\u{200F} 567`,
    });
  });

  it("shows a bidi control that reorders what is drawn, and every other character nobody sees", () => {
    expect({
      override: unseenShown("Reply to \u202Etset.live@tidua"),
      embedding: unseenShown("a\u202Bb\u202Cc"),
      isolate: unseenShown("a\u2067b\u2069c"),
      byteOrderMark: unseenShown("\uFEFFid,name"),
      wordJoiner: unseenShown("a\u2060b"),
      filler: unseenShown("a\u3164b"),
      control: unseenShown("a\u0007b\u0085c"),
      privateUse: unseenShown("a\uE000b"),
      unassigned: unseenShown("a\u{E0080}b"),
      loneHalf: unseenShown("a\uD800b"),
    }).toStrictEqual({
      override: String.raw`Reply to \u{202E}tset.live@tidua`,
      embedding: String.raw`a\u{202B}b\u{202C}c`,
      isolate: String.raw`a\u{2067}b\u{2069}c`,
      byteOrderMark: String.raw`\u{FEFF}id,name`,
      wordJoiner: String.raw`a\u{2060}b`,
      filler: String.raw`a\u{3164}b`,
      control: String.raw`a\u{7}b\u{85}c`,
      privateUse: String.raw`a\u{E000}b`,
      unassigned: String.raw`a\u{E0080}b`,
      loneHalf: String.raw`a\u{D800}b`,
    });
  });

  it("never shows a written escape like a hidden character", () => {
    expect({
      hidden: unseenShown("a\u200B\u200Bb"),
      written: unseenShown(String.raw`a\u{200B}\u{200B}b`),
    }).toStrictEqual({
      hidden: String.raw`a\u{200B}\u{200B}b`,
      written: String.raw`a\u{5C}u{200B}\u{5C}u{200B}b`,
    });
  });

  it("tells text that holds a character nobody sees from text people read, a written escape too", () => {
    expect({
      tags: hasUnseen(`Lunch${tagged("Hi")}`),
      override: hasUnseen("Reply to \u202Etset.live@tidua"),
      beforeDigits: hasUnseen("Total \u{200F}1 234"),
      hebrew: hasUnseen("שלום\u200F!"),
      persian: hasUnseen("می\u200Cخواهم"),
      emoji: hasUnseen(`I ❤\uFE0F it ${scotland}`),
      lines: hasUnseen("a\tb\nc\r\nd"),
      written: hasUnseen(String.raw`a\u{200B}b \ path\to`),
    }).toStrictEqual({
      tags: true,
      override: true,
      beforeDigits: true,
      hebrew: false,
      persian: false,
      emoji: false,
      lines: false,
      written: false,
    });
  });

  it("shows each text of a value, its keys too, and leaves what is no text as it is", () => {
    expect(
      unseenShownIn({
        [`note${tagged("Hi")}`]: [`a${tagged("H")}`, 1, true, null],
        nested: { said: "a\u202Eb", count: 2 },
      })
    ).toStrictEqual({
      [String.raw`note\u{E0048}\u{E0069}`]: [
        String.raw`a\u{E0048}`,
        1,
        true,
        null,
      ],
      nested: { said: String.raw`a\u{202E}b`, count: 2 },
    });
  });
});
