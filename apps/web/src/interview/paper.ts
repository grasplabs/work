// The talk on paper, for them to keep: a small PDF made here in the browser,
// with what was said and what came out of it. Nothing of it is sent anywhere.

export interface Paper {
  title: string;
  /** Who talked, and when. */
  under: string;
  said: { who: string; mine: boolean; text: string }[];
  /** Over what came out of the talk. */
  heading: string;
  points: { text: string; said: string[]; note: string | null }[];
}

/** What the letters of the PDF's own fonts (WinAnsi) have in another place than Unicode. */
const elsewhere = new Map([
  ["€", 128],
  ["‚", 130],
  ["„", 132],
  ["…", 133],
  ["Š", 138],
  ["Œ", 140],
  ["Ž", 142],
  ["‘", 145],
  ["’", 146],
  ["“", 147],
  ["”", 148],
  ["•", 149],
  ["–", 150],
  ["—", 151],
  ["š", 154],
  ["œ", 156],
  ["ž", 158],
  ["Ÿ", 159],
]);
/** Letters those fonts lack that are no other letter with a mark. */
const nearest = new Map([
  ["ł", "l"],
  ["Ł", "L"],
  ["đ", "d"],
  ["Đ", "D"],
  ["ı", "i"],
]);

/** The place of a letter in those fonts; nothing for one they lack. */
const placeOf = (letter: string): number | undefined => {
  const at = elsewhere.get(letter);
  if (at !== undefined) {
    return at;
  }
  const code = letter.codePointAt(0) ?? 0;
  return code < 127 || (code > 159 && code < 256) ? code : undefined;
};
/** `words` in the letters those fonts have: another letter without its mark, and what has no letter there at all left out. */
const bytesOf = (words: string): number[] =>
  (words.normalize("NFC").match(/./gsu) ?? []).flatMap((letter) => {
    const place =
      placeOf(letter) ??
      placeOf(nearest.get(letter) ?? letter.normalize("NFD").charAt(0));
    return place === undefined || place < 32 ? [] : [place];
  });
const literal = (words: string): string =>
  `(${bytesOf(words)
    .map((place) => {
      const letter = String.fromCodePoint(place);
      if (place > 126) {
        return `\\${place.toString(8).padStart(3, "0")}`;
      }
      return "()\\".includes(letter) ? `\\${letter}` : letter;
    })
    .join("")})`;

/** An A4 page, and its margins, in points. */
const page = { width: 595, height: 842, side: 76, foot: 70, head: 76 };
const inks = {
  ink: "0.09 0.086 0.29",
  soft: "0.4 0.4 0.56",
  violet: "0.275 0.212 0.84",
};

type Face = "plain" | "bold" | "serif";
/** Every PDF reader has these, and what they are measured with here is as wide. */
const faces: Record<Face, { name: string; file: string; measured: string }> = {
  plain: {
    name: "F1",
    file: "Helvetica",
    measured: "Helvetica, Arial, 'Liberation Sans', sans-serif",
  },
  bold: {
    name: "F2",
    file: "Helvetica-Bold",
    measured: "Helvetica, Arial, 'Liberation Sans', sans-serif",
  },
  serif: {
    name: "F3",
    file: "Times-Roman",
    measured: "Times, 'Times New Roman', 'Liberation Serif', serif",
  },
};

interface Look {
  face: Face;
  size: number;
  /** From one line to the next. */
  lead: number;
  ink: string;
}

/** How wide words are in a look; about, where nothing can be measured. */
const measure = () => {
  const pen = document.createElement("canvas").getContext("2d");
  return (words: string, { face, size }: Look): number => {
    if (pen === null) {
      return words.length * size * 0.52;
    }
    pen.font = `${face === "bold" ? "bold " : ""}${size}px ${faces[face].measured}`;
    return pen.measureText(words).width;
  };
};

/** `word` in pieces no wider than `room`: whole, unless it is wider than a line, as an address can be. */
const broken = (
  word: string,
  room: number,
  wide: (line: string) => number
): string[] => {
  const pieces: string[] = [];
  let piece = "";
  for (const letter of wide(word) > room ? word : [word]) {
    if (piece !== "" && wide(`${piece}${letter}`) > room) {
      pieces.push(piece);
      piece = letter;
    } else {
      piece += letter;
    }
  }
  return [...pieces, piece];
};

