import { describe, expect, it } from "vite-plus/test";

import {
  htmlNamespace,
  readHtml,
  readXml,
  unzip,
  zip,
} from "../../src/connector/formats.ts";
import type { HtmlNode } from "../../src/connector/formats.ts";
import { ToolError } from "../../src/connector/server.ts";

// The SDK's readers of standard formats, for what a vendor sends: a
// person's markup and files, which may be anything. Each reads its format
// as its standard says, and keeps what reading costs in step with what it
// is given: markup that would build or nest past that is refused, never
// read for minutes, and an archive is unzipped only as far as asked.

/** The tool error `read` throws: its code and message. */
const refusalOf = (read: () => unknown): unknown => {
  try {
    read();
    return "read";
  } catch (error) {
    return error instanceof ToolError
      ? { code: error.details?.code, message: error.message }
      : String(error);
  }
};

/** What `read` throws, or `"read"`. */
const failureOf = (read: () => unknown): string => {
  try {
    read();
    return "read";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

/**
 * The elements of `nodes` and all they hold, in order: each by its name,
 * one of a drawing or a formula marked as not HTML's.
 */
const namesIn = (nodes: readonly HtmlNode[]): string[] =>
  nodes.flatMap((node) =>
    "tagName" in node
      ? [
          node.namespaceURI === htmlNamespace
            ? node.tagName
            : `${node.tagName} (not HTML)`,
          ...namesIn(node.childNodes),
        ]
      : []
  );

describe(readHtml, () => {
  it("builds the tree a browser builds, mending what a browser mends", () => {
    expect(
      namesIn(
        readHtml("<p>One<p>Two<svg><title>Drawn</title></svg>").childNodes
      )
    ).toStrictEqual([
      "html",
      "head",
      "body",
      "p",
      "p",
      "svg (not HTML)",
      "title (not HTML)",
    ]);
  });

  it("refuses markup nesting deeper than a browser lets it, or building more than its length, as too large", () => {
    expect({
      deepest: refusalOf(() => readHtml("<span>".repeat(500))),
      tooDeep: refusalOf(() => readHtml("<div>".repeat(5000))),
      // One element's attributes, which each copy the parser opens again
      // in each paragraph carries.
      rebuilt: refusalOf(() =>
        readHtml(
          `<p><b ${Array.from({ length: 4000 }, (_, at) => `a${at}`).join(" ")}>${"<p>x".repeat(4000)}`
        )
      ),
    }).toStrictEqual({
      deepest: "read",
      tooDeep: {
        code: "too_large",
        message: "This text's markup nests too deep to read",
      },
      rebuilt: {
        code: "too_large",
        message: "This text's markup is too complex to read",
      },
    });
  });
});

/** What reading `xml` sees, a line per element or text. */
const read = (xml: string): string[] => {
  const seen: string[] = [];
  readXml(xml, {
    open: ({ uri, local, attributes }) => {
      const named = Object.values(attributes).map(
        ({ uri: of, local: name, value }) => `${of}|${name}=${value}`
      );
      seen.push(`open ${uri}|${local} ${named.join(" ")}`.trim());
    },
    close: ({ local }) => {
      seen.push(`close ${local}`);
    },
    text: (text) => {
      seen.push(`text ${text}`);
    },
  });
  return seen;
};

/** `depth` elements, each inside the one before. */
const nested = (depth: number): string =>
  `${"<a>".repeat(depth)}${"</a>".repeat(depth)}`;

describe(readXml, () => {
  it("reads elements, with their namespaces, and texts in document order", () => {
    expect(
      read(
        '<a:doc xmlns:a="urn:a" xmlns:b="urn:b"><a:p b:val="1">x &amp; <![CDATA[<y>]]></a:p><a:tab/></a:doc>'
      )
    ).toStrictEqual([
      "open urn:a|doc http://www.w3.org/2000/xmlns/|a=urn:a http://www.w3.org/2000/xmlns/|b=urn:b",
      "open urn:a|p urn:b|val=1",
      "text x & ",
      "text <y>",
      "close p",
      "open urn:a|tab",
      "close tab",
      "close doc",
    ]);
  });

  it("refuses a DTD, entities or none, XML that isn't well-formed, and nesting past 128 elements", () => {
    expect({
      entities: failureOf(() =>
        read('<!DOCTYPE a [<!ENTITY e "planted">]><a>&e;</a>')
      ),
      doctype: failureOf(() => read("<!DOCTYPE a><a/>")),
      unclosed: failureOf(() => read("<a><b></a>")),
      deepest: read(nested(128)).length,
      tooDeep: failureOf(() => read(nested(129))),
    }).toStrictEqual({
      entities: "this XML has a DTD",
      doctype: "this XML has a DTD",
      unclosed: "unexpected close tag.",
      deepest: 256,
      tooDeep: "this XML nests too deep to read",
    });
  });
});

describe(unzip, () => {
  const encoder = new TextEncoder();
  const files = {
    "word/document.xml": encoder.encode("<w:document/>".repeat(100)),
    "docProps/custom.xml": encoder.encode("<Properties/>"),
  };

  it("zips the same files to the same bytes, and unzips the entries asked for", () => {
    const archive = zip(files);
    const asked: { name: string; size: number }[] = [];
    const unzipped = unzip(archive, (entry) => {
      asked.push(entry);
      return entry.name === "docProps/custom.xml";
    });

    expect({
      same: zip(files).join(",") === archive.join(","),
      asked,
      unzipped: Object.entries(unzipped).map(([name, bytes]) => [
        name,
        new TextDecoder().decode(bytes),
      ]),
    }).toStrictEqual({
      same: true,
      asked: [
        { name: "word/document.xml", size: 1300 },
        { name: "docProps/custom.xml", size: 13 },
      ],
      unzipped: [["docProps/custom.xml", "<Properties/>"]],
    });
  });

  it("refuses what isn't a zip archive", () => {
    expect(
      failureOf(() => unzip(encoder.encode("not a zip"), () => true))
    ).toBe("invalid zip data");
  });
});
