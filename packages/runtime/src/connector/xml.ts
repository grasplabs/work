import { SaxesParser } from "saxes";

import { ToolError } from "./server.ts";

// XML read as XML 1.0 with namespaces, strictly (saxes), for a connector
// that reads a vendor's XML (a Word document's parts).

/** An attribute of an element `readXml` reads. */
export interface XmlAttribute {
  /** Its name as written, with its prefix: `w:val`. */
  readonly name: string;
  /** The namespace its prefix stands for; `""` for none. */
  readonly uri: string;
  /** Its name without its prefix: `val`. */
  readonly local: string;
  readonly value: string;
}

/** An element `readXml` reads, as it opens or closes. */
export interface XmlElement {
  /** Its name as written, with its prefix: `w:p`. */
  readonly name: string;
  /** The namespace it is in; `""` for none. */
  readonly uri: string;
  /** Its name without its prefix: `p`. */
  readonly local: string;
  /** Its attributes, by their names as written. */
  readonly attributes: Readonly<Record<string, XmlAttribute>>;
}

/** What reading XML does with each of its elements and texts. */
export interface XmlReading {
  open: (element: XmlElement) => void;
  close: (element: XmlElement) => void;
  /** A text, or a CDATA section's, with its entities and references read. */
  text: (text: string) => void;
}

/**
 * The deepest an element may nest: saxes looks through the elements open
 * around each one for the namespaces its names' prefixes stand for, so an
 * element costs time by its depth. Word's own documents nest a few dozen
 * deep, a text box in a table in a table included.
 */
const maxDepth = 128;

/**
 * Reads `xml` as XML 1.0 with namespaces, strictly, its elements and texts
 * in document order, as events: so however deep it nests, it can't
 * exhaust the stack. An element that closes itself (`<w:tab/>`) opens and
 * closes. A DTD is refused, so no entity one declares is ever expanded
 * or fetched. Throws a `ToolError`: `invalid` on anything that isn't
 * well-formed or has a DTD, `too_large` on XML nesting past 128 elements.
 * What `open`, `close` and `text` throw is thrown on as it is.
 */
export const readXml = (
  xml: string,
  { open, close, text }: XmlReading
): void => {
  const parser = new SaxesParser({ xmlns: true, position: false });
  let depth = 0;
  parser.on("doctype", () => {
    throw new ToolError("This XML has a DTD, which isn't read", {
      code: "invalid",
    });
  });
  parser.on("error", ({ message }) => {
    throw new ToolError(`This isn't well-formed XML: ${message}`, {
      code: "invalid",
    });
  });
  parser.on("opentag", (tag) => {
    depth += 1;
    if (depth > maxDepth) {
      throw new ToolError("This XML nests too deep to read", {
        code: "too_large",
      });
    }
    open(tag);
  });
  parser.on("closetag", (tag) => {
    depth -= 1;
    close(tag);
  });
  parser.on("text", text);
  parser.on("cdata", text);
  parser.write(xml).close();
};
