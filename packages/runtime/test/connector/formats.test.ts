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
    const dtd = {
      code: "invalid",
      message: "This XML has a DTD, which isn't read",
    };

    expect({
      entities: refusalOf(() =>
        read('<!DOCTYPE a [<!ENTITY e "planted">]><a>&e;</a>')
      ),
      doctype: refusalOf(() => read("<!DOCTYPE a><a/>")),
      unclosed: refusalOf(() => read("<a><b></a>")),
      deepest: read(nested(128)).length,
      tooDeep: refusalOf(() => read(nested(129))),
    }).toStrictEqual({
      entities: dtd,
      doctype: dtd,
      unclosed: {
        code: "invalid",
        message: "This isn't well-formed XML: unexpected close tag.",
      },
      deepest: 256,
      tooDeep: {
        code: "too_large",
        message: "This XML nests too deep to read",
      },
    });
  });

  it("throws on what reading throws, as it is", () => {
    const own = new Error("The reader's own");

    expect(
      failureOf(() => {
        readXml("<a/>", {
          open: () => {
            throw own;
          },
          close: () => {},
          text: () => {},
        });
      })
    ).toBe("The reader's own");
  });
});

const encoder = new TextEncoder();

/** The text of `bytes`, as UTF-8. */
const textOf = (bytes: Uint8Array | undefined): string | undefined =>
  bytes === undefined ? undefined : new TextDecoder().decode(bytes);

/**
 * `archive` with each entry's size unzipped, as its central directory
 * gives it, said to be `size`: what an archive may say, whatever it holds.
 */
const declaring = (archive: Uint8Array, size: number): Uint8Array => {
  const lying = new Uint8Array(archive);
  const view = new DataView(lying.buffer);
  for (let at = 0; at + 4 <= lying.length; at += 1) {
    // A central directory entry's signature, PK\1\2.
    if (view.getUint32(at, true) === 0x02_01_4b_50) {
      view.setUint32(at + 24, size, true);
    }
  }
  return lying;
};

describe(zip, () => {
  it("zips the same files to the same bytes, whatever runs it", () => {
    // These bytes, in UTC, as connect's isolates run, are the ones an
    // archive dated 1980-01-01T00:00:00Z zipped to before, so a Word
    // document a tool writes is the one it wrote.
    expect(
      btoa(
        String.fromCodePoint(
          ...zip({
            "[Content_Types].xml": encoder.encode("<Types/>"),
            "word/document.xml": encoder.encode("<w:t>Grüße, café ☕</w:t>"),
          })
        )
      )
    ).toBe(
      "UEsDBBQAAAAIAAAAIQDHHBc8CgAAAAgAAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbLMJqSxILda3AwBQSwMEFAAAAAgAAAAhAPChbEweAAAAHQAAABEAAAB3b3JkL2RvY3VtZW50LnhtbLMptyqxcy86vOfw/FQdheTEtMMrFR7NmGqjDxIHAFBLAQIUABQAAAAIAAAAIQDHHBc8CgAAAAgAAAATAAAAAAAAAAAAAAAAAAAAAABbQ29udGVudF9UeXBlc10ueG1sUEsBAhQAFAAAAAgAAAAhAPChbEweAAAAHQAAABEAAAAAAAAAAAAAAAAAOwAAAHdvcmQvZG9jdW1lbnQueG1sUEsFBgAAAAACAAIAgAAAAIgAAAAAAA=="
    );
  });
});

describe(unzip, () => {
  const files = {
    "word/document.xml": encoder.encode("<w:document/>".repeat(100)),
    "docProps/custom.xml": encoder.encode("<Properties/>"),
  };

  it("unzips the entries asked for, by their names and sizes", () => {
    const asked: { name: string; size: number }[] = [];
    const unzipped = unzip(zip(files), (entry) => {
      asked.push(entry);
      return entry.name === "docProps/custom.xml";
    });

    expect({
      asked,
      unzipped: Object.entries(unzipped).map(([name, bytes]) => [
        name,
        textOf(bytes),
      ]),
    }).toStrictEqual({
      asked: [
        { name: "word/document.xml", size: 1300 },
        { name: "docProps/custom.xml", size: 13 },
      ],
      unzipped: [["docProps/custom.xml", "<Properties/>"]],
    });
  });

  it("unzips an entry no further than the size the archive gives it", () => {
    const archive = zip({ "big.txt": encoder.encode("x".repeat(100_000)) });
    const unzipped = unzip(declaring(archive, 10), () => true);

    expect(textOf(unzipped["big.txt"])).toBe("xxxxxxxxxx");
  });

  it("refuses wanted entries that would unzip past 32 MiB together, before unzipping them, and what isn't a zip archive", () => {
    const archive = zip({
      "one.txt": encoder.encode("one"),
      "two.txt": encoder.encode("two"),
    });

    expect({
      oneTooLarge: refusalOf(() =>
        unzip(declaring(archive, 33 * 1024 * 1024), () => true)
      ),
      togetherTooLarge: refusalOf(() =>
        unzip(declaring(archive, 17 * 1024 * 1024), () => true)
      ),
      eachAlone: refusalOf(() =>
        unzip(
          declaring(archive, 17 * 1024 * 1024),
          ({ name }) => name === "one.txt"
        )
      ),
      notZip: refusalOf(() => unzip(encoder.encode("not a zip"), () => true)),
    }).toStrictEqual({
      oneTooLarge: {
        code: "too_large",
        message:
          "This archive unzips to more than 32 MiB, more than a tool reads",
      },
      togetherTooLarge: {
        code: "too_large",
        message:
          "This archive unzips to more than 32 MiB, more than a tool reads",
      },
      eachAlone: "read",
      notZip: {
        code: "invalid",
        message: "This isn't a zip archive a tool can read: invalid zip data",
      },
    });
  });
});
