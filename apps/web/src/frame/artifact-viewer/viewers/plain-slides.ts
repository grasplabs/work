import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

import { nearFonts } from "./near-fonts.ts";

// pptx-preview puts the words of a slide into the page as HTML, as the file
// writes them: escaped they are words, but what a file holds unescaped (in a
// CDATA section) would be HTML of its own. What a deck says may come from
// anyone's mail or file, so every word is written escaped here first.

/** Where a file's words (`a:t`) and their fonts are named, whatever prefix it gives them. */
const drawing = "http://schemas.openxmlformats.org/drawingml/2006/main";

const plainPart = (part: Uint8Array): Uint8Array => {
  const read = new DOMParser().parseFromString(
    strFromU8(part),
    "application/xml"
  );
  if (read.querySelector("parsererror") !== null) {
    throw new TypeError("A part of the deck isn't XML.");
  }
  for (const words of read.getElementsByTagNameNS(drawing, "t")) {
    words.replaceChildren(read.createTextNode(words.textContent ?? ""));
  }
  for (const name of ["latin", "ea", "cs"]) {
    for (const font of read.getElementsByTagNameNS(drawing, name)) {
      const typeface = font.getAttribute("typeface");
      if (typeface !== null) {
        font.setAttribute("typeface", nearFonts(typeface));
      }
    }
  }
  return strToU8(new XMLSerializer().serializeToString(read));
};

/** The deck in `file`, its words safe to be put into a page as HTML, its fonts with what to draw them in. */
export const plainSlides = (file: ArrayBuffer): ArrayBuffer =>
  zipSync(
    Object.fromEntries(
      Object.entries(unzipSync(new Uint8Array(file))).map(([name, part]) => [
        name,
        /^ppt\/.*\.xml$/iu.test(name) ? plainPart(part) : part,
      ])
    )
  ).buffer;