/** `words` cut into lines no wider than `room`. */
const linesOf = (
  words: string,
  room: number,
  wide: (line: string) => number
): string[] => {
  const lines: string[] = [];
  let line = "";
  for (const word of words
    .trim()
    .split(/\s+/u)
    .flatMap((whole) => broken(whole, room, wide))) {
    const longer = line === "" ? word : `${line} ${word}`;
    if (line !== "" && wide(longer) > room) {
      lines.push(line);
      line = word;
    } else {
      line = longer;
    }
  }
  return [...lines, line];
};

/** What stands on each page, as a PDF draws it. */
const drawn = ({ title, under, said, heading, points }: Paper): string[] => {
  const wide = measure();
  const pages: string[] = [];
  let now = "";
  let y = page.height - 92;
  /** Another page, where `high` doesn't fit on this one. */
  const keepsRoom = (high: number) => {
    if (y - high < page.foot) {
      pages.push(now);
      now = "";
      y = page.height - page.head;
    }
  };
  const write = (words: string, look: Look) => {
    const lines = linesOf(words, page.width - 2 * page.side, (line) =>
      wide(line, look)
    );
    for (const line of lines) {
      keepsRoom(look.lead);
      now += `BT /${faces[look.face].name} ${look.size} Tf ${look.ink} rg ${page.side} ${y.toFixed(1)} Td ${literal(line)} Tj ET\n`;
      y -= look.lead;
    }
  };
  const small: Look = { face: "plain", size: 10.5, lead: 16, ink: inks.soft };
  const body: Look = { face: "plain", size: 11.5, lead: 17, ink: inks.ink };

  write(title, { face: "serif", size: 30, lead: 34, ink: inks.ink });
  write(under, small);
  y -= 24;
  let before = "";
  for (const { who, mine, text } of said) {
    if (who !== before) {
      y -= before === "" ? 0 : 9;
      keepsRoom(44);
      write(who, {
        face: "bold",
        size: 9.5,
        lead: 16,
        ink: mine ? inks.violet : inks.soft,
      });
      before = who;
    }
    write(text, body);
    y -= 4;
  }
  if (points.length > 0) {
    y -= 26;
    keepsRoom(90);
    write(heading, { face: "serif", size: 21, lead: 32, ink: inks.ink });
    for (const { text, said: sentences, note } of points) {
      keepsRoom(56);
      write(text, { ...body, face: "bold" });
      for (const sentence of sentences) {
        write(`“${sentence}”`, small);
      }
      if (note !== null) {
        write(note, { ...small, ink: inks.violet });
      }
      y -= 7;
    }
  }
  return [...pages, now];
};

/** The talk as a PDF: each of its objects, where they start, and how to read them. */
export const toPaper = (paper: Paper): Blob => {
  const pages = drawn(paper);
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    `<</Type/Pages/Count ${pages.length}/Kids[${pages
      .map((_, at) => `${6 + at * 2} 0 R`)
      .join(" ")}]>>`,
    ...Object.values(faces).map(
      ({ file }) =>
        `<</Type/Font/Subtype/Type1/BaseFont/${file}/Encoding/WinAnsiEncoding>>`
    ),
    ...pages.flatMap((drawing, at) => [
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${page.width} ${page.height}]/Resources<</Font<</F1 3 0 R/F2 4 0 R/F3 5 0 R>>>>/Contents ${7 + at * 2} 0 R>>`,
      `<</Length ${drawing.length}>>\nstream\n${drawing}endstream`,
    ]),
  ];
  let file = "%PDF-1.4\n";
  const starts = objects.map((object, at) => {
    const start = file.length;
    file += `${at + 1} 0 obj\n${object}\nendobj\n`;
    return start;
  });
  const table = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${starts
    .map((start) => `${String(start).padStart(10, "0")} 00000 n \n`)
    .join(
      ""
    )}trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${table}\n%%EOF`;
  // Every letter in it is plain ASCII: one byte each, as the places above count them.
  return new Blob([file], { type: "application/pdf" });
};
